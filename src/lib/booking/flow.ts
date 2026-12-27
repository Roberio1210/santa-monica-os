import { addDaysIso, saoPauloDateISO } from "@/lib/utils/timezone";
import { alreadyConfirmedMessage, askMessage, bookingLinkMessage, confirmedMessage, declinedMessage, slotTakenMessage } from "./messages";
import { classifyReply, parseBookingRequest, parseTimeChoice, wantsToBook, type BookingRequest } from "./parse";
import { checkPrice } from "./pricing";
import { autoConfirmAt, reminderAt, slotInstant, type ExternalUse } from "./rules";
import { MAX_SEND_ATTEMPTS, type BookingStore, type ReserveResult } from "./store";
import type { Booking, ConfirmedBy } from "./types";

/**
 * Conversa de agendamento com o cliente: pedido → pergunta → "sim" ou 4 horas → confirmação e PDF.
 * Decisões por regra fixa, sem IA. Mensagem que não é claramente um sim ou não fica para a equipe e
 * para o relógio. Autorizado pelo gestor em 27/12/2026 como exceção à aprovação manual de
 * `outbound_messages`: só responde a quem escreveu primeiro, com textos fixos.
 */
export interface SendOutcome {
  success: boolean;
  result: string;
}

export interface BookingDeps {
  store: BookingStore;
  sendText(phoneE164: string, text: string): Promise<SendOutcome>;
  sendPdf(phoneE164: string, booking: Booking): Promise<SendOutcome>;
  /** Texto (ou modelo aprovado, fora da janela de 24h) e o PDF, se o cliente ainda não o recebeu. */
  sendReminder(phoneE164: string, booking: Booking): Promise<SendOutcome>;
  /** Vagas ocupadas na agenda do JumpPark. Sem acesso a ela, devolve vazio: não trava o atendimento. */
  externalUse(date: string): Promise<ExternalUse[]>;
  now(): Date;
}

export interface BookingInbound {
  phoneE164: string;
  messageId: string;
  textBody: string | null;
  receivedAt: Date;
}

export interface BookingInboundResult {
  /** `false` = não é assunto de agendamento; quem chamou segue o fluxo normal. */
  handled: boolean;
  action: string;
}

const ignored: BookingInboundResult = { handled: false, action: "nao_e_agendamento" };
const done = (action: string): BookingInboundResult => ({ handled: true, action });

async function askToConfirm(deps: BookingDeps, booking: Booking, lastInboundAt: Date): Promise<BookingInboundResult> {
  const sent = await deps.sendText(booking.phoneE164!, askMessage(booking));
  if (!sent.success) {
    await deps.store.patch(booking.id, { attention: "A pergunta de confirmação não foi enviada.", lastSendError: sent.result, lastInboundAt });
    return done("pergunta_falhou");
  }
  await deps.store.patch(booking.id, { autoConfirmAt: autoConfirmAt(deps.now(), lastInboundAt, slotInstant(booking.date, booking.time)), lastInboundAt }, { status: "aguardando_confirmacao" });
  return done("perguntou");
}

/** Envia o que ainda falta (texto, depois PDF). Seguro chamar de novo: o que já foi não se repete. */
export async function deliverConfirmation(deps: BookingDeps, id: string): Promise<boolean> {
  const booking = await deps.store.claimSend(id, deps.now());
  if (!booking) return false;
  const fail = async (error: string) => {
    const gaveUp = booking.sendAttempts >= MAX_SEND_ATTEMPTS;
    await deps.store.patch(id, { lastSendError: error, ...(gaveUp ? { attention: "Confirmado, mas o cliente não recebeu a mensagem ou o PDF." } : {}) });
    return false;
  };
  if (!booking.textSentAt) {
    const text = await deps.sendText(booking.phoneE164!, confirmedMessage(booking, booking.confirmedBy === "tempo" ? "tempo" : "cliente"));
    if (!text.success) return fail(text.result);
    await deps.store.patch(id, { textSentAt: deps.now() });
  }
  const pdf = await deps.sendPdf(booking.phoneE164!, booking);
  if (!pdf.success) return fail(pdf.result);
  await deps.store.patch(id, { pdfSentAt: deps.now(), lastSendError: null });
  return true;
}

