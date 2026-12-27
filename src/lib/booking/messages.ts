import type { Booking } from "./types";

const BOOKING_PAGE_URL = "https://santa-monica-os.vercel.app/agendar";
const ADDRESS = "Rua Vereador Guido Bott, 211, esquina com a Rua Walter Mussi, Santa Mônica, Florianópolis";

export function longDate(date: string): string {
  return new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
}

export function money(value: number): string {
  return `R$ ${value.toLocaleString("pt-BR", { minimumFractionDigits: value % 1 ? 2 : 0 })}`;
}

export function valueLabel(b: Pick<Booking, "total" | "hasQuoteItems">): string | null {
  if (b.total === null) return null;
  if (b.hasQuoteItems) return b.total > 0 ? `${money(b.total)} + itens a consultar` : "A consultar";
  return money(b.total);
}

const hello = (name: string | null) => (name ? `Olá, ${name}!` : "Olá!");

export function bookingLinkMessage(): string {
  return [
    "Olá! Aqui é da Estética Automotiva Santa Mônica. 🚗",
    "",
    "Claro! Escolha o serviço, o dia e o horário aqui:",
    BOOKING_PAGE_URL,
    "",
    "No final, toque em enviar e o seu pedido volta pronto nesta conversa.",
  ].join("\n");
}

export function askMessage(b: Booking): string {
  const value = valueLabel(b);
  return [
    `${hello(b.customerName)} Aqui é da Estética Automotiva Santa Mônica. 🚗`,
    "",
    ...b.services.map((s) => `• ${s}`),
    ...(value ? [`*Total: ${value}*`] : []),
    "",
    `📅 ${longDate(b.date)} às ${b.time}`,
    "",
    "Posso confirmar o seu agendamento?",
  ].join("\n");
}

export function confirmedMessage(b: Booking, by: "cliente" | "tempo"): string {
  return [
    `${hello(b.customerName)} Seu horário está *confirmado* na Estética Automotiva Santa Mônica. ✅`,
    "",
    `📅 ${longDate(b.date)} às ${b.time}`,
    `🚗 ${b.vehicle}`,
    "",
    `Endereço: ${ADDRESS}.`,
    by === "tempo" ? "Como não tivemos resposta, deixamos o seu horário garantido. Se não puder vir, avise por aqui." : "Se precisar remarcar, é só avisar por aqui.",
    "",
    "Segue o PDF com o seu agendamento.",
  ].join("\n");
}

export function reminderMessage(b: Booking, today: string): string {
  return [
    `${hello(b.customerName)} Passando para lembrar do seu horário na Estética Automotiva Santa Mônica. 🚗`,
    "",
    `📅 ${b.date === today ? "Hoje" : "Amanhã"}, ${longDate(b.date)}, às ${b.time}`,
    `🚗 ${b.vehicle}`,
    "",
    `Endereço: ${ADDRESS}.`,
    "Se não puder vir, avise por aqui.",
  ].join("\n");
}

/** Variáveis do modelo aprovado na Meta, na ordem: nome, data, horário, veículo. */
export function reminderTemplateParams(b: Booking): string[] {
  return [b.customerName ?? "cliente", longDate(b.date), b.time, b.vehicle];
}

export function declinedMessage(): string {
  return "Tudo bem, não confirmei o horário. Se quiser outro dia ou horário, escreva por aqui que a nossa equipe te ajuda.";
}

export function alreadyConfirmedMessage(b: Booking): string {
  return `${hello(b.customerName)} Esse horário já está confirmado para você: ${longDate(b.date)} às ${b.time}. Te esperamos!`;
}

export function slotTakenMessage(b: Pick<Booking, "customerName" | "date" | "time">, free: string[]): string {
  if (free.length === 0) {
    return `${hello(b.customerName)} Não temos mais horários para ${longDate(b.date)}. Qual outro dia fica bom para você?`;
  }
  return [`${hello(b.customerName)} O horário das ${b.time} não está mais disponível.`, "", `Para ${longDate(b.date)}, temos: ${free.join(", ")}.`, "", "Qual horário você prefere?"].join("\n");
}
