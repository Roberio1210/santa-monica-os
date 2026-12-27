import "server-only";
import { brazilianNineDigitEquivalent, normalizeBrazilianPhoneToE164 } from "@/lib/integrations/whatsapp/phone";

export type BookingMode = "desligado" | "teste" | "ativo";

/** Desligado por padrão: só `BOOKING_WHATSAPP_MODE` com um valor exato liga alguma coisa. */
export function bookingMode(): BookingMode {
  const mode = process.env.BOOKING_WHATSAPP_MODE;
  return mode === "teste" || mode === "ativo" ? mode : "desligado";
}

/** Em teste, só os números de `BOOKING_TEST_PHONES` (separados por vírgula). */
export function canUseBooking(phoneE164: string): boolean {
  const mode = bookingMode();
  if (mode !== "teste") return mode === "ativo";
  const allowed = (process.env.BOOKING_TEST_PHONES ?? "").split(",").map((p) => normalizeBrazilianPhoneToE164(p));
  const equivalent = brazilianNineDigitEquivalent(phoneE164);
  return allowed.some((p) => p !== null && (p === phoneE164 || p === equivalent));
}

/** Nome do modelo de lembrete já aprovado pela Meta. Vazio = lembrete só dentro da janela de 24h. */
export function reminderTemplateName(): string | null {
  return process.env.BOOKING_REMINDER_TEMPLATE?.trim() || null;
}
