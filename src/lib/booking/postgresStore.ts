import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { Database, DbOrTx } from "@/db/client";
import { washBookings } from "@/db/schema";
import { brazilianNineDigitEquivalent } from "@/lib/integrations/whatsapp/phone";
import { freeSlots, mergeUse, slotProblem } from "./rules";
import { MAX_SEND_ATTEMPTS, SEND_RETRY_AFTER_MS, type BookingStore, type ReserveResult } from "./store";
import type { Booking, ConfirmedBy, NewBooking } from "./types";

type Row = typeof washBookings.$inferSelect;

function toBooking(r: Row): Booking {
  return {
    id: r.id,
    phoneE164: r.phoneE164,
    customerName: r.customerName,
    vehicle: r.vehicle,
    services: r.services,
    total: r.total === null ? null : Number(r.total),
    hasQuoteItems: r.hasQuoteItems,
    date: r.slotDate,
    time: r.slotTime,
    status: r.status,
    confirmedBy: r.confirmedBy as ConfirmedBy | null,
    autoConfirmAt: r.autoConfirmAt,
    lastInboundAt: r.lastInboundAt,
    attention: r.attention,
    notes: r.notes,
    confirmedAt: r.confirmedAt,
    textSentAt: r.textSentAt,
    pdfSentAt: r.pdfSentAt,
    sendAttempts: r.sendAttempts,
    lastSendAt: r.lastSendAt,
    lastSendError: r.lastSendError,
    reminderAt: r.reminderAt,
    createdAt: r.createdAt,
  };
}

const HOLDS_SLOT = ["aguardando_confirmacao", "confirmado"] as const;
const samePhone = (phone: string) => inArray(washBookings.phoneE164, [phone, brazilianNineDigitEquivalent(phone)].filter((p): p is string => p !== null));

async function takenOn(db: DbOrTx, date: string, exceptId?: string) {
  return db
    .select({ date: washBookings.slotDate, time: washBookings.slotTime, vehicle: washBookings.vehicle, phoneE164: washBookings.phoneE164 })
    .from(washBookings)
    .where(and(eq(washBookings.slotDate, date), inArray(washBookings.status, [...HOLDS_SLOT]), exceptId ? ne(washBookings.id, exceptId) : undefined));
}

