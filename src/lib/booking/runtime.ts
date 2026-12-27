import "server-only";
import { getDb } from "@/db/client";
import { fetchJumpParkAgenda, fetchJumpParkArrivals, type JumpParkAgenda, type JumpParkAppointment } from "@/lib/integrations/jumppark/scheduling";
import { saoPauloDateISO } from "@/lib/utils/timezone";
import { loadWhatsappCloudApiConfig } from "@/lib/integrations/whatsapp/config";
import { sendWhatsAppPdf, sendWhatsAppPdfTemplate } from "@/lib/integrations/whatsapp/sendDocument";
import { sendWhatsAppText } from "@/lib/integrations/whatsapp/sendText";
import { resolveMessageWindow } from "@/lib/integrations/whatsapp/templates";
import { canUseBooking, reminderTemplateName } from "./config";
import type { BookingDeps, SendOutcome } from "./flow";
import { reminderMessage, reminderTemplateParams } from "./messages";
import { buildConfirmationPdf, pdfFilename } from "./pdf";
import { createPostgresBookingStore } from "./postgresStore";
import { toSlotTime, type ExternalUse } from "./rules";
import type { BookingStore } from "./store";

const blocked: SendOutcome = { success: false, result: "Envio bloqueado: número fora do modo atual do agendamento ou WhatsApp desligado." };

export function getBookingStore(): BookingStore | null {
  const db = getDb();
  return db ? createPostgresBookingStore(db) : null;
}

export interface JumpParkDay {
  agenda: JumpParkAgenda;
  /** Só existe para hoje: antes do dia ninguém deu entrada. */
  arrivals: JumpParkAgenda | null;
  use: ExternalUse[];
}

const toUse = (a: JumpParkAppointment): ExternalUse => ({ date: a.date, time: toSlotTime(a.time), plate: a.plate, phones: a.phones });

export async function loadJumpParkDay(date: string): Promise<JumpParkDay> {
  const [agenda, arrivals] = await Promise.all([fetchJumpParkAgenda(date), date === saoPauloDateISO() ? fetchJumpParkArrivals(date) : null]);
  return { agenda, arrivals, use: [agenda, arrivals].flatMap((r) => (r?.ok ? r.appointments.map(toUse) : [])) };
}

export const jumpParkUse = async (date: string): Promise<ExternalUse[]> => (await loadJumpParkDay(date)).use;

/** `null` sem banco. O número é conferido de novo aqui, em todo envio, venha de onde vier. */
export function getBookingDeps(): BookingDeps | null {
  const store = getBookingStore();
  if (!store) return null;
  return {
    store,
    now: () => new Date(),
    externalUse: jumpParkUse,
    async sendReminder(phone, booking) {
      const config = canUseBooking(phone) ? loadWhatsappCloudApiConfig() : null;
      if (!config) return blocked;
      const now = new Date();
      if (resolveMessageWindow(booking.lastInboundAt, now) === "sessao") {
        const text = await sendWhatsAppText(config, phone, reminderMessage(booking, saoPauloDateISO(now)));
        if (!text.success || booking.pdfSentAt) return text;
        return sendWhatsAppPdf(config, phone, buildConfirmationPdf(booking), pdfFilename(booking));
      }
      const name = reminderTemplateName();
      if (!name) return { success: false, result: "Fora da janela de 24h e sem modelo de lembrete aprovado pela Meta." };
      return sendWhatsAppPdfTemplate(config, phone, { name, language: "pt_BR" }, reminderTemplateParams(booking), buildConfirmationPdf(booking), pdfFilename(booking));
    },
    async sendText(phone, text) {
      const config = canUseBooking(phone) ? loadWhatsappCloudApiConfig() : null;
      return config ? sendWhatsAppText(config, phone, text) : blocked;
    },
    async sendPdf(phone, booking) {
      const config = canUseBooking(phone) ? loadWhatsappCloudApiConfig() : null;
      return config ? sendWhatsAppPdf(config, phone, buildConfirmationPdf(booking), pdfFilename(booking)) : blocked;
    },
  };
}
