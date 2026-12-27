import "server-only";
import { getDb } from "@/db/client";
import { fetchJumpParkAgenda } from "@/lib/integrations/jumppark/scheduling";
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

export async function jumpParkUse(date: string): Promise<ExternalUse[]> {
  const agenda = await fetchJumpParkAgenda(date);
  return agenda.ok ? agenda.appointments.map((a) => ({ date: a.date, time: toSlotTime(a.time), plate: a.plate, phones: a.phones })) : [];
}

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