/** Fila por dia: só uma reserva por vez confere e grava as vagas daquela data. */
const lockDay = (tx: DbOrTx, date: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`wash_bookings:${date}`}))`);

async function insert(db: DbOrTx, input: NewBooking): Promise<Booking> {
  const [row] = await db
    .insert(washBookings)
    .values({
      phoneE164: input.phoneE164,
      customerName: input.customerName,
      vehicle: input.vehicle,
      services: input.services,
      total: input.total === null ? null : String(input.total),
      hasQuoteItems: input.hasQuoteItems,
      slotDate: input.date,
      slotTime: input.time,
      status: input.status,
      confirmedBy: input.confirmedBy ?? null,
      confirmedAt: input.confirmedAt ?? null,
      lastInboundAt: input.lastInboundAt,
      attention: input.attention,
      notes: input.notes,
      requestMessageId: input.requestMessageId ?? null,
      source: input.source,
    })
    .onConflictDoNothing({ target: washBookings.requestMessageId })
    .returning();
  if (row) return toBooking(row);
  const [existing] = await db.select().from(washBookings).where(eq(washBookings.requestMessageId, input.requestMessageId!)).limit(1);
  return toBooking(existing);
}

const canSend = (now: Date) =>
  and(
    eq(washBookings.status, "confirmado"),
    isNull(washBookings.pdfSentAt),
    isNotNull(washBookings.phoneE164),
    isNotNull(washBookings.lastInboundAt),
    lt(washBookings.sendAttempts, MAX_SEND_ATTEMPTS),
    or(isNull(washBookings.lastSendAt), lte(washBookings.lastSendAt, new Date(now.getTime() - SEND_RETRY_AFTER_MS))),
  );

export function createPostgresBookingStore(db: Database): BookingStore {
  return {
    async reserve(input, now, external): Promise<ReserveResult> {
      return db.transaction(async (tx) => {
        await lockDay(tx, input.date);
        const taken = mergeUse(await takenOn(tx, input.date), external, input);
        const problem = slotProblem(input.date, input.time, taken, now);
        if (problem) return { ok: false as const, problem, free: freeSlots(input.date, taken, now) };
        return { ok: true as const, booking: await insert(tx, input) };
      });
    },
    async chooseTime(id, time, now, external): Promise<ReserveResult> {
      return db.transaction(async (tx) => {
        const [current] = await tx.select().from(washBookings).where(eq(washBookings.id, id)).limit(1);
        if (!current) throw new Error("Agendamento não encontrado.");
        await lockDay(tx, current.slotDate);
        const taken = mergeUse(await takenOn(tx, current.slotDate, id), external, current);
        const problem = slotProblem(current.slotDate, time, taken, now);
        if (problem) return { ok: false as const, problem, free: freeSlots(current.slotDate, taken, now) };
        const [row] = await tx.update(washBookings).set({ slotTime: time, status: "aguardando_confirmacao", updatedAt: new Date() }).where(eq(washBookings.id, id)).returning();
        return { ok: true as const, booking: toBooking(row) };
      });
    },
    createWithoutSlot: (input) => insert(db, input),
    async get(id) {
      const [row] = await db.select().from(washBookings).where(eq(washBookings.id, id)).limit(1);
      return row ? toBooking(row) : null;
    },
    async findOpenByPhone(phone) {
      const [row] = await db
        .select()
        .from(washBookings)
        .where(and(samePhone(phone), inArray(washBookings.status, ["escolhendo_horario", "aguardando_confirmacao"])))
        .orderBy(desc(washBookings.createdAt))
        .limit(1);
      return row ? toBooking(row) : null;
    },
    async findUpcomingConfirmed(phone, from) {
      const rows = await db
        .select()
        .from(washBookings)
        .where(and(samePhone(phone), eq(washBookings.status, "confirmado"), gte(washBookings.slotDate, from)))
        .orderBy(asc(washBookings.slotDate));
      return rows.map(toBooking);
    },
    async listByDate(date) {
      const rows = await db
        .select()
        .from(washBookings)
        .where(and(eq(washBookings.slotDate, date), ne(washBookings.status, "cancelado")))
        .orderBy(asc(washBookings.slotTime), asc(washBookings.createdAt));
      return rows.map(toBooking);
    },
    async listNeedingAttention(from) {
      const rows = await db
        .select()
        .from(washBookings)
        .where(and(isNotNull(washBookings.attention), gte(washBookings.slotDate, from)))
        .orderBy(asc(washBookings.slotDate), asc(washBookings.slotTime))
        .limit(50);
      return rows.map(toBooking);
    },
    async patch(id, patch, onlyIf) {
      const { date, time, ...rest } = patch;
      const [row] = await db
        .update(washBookings)
        .set({ ...rest, ...(date ? { slotDate: date } : {}), ...(time ? { slotTime: time } : {}), updatedAt: new Date() })
        .where(and(eq(washBookings.id, id), onlyIf?.status ? eq(washBookings.status, onlyIf.status) : undefined, onlyIf?.noAttention ? isNull(washBookings.attention) : undefined))
        .returning();
      return row ? toBooking(row) : null;
    },
    async dueForAutoConfirm(now) {
      const rows = await db
        .select()
        .from(washBookings)
        .where(and(eq(washBookings.status, "aguardando_confirmacao"), isNull(washBookings.attention), lte(washBookings.autoConfirmAt, now)))
        .orderBy(asc(washBookings.autoConfirmAt))
        .limit(20);
      return rows.map(toBooking);
    },
    async confirmedAwaitingSend(now) {
      const rows = await db.select().from(washBookings).where(canSend(now)).limit(20);
      return rows.map(toBooking);
    },
    async awaitingReminder(from, to) {
      const rows = await db
        .select()
        .from(washBookings)
        .where(and(eq(washBookings.status, "confirmado"), isNull(washBookings.reminderAt), isNotNull(washBookings.phoneE164), gte(washBookings.slotDate, from), lte(washBookings.slotDate, to)));
      return rows.map(toBooking);
    },
    async claimReminder(id, now) {
      const [row] = await db
        .update(washBookings)
        .set({ reminderAt: now, updatedAt: now })
        .where(and(eq(washBookings.id, id), eq(washBookings.status, "confirmado"), isNull(washBookings.reminderAt)))
        .returning();
      return row ? toBooking(row) : null;
    },
    async claimSend(id, now) {
      const [row] = await db
        .update(washBookings)
        .set({ sendAttempts: sql`${washBookings.sendAttempts} + 1`, lastSendAt: now, updatedAt: now })
        .where(and(eq(washBookings.id, id), canSend(now)))
        .returning();
      return row ? toBooking(row) : null;
    },
  };
}
