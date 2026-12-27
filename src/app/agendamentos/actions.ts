"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";
import { confirmBooking } from "@/lib/booking/flow";
import type { SlotProblem } from "@/lib/booking/rules";
import { getBookingDeps, getBookingStore, jumpParkUse } from "@/lib/booking/runtime";
import { normalizeBrazilianPhoneToE164 } from "@/lib/integrations/whatsapp/phone";
import { isValidIsoDate } from "@/lib/utils/timezone";

const PROBLEMS: Record<SlotProblem, string> = {
  fora_do_atendimento: "Não atendemos nesse dia ou horário.",
  ja_passou: "Esse horário já passou.",
  horario_lotado: "Esse horário já tem 2 clientes.",
  periodo_lotado: "Esse período já está cheio. Limite: 5 carros de manhã (6 se houver um às 08:00) e 6 à tarde.",
};

const text = (form: FormData, key: string, max = 120) => String(form.get(key) ?? "").trim().slice(0, max);

function back(date: string, error?: string): never {
  revalidatePath("/agendamentos");
  const params = new URLSearchParams(isValidIsoDate(date) ? { date } : {});
  if (error) params.set("erro", error);
  redirect(`/agendamentos?${params}`);
}

/** Mesma regra de `/planejamento`: sem sessão individual ligada passa; papel operacional não. */
async function requireAdmin(date: string) {
  const user = await getCurrentUser();
  if (user && user.role !== "admin") back(date, "Sem permissão para esta ação.");
}

export async function addBookingAction(form: FormData) {
  const date = text(form, "date", 10);
  await requireAdmin(date);
  const store = getBookingStore();
  if (!store) back(date, "Banco indisponível.");
  const vehicle = text(form, "vehicle");
  const phone = text(form, "phone", 30);
  const phoneE164 = phone ? normalizeBrazilianPhoneToE164(phone) : null;
  if (!isValidIsoDate(date) || !vehicle) back(date, "Preencha o dia e o veículo.");
  if (phone && !phoneE164) back(date, "Telefone inválido. Use o DDD.");
  const now = new Date();
  const result = await store.reserve(
    {
      phoneE164,
      customerName: text(form, "name") || null,
      vehicle,
      services: [text(form, "services")].filter(Boolean),
      total: null,
      hasQuoteItems: false,
      date,
      time: text(form, "time", 5),
      status: "confirmado",
      confirmedBy: "equipe",
      confirmedAt: now,
      lastInboundAt: null,
      attention: null,
      notes: null,
      source: "equipe",
    },
    now,
    await jumpParkUse(date),
  );
  back(date, result.ok ? undefined : PROBLEMS[result.problem]);
}

/** Confirma em nome do cliente, no horário escolhido, e envia a mensagem com o PDF. */
export async function confirmBookingAction(form: FormData) {
  const date = text(form, "date", 10);
  await requireAdmin(date);
  const deps = getBookingDeps();
  if (!deps) back(date, "Banco indisponível.");
  const booking = await deps.store.get(text(form, "id", 40));
  if (!booking || (booking.status !== "aguardando_confirmacao" && booking.status !== "escolhendo_horario")) back(date, "Esse pedido já foi resolvido.");
  const chosen = await deps.store.chooseTime(booking.id, text(form, "time", 5), new Date(), await deps.externalUse(booking.date));
  if (!chosen.ok) back(date, PROBLEMS[chosen.problem]);
  await confirmBooking(deps, booking.id, "equipe");
  const after = await deps.store.get(booking.id);
  back(date, after?.pdfSentAt ? undefined : "Confirmado, mas o WhatsApp não foi enviado. Avise o cliente.");
}

/** Cancela e libera a vaga. Não envia mensagem ao cliente. */
export async function cancelBookingAction(form: FormData) {
  const date = text(form, "date", 10);
  await requireAdmin(date);
  await getBookingStore()?.patch(text(form, "id", 40), { status: "cancelado", autoConfirmAt: null, attention: null });
  back(date);
}

export async function resolveAttentionAction(form: FormData) {
  const date = text(form, "date", 10);
  await requireAdmin(date);
  await getBookingStore()?.patch(text(form, "id", 40), { attention: null });
  back(date);
}
