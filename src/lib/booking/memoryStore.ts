import { freeSlots, mergeUse, slotProblem } from "./rules";
import { MAX_SEND_ATTEMPTS, SEND_RETRY_AFTER_MS, type BookingStore, type ReserveResult } from "./store";
import type { Booking, NewBooking } from "./types";

/** Implementação em memória, só para testes. */
export function createMemoryBookingStore(): BookingStore & { all(): Booking[] } {
  const rows = new Map<string, Booking>();
  const requests = new Map<string, string>();
  let seq = 0;
  const holds = (b: Booking) => b.status === "aguardando_confirmacao" || b.status === "confirmado";
  const taken = (date: string, except?: string) => [...rows.values()].filter((b) => b.date === date && holds(b) && b.id !== except);
  const insert = (input: NewBooking): Booking => {
    const known = input.requestMessageId ? requests.get(input.requestMessageId) : undefined;
    if (known) return rows.get(known)!;
    const { requestMessageId, source, ...rest } = input;
    void source;
    const id = `b${++seq}`;
    const booking: Booking = { confirmedBy: null, confirmedAt: null, ...rest, id, autoConfirmAt: null, textSentAt: null, pdfSentAt: null, sendAttempts: 0, lastSendAt: null, lastSendError: null, reminderAt: null, createdAt: new Date(seq) };
    rows.set(id, booking);
    if (requestMessageId) requests.set(requestMessageId, id);
    return booking;
  };
  const retryable = (b: Booking, now: Date) =>
    b.status === "confirmado" && !b.pdfSentAt && !!b.phoneE164 && !!b.lastInboundAt && b.sendAttempts < MAX_SEND_ATTEMPTS && (!b.lastSendAt || now.getTime() - b.lastSendAt.getTime() >= SEND_RETRY_AFTER_MS);

  return {
    all: () => [...rows.values()],
    async reserve(input, now, external): Promise<ReserveResult> {
      const used = mergeUse(taken(input.date), external, input);
      const problem = slotProblem(input.date, input.time, used, now);
      return problem ? { ok: false, problem, free: freeSlots(input.date, used, now) } : { ok: true, booking: insert(input) };
    },
    async chooseTime(id, time, now, external) {
      const current = rows.get(id)!;
      const others = mergeUse(taken(current.date, id), external, current);
      const problem = slotProblem(current.date, time, others, now);
      if (problem) return { ok: false, problem, free: freeSlots(current.date, others, now) };
      const next: Booking = { ...current, time, status: "aguardando_confirmacao" };
      rows.set(id, next);
      return { ok: true, booking: next };
    },
    createWithoutSlot: async (input) => insert(input),
    get: async (id) => rows.get(id) ?? null,
    findOpenByPhone: async (phone) => [...rows.values()].filter((b) => b.phoneE164 === phone && (b.status === "aguardando_confirmacao" || b.status === "escolhendo_horario")).at(-1) ?? null,
    findUpcomingConfirmed: async (phone, from) => [...rows.values()].filter((b) => b.phoneE164 === phone && b.status === "confirmado" && b.date >= from),
    listByDate: async (date) => [...rows.values()].filter((b) => b.date === date && b.status !== "cancelado").sort((a, b) => a.time.localeCompare(b.time)),
    listNeedingAttention: async (from) => [...rows.values()].filter((b) => b.attention && b.date >= from),
    async patch(id, patch, onlyIf) {
      const current = rows.get(id);
      if (!current || (onlyIf?.status && current.status !== onlyIf.status) || (onlyIf?.noAttention && current.attention)) return null;
      const next = { ...current, ...patch };
      rows.set(id, next);
      return next;
    },
    dueForAutoConfirm: async (now) => [...rows.values()].filter((b) => b.status === "aguardando_confirmacao" && !b.attention && b.autoConfirmAt && b.autoConfirmAt <= now),
    confirmedAwaitingSend: async (now) => [...rows.values()].filter((b) => retryable(b, now)),
    awaitingReminder: async (from, to) => [...rows.values()].filter((b) => b.status === "confirmado" && !b.reminderAt && b.phoneE164 && b.date >= from && b.date <= to),
    async claimReminder(id, now) {
      const current = rows.get(id);
      if (!current || current.status !== "confirmado" || current.reminderAt) return null;
      const next = { ...current, reminderAt: now };
      rows.set(id, next);
      return next;
    },
    async claimSend(id, now) {
      const current = rows.get(id);
      if (!current || !retryable(current, now)) return null;
      const next = { ...current, sendAttempts: current.sendAttempts + 1, lastSendAt: now };
      rows.set(id, next);
      return next;
    },
  };
}