export async function confirmBooking(deps: BookingDeps, id: string, by: ConfirmedBy): Promise<Booking | null> {
  const confirmed = await deps.store.patch(
    id,
    { status: "confirmado", confirmedBy: by, confirmedAt: deps.now(), autoConfirmAt: null, ...(by === "tempo" ? {} : { attention: null }) },
    { status: "aguardando_confirmacao", noAttention: by === "tempo" },
  );
  if (confirmed) await deliverConfirmation(deps, id);
  return confirmed;
}

async function handleRequest(deps: BookingDeps, input: BookingInbound, request: BookingRequest): Promise<BookingInboundResult> {
  const { store } = deps;
  const confirmed = await store.findUpcomingConfirmed(input.phoneE164, saoPauloDateISO(deps.now()));
  const same = confirmed.find((b) => b.date === request.date && b.time === request.time && b.vehicle === request.vehicle);
  if (same) {
    await deps.sendText(input.phoneE164, alreadyConfirmedMessage(same));
    return done("ja_confirmado");
  }

  // Pedido novo do mesmo cliente substitui o que ainda estava em aberto.
  const previous = await store.findOpenByPhone(input.phoneE164);
  if (previous) await store.patch(previous.id, { status: "cancelado", autoConfirmAt: null, attention: null }, { status: previous.status });

  const price = checkPrice(request.vehicle, request.services, request.informedTotal);
  const base = {
    phoneE164: input.phoneE164,
    customerName: request.name,
    vehicle: request.vehicle,
    services: request.services,
    total: price.total,
    hasQuoteItems: price.hasQuoteItems,
    date: request.date,
    time: request.time,
    lastInboundAt: input.receivedAt,
    notes: request.notes,
    requestMessageId: input.messageId,
    source: "whatsapp" as const,
  };
  const attention = price.total === null ? "O valor do pedido não confere com a tabela. Confirme com o cliente." : null;
  const reserved = await store.reserve({ ...base, status: "aguardando_confirmacao", attention }, deps.now(), await deps.externalUse(request.date));
  if (!reserved.ok) {
    const waiting = await store.createWithoutSlot({ ...base, status: "escolhendo_horario", attention });
    await deps.sendText(input.phoneE164, slotTakenMessage(waiting, reserved.free));
    return done("horario_indisponivel");
  }
  if (attention) return done("valor_nao_confere");
  return askToConfirm(deps, reserved.booking, input.receivedAt);
}

async function handleTimeChoice(deps: BookingDeps, open: Booking, input: BookingInbound): Promise<BookingInboundResult> {
  const time = input.textBody ? parseTimeChoice(input.textBody) : null;
  if (!time) {
    await deps.store.patch(open.id, { attention: "O cliente está escolhendo outro horário. Veja a conversa.", lastInboundAt: input.receivedAt });
    return done("equipe_responde");
  }
  const result: ReserveResult = await deps.store.chooseTime(open.id, time, deps.now(), await deps.externalUse(open.date));
  if (!result.ok) {
    await deps.sendText(input.phoneE164, slotTakenMessage({ ...open, time }, result.free));
    return done("horario_indisponivel");
  }
  return askToConfirm(deps, result.booking, input.receivedAt);
}

