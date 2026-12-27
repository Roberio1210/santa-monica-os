import { addDaysIso, saoPauloDateISO } from "@/lib/utils/timezone";

/**
 * Agendamento pelo WhatsApp — regras de vaga e do relógio de confirmação. Puro, sem I/O.
 * Regras definidas pelo gestor (25 e 27/12/2026): até 2 clientes por horário, 6 de manhã e 6 à tarde;
 * sem resposta em 4 horas, o horário é confirmado.
 */
export const MAX_PER_SLOT = 2;
export const MAX_PER_PERIOD = 6;
const CONFIRM_AFTER_MINUTES = 4 * 60;
/** A Meta só aceita mensagem livre até 24h depois da última mensagem do cliente; 1h de folga. */
const SESSION_LIMIT_MS = 23 * 3_600_000;
const MIN = 60_000;

/** Dias sem atendimento. Manter igual à lista da página de agendamento. */
export const CLOSED_DATES: Record<string, string> = {
  "2026-12-25": "Natal",
  "2026-12-26": "recesso de Natal",
  "2027-01-01": "1º de janeiro",
  "2027-01-02": "sábado, 2 de janeiro",
};

const WEEKDAY_HOURS = [8, 9, 10, 11, 13, 14, 15, 16, 17];
const SATURDAY_HOURS = [8, 9, 10, 11];

export type Period = "manha" | "tarde";
export interface SlotUse {
  date: string;
  time: string;
}

/** Instante real de um horário local. São Paulo não tem horário de verão desde 2019. */
export function slotInstant(date: string, time: string): Date {
  return new Date(`${date}T${time}:00-03:00`);
}

function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export function slotsFor(date: string): string[] {
  const day = weekday(date);
  if (day === 0 || CLOSED_DATES[date]) return [];
  return (day === 6 ? SATURDAY_HOURS : WEEKDAY_HOURS).map((h) => `${String(h).padStart(2, "0")}:00`);
}

export function periodOf(time: string): Period {
  return Number(time.slice(0, 2)) < 12 ? "manha" : "tarde";
}

export type SlotProblem = "fora_do_atendimento" | "ja_passou" | "horario_lotado" | "periodo_lotado";

/** `taken` = agendamentos que ocupam vaga naquele dia, já sem o próprio agendamento avaliado. */
export function slotProblem(date: string, time: string, taken: SlotUse[], now: Date): SlotProblem | null {
  if (!slotsFor(date).includes(time)) return "fora_do_atendimento";
  if (slotInstant(date, time) <= now) return "ja_passou";
  const day = taken.filter((t) => t.date === date);
  if (day.filter((t) => t.time === time).length >= MAX_PER_SLOT) return "horario_lotado";
  if (day.filter((t) => periodOf(t.time) === periodOf(time)).length >= MAX_PER_PERIOD) return "periodo_lotado";
  return null;
}

export function freeSlots(date: string, taken: SlotUse[], now: Date): string[] {
  return slotsFor(date).filter((time) => slotProblem(date, time, taken, now) === null);
}

function openWindows(date: string): Array<[Date, Date]> {
  if (slotsFor(date).length === 0) return [];
  return [[slotInstant(date, "08:00"), slotInstant(date, weekday(date) === 6 ? "12:00" : "18:00")]];
}

function addBusinessMinutes(from: Date, minutes: number): Date {
  let left = minutes * MIN;
  let date = saoPauloDateISO(from);
  for (let i = 0; i < 30; i++) {
    for (const [open, close] of openWindows(date)) {
      const start = Math.max(open.getTime(), from.getTime());
      const room = close.getTime() - start;
      if (room <= 0) continue;
      if (left <= room) return new Date(start + left);
      left -= room;
    }
    date = addDaysIso(date, 1);
  }
  return new Date(from.getTime() + minutes * MIN);
}

/** Nunca de madrugada: fora de 8h–20h, antecipa para as 20h anteriores. */
function pullIntoDaytime(at: Date): Date {
  const date = saoPauloDateISO(at);
  if (at > slotInstant(date, "20:00")) return slotInstant(date, "20:00");
  if (at < slotInstant(date, "08:00")) return slotInstant(addDaysIso(date, -1), "20:00");
  return at;
}

/**
 * Quando confirmar sozinho: 4 horas de atendimento depois da pergunta. Antecipa quando isso cairia
 * fora da janela de 24h da Meta ou depois da véspera do próprio horário (1h antes dele).
 */
export function autoConfirmAt(askedAt: Date, lastInboundAt: Date, slot: Date): Date {
  const business = addBusinessMinutes(askedAt, CONFIRM_AFTER_MINUTES).getTime();
  const limit = Math.min(lastInboundAt.getTime() + SESSION_LIMIT_MS, slot.getTime() - 60 * MIN);
  if (business <= limit) return new Date(business);
  const capped = pullIntoDaytime(new Date(limit));
  const soonest = askedAt.getTime() + 15 * MIN;
  if (capped.getTime() >= soonest) return capped;
  return new Date(Math.max(Math.min(limit, slot.getTime()), soonest));
}
