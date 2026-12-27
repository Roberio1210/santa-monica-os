import type { ExternalUse, SlotProblem } from "./rules";
import type { Booking, BookingPatch, BookingStatus, NewBooking } from "./types";

export const MAX_SEND_ATTEMPTS = 3;
/** Um envio em andamento só pode ser retomado por outro processo depois deste tempo. */
export const SEND_RETRY_AFTER_MS = 5 * 60_000;

export type ReserveResult = { ok: true; booking: Booking } | { ok: false; problem: SlotProblem; free: string[] };

export interface BookingStore {
  /** Confere a vaga e grava numa operação só, sem deixar dois pedidos ocuparem o mesmo lugar. */
  reserve(input: NewBooking, now: Date, external: ExternalUse[]): Promise<ReserveResult>;
  /** Troca o horário de um agendamento em aberto, com a mesma garantia. */
  chooseTime(id: string, time: string, now: Date, external: ExternalUse[]): Promise<ReserveResult>;
  /** Grava sem ocupar vaga (cliente ainda escolhendo o horário). */
  createWithoutSlot(input: NewBooking): Promise<Booking>;
  get(id: string): Promise<Booking | null>;
  findOpenByPhone(phoneE164: string): Promise<Booking | null>;
  findUpcomingConfirmed(phoneE164: string, fromDate: string): Promise<Booking[]>;
  listByDate(date: string): Promise<Booking[]>;
  listNeedingAttention(fromDate: string): Promise<Booking[]>;
  /** Só altera se o estado atual ainda for o esperado; `null` = outro processo chegou antes. */
  patch(id: string, patch: BookingPatch, onlyIf?: { status?: BookingStatus; noAttention?: boolean }): Promise<Booking | null>;
  dueForAutoConfirm(now: Date): Promise<Booking[]>;
  confirmedAwaitingSend(now: Date): Promise<Booking[]>;
  /** Confirmados de um intervalo de datas que ainda não tiveram o lembrete tratado. */
  awaitingReminder(fromDate: string, toDate: string): Promise<Booking[]>;
  /** Marca o lembrete como tratado; `null` = outro processo chegou antes. */
  claimReminder(id: string, now: Date): Promise<Booking | null>;
  /** Reserva o direito de enviar: dois processos nunca enviam a mesma confirmação ao mesmo tempo. */
  claimSend(id: string, now: Date): Promise<Booking | null>;
}