export async function handleBookingInbound(deps: BookingDeps, input: BookingInbound): Promise<BookingInboundResult> {
  const { store } = deps;
  const request = input.textBody ? parseBookingRequest(input.textBody, deps.now()) : null;
  if (request) return handleRequest(deps, input, request);

  let open = await store.findOpenByPhone(input.phoneE164);
  // Pedido esquecido, com o horário já passado, não prende mais a conversa.
  if (open && (open.status === "escolhendo_horario" ? open.date < saoPauloDateISO(deps.now()) : slotInstant(open.date, open.time) <= deps.now())) {
    await store.patch(open.id, { status: "cancelado", autoConfirmAt: null, attention: null }, { status: open.status });
    open = null;
  }
  if (!open) {
    if (input.textBody && wantsToBook(input.textBody)) {
      const sent = await deps.sendText(input.phoneE164, bookingLinkMessage());
      return done(sent.success ? "enviou_link" : "link_falhou");
    }
    if (!input.textBody || !/\b(cancel|desmarc|remarc)/i.test(input.textBody)) return ignored;
    const [next] = await store.findUpcomingConfirmed(input.phoneE164, saoPauloDateISO(deps.now()));
    if (!next) return ignored;
    await store.patch(next.id, { attention: "O cliente quer cancelar ou remarcar. Veja a conversa." });
    return done("equipe_responde");
  }
  // A equipe já está cuidando: um "sim" aqui pode ser resposta a outra pergunta, feita por uma pessoa.
  if (open.attention) {
    await store.patch(open.id, { lastInboundAt: input.receivedAt });
    return done("equipe_responde");
  }
  if (open.status === "escolhendo_horario") return handleTimeChoice(deps, open, input);

  const reply = input.textBody ? classifyReply(input.textBody) : "outro";
  if (reply === "neutro") {
    await store.patch(open.id, { lastInboundAt: input.receivedAt });
    return done("aguardando");
  }
  if (reply === "sim") {
    await store.patch(open.id, { lastInboundAt: input.receivedAt });
    await confirmBooking(deps, open.id, "cliente");
    return done("confirmado");
  }
  if (reply === "nao") {
    const cancelled = await store.patch(open.id, { status: "cancelado", autoConfirmAt: null, attention: "O cliente não quis confirmar. Veja se ele quer outro horário.", lastInboundAt: input.receivedAt }, { status: "aguardando_confirmacao" });
    if (cancelled) await deps.sendText(input.phoneE164, declinedMessage());
    return done("recusado");
  }
  await store.patch(open.id, { attention: "O cliente respondeu outra coisa. Veja a conversa.", autoConfirmAt: null, lastInboundAt: input.receivedAt }, { status: "aguardando_confirmacao" });
  return done("equipe_responde");
}

export interface ClockResult {
  confirmed: number;
  expired: number;
  resent: number;
  reminded: number;
}

/** Roda a cada poucos minutos: confirma quem não respondeu e refaz envios que falharam. */
export async function runBookingClock(deps: BookingDeps, canContact: (phoneE164: string) => boolean): Promise<ClockResult> {
  const result: ClockResult = { confirmed: 0, expired: 0, resent: 0, reminded: 0 };
  for (const booking of await deps.store.dueForAutoConfirm(deps.now())) {
    if (!booking.phoneE164 || !canContact(booking.phoneE164)) continue;
    if (slotInstant(booking.date, booking.time) <= deps.now()) {
      if (await deps.store.patch(booking.id, { status: "cancelado", autoConfirmAt: null }, { status: "aguardando_confirmacao" })) result.expired++;
      continue;
    }
    if (await confirmBooking(deps, booking.id, "tempo")) result.confirmed++;
  }
  for (const booking of await deps.store.confirmedAwaitingSend(deps.now())) {
    if (!canContact(booking.phoneE164!) || slotInstant(booking.date, booking.time) <= deps.now()) continue;
    if (await deliverConfirmation(deps, booking.id)) result.resent++;
  }
  const today = saoPauloDateISO(deps.now());
  for (const booking of await deps.store.awaitingReminder(today, addDaysIso(today, 1))) {
    if (!canContact(booking.phoneE164!) || slotInstant(booking.date, booking.time) <= deps.now()) continue;
    const due = reminderAt(booking, booking.confirmedAt ?? booking.createdAt);
    if (!due || due > deps.now() || !(await deps.store.claimReminder(booking.id, deps.now()))) continue;
    const sent = await deps.sendReminder(booking.phoneE164!, booking);
    if (sent.success) result.reminded++;
    else await deps.store.patch(booking.id, { attention: "O lembrete não foi enviado. Avise o cliente.", lastSendError: sent.result });
  }
  return result;
}
