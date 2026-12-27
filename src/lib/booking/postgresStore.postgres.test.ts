import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { handleBookingInbound, runBookingClock, type BookingDeps } from "./flow";
import { createPostgresBookingStore } from "./postgresStore";
import { slotInstant } from "./rules";
import type { NewBooking } from "./types";

/**
 * Banco de TESTE de verdade: cria um schema temporário só com a migration de `wash_bookings` e o
 * apaga no fim. Não toca em nenhuma tabela existente. Pulado sem TEST_DATABASE_URL.
 */
const url = process.env.TEST_DATABASE_URL;
const tmp = `booking_test_${Date.now()}`;

describe.skipIf(!url)("wash_bookings no Postgres", () => {
  const client = postgres(url ?? "postgres://x@localhost/x", { max: 5, prepare: false, connection: { options: `-c search_path=${tmp}` }, onnotice: () => {} });
  const store = createPostgresBookingStore(drizzle(client, { schema }));
  let now = slotInstant("2026-12-28", "09:00");
  const input = (over: Partial<NewBooking> = {}): NewBooking => ({ phoneE164: "+5548999990000", customerName: "Teste", vehicle: "Hatch", services: ["Pacote Gold"], total: 200, hasQuoteItems: false, date: "2026-12-29", time: "09:00", status: "aguardando_confirmacao", lastInboundAt: now, notes: null, attention: null, source: "whatsapp", ...over });

  beforeAll(async () => {
    // Sem isto, as consultas cairiam no schema public.
    const [row] = await client`show search_path`;
    if (row.search_path !== tmp) throw new Error("O schema temporário não foi aplicado à conexão.");
    await client.unsafe(`create schema ${tmp}`);
    const files = ["drizzle/0065_wash_bookings.sql", "drizzle/0066_wash_booking_reminder.sql"];
    const migration = files.map((f) => readFileSync(f, "utf8")).join("--> statement-breakpoint").replaceAll('"public".', `"${tmp}".`);
    for (const statement of migration.split("--> statement-breakpoint")) await client.unsafe(statement);
  }, 60_000);
  beforeEach(async () => {
    now = slotInstant("2026-12-28", "09:00");
    await client.unsafe(`delete from ${tmp}.wash_bookings`);
  });
  afterAll(async () => {
    await client.unsafe(`drop schema if exists ${tmp} cascade`);
    await client.end();
  }, 60_000);

  it("5 pedidos simultâneos no mesmo horário: só 2 entram", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => store.reserve(input(), now, [])));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(await store.listByDate("2026-12-29")).toHaveLength(2);
  }, 60_000);

  it("a mesma mensagem nunca cria dois agendamentos", async () => {
    const a = await store.reserve(input({ requestMessageId: "w1" }), now, []);
    const b = await store.reserve(input({ requestMessageId: "w1" }), now, []);
    expect(a.ok && b.ok && a.booking.id === b.booking.id).toBe(true);
  }, 60_000);

  it("só um processo ganha o direito de enviar", async () => {
    const r = await store.reserve(input({ status: "confirmado" }), now, []);
    if (!r.ok) throw new Error("sem vaga");
    const claims = await Promise.all([store.claimSend(r.booking.id, now), store.claimSend(r.booking.id, now), store.claimSend(r.booking.id, now)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
  }, 60_000);

  it("conversa completa: sim confirma; sem resposta, o relógio confirma às 4 horas; e a agenda lista", async () => {
    const sent: string[] = [];
    const deps: BookingDeps = { store, now: () => now, sendText: async (_p, t) => (sent.push(t), { success: true, result: "" }), sendPdf: async () => (sent.push("PDF"), { success: true, result: "" }), sendReminder: async () => (sent.push("LEMBRETE"), { success: true, result: "" }), externalUse: async () => [] };
    const order = (hour: string) => `Quero agendar na Estética Automotiva Santa Mônica.\n*Nome:* Ana\n*Veículo:* Hatch\n*Serviços:*\n• Pacote Gold – R$ 200\n*Valor estimado:* R$ 200\n*Dia:* terça-feira, 29/12\n*Horário:* ${hour}`;
    const say = (phoneE164: string, messageId: string, textBody: string) => handleBookingInbound(deps, { phoneE164, messageId, textBody, receivedAt: now });
    expect((await say("+5548999990000", "a", order("09:00"))).action).toBe("perguntou");
    // A Meta pode mandar o mesmo número sem o nono dígito.
    expect((await say("+554899990000", "b", "sim")).action).toBe("confirmado");
    expect((await say("+5548911110001", "c", order("10:00"))).action).toBe("perguntou");
    now = slotInstant("2026-12-28", "13:00");
    expect(await runBookingClock(deps, () => true)).toEqual({ confirmed: 1, expired: 0, resent: 0, reminded: 0 });
    expect(sent.filter((s) => s === "PDF")).toHaveLength(2);
    const list = await store.listByDate("2026-12-29");
    expect(list.map((b) => [b.time, b.status, b.confirmedBy, b.total])).toEqual([["09:00", "confirmado", "cliente", 200], ["10:00", "confirmado", "tempo", 200]]);
    expect((await say("+5548911110001", "d", "preciso remarcar")).action).toBe("equipe_responde");
    expect(await store.listNeedingAttention("2026-12-28")).toHaveLength(1);
  }, 60_000);

  it("conta o JumpPark na reserva e o lembrete só é tratado uma vez", async () => {
    const other = (plate: string) => ({ date: "2026-12-29", time: "09:00", plate, phones: [] });
    expect((await store.reserve(input(), now, [other("AAA1A11"), other("BBB2B22")])).ok).toBe(false);
    const r = await store.reserve(input({ status: "confirmado" }), now, [other("AAA1A11")]);
    if (!r.ok) throw new Error("sem vaga");
    expect(await store.awaitingReminder("2026-12-28", "2026-12-29")).toHaveLength(1);
    const claims = await Promise.all([store.claimReminder(r.booking.id, now), store.claimReminder(r.booking.id, now)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await store.awaitingReminder("2026-12-28", "2026-12-29")).toHaveLength(0);
  }, 60_000);
});
