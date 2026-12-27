import "server-only";
import { getDb } from "@/db/client";
import { loadWhatsappCloudApiConfig } from "@/lib/integrations/whatsapp/config";
import { sendWhatsAppPdf } from "@/lib/integrations/whatsapp/sendDocument";
import { sendWhatsAppText } from "@/lib/integrations/whatsapp/sendText";
import { canUseBooking } from "./config";
import type { BookingDeps, SendOutcome } from "./flow";
import { buildConfirmationPdf, pdfFilename } from "./pdf";
import { createPostgresBookingStore } from "./postgresStore";
import type { BookingStore } from "./store";

const blocked: SendOutcome = { success: false, result: "Envio bloqueado: número fora do modo atual do agendamento ou WhatsApp desligado." };

export function getBookingStore(): BookingStore | null {
  const db = getDb();
  return db ? createPostgresBookingStore(db) : null;
}

/** `null` sem banco. O número é conferido de novo aqui, em todo envio, venha de onde vier. */
export function getBookingDeps(): BookingDeps | null {
  const store = getBookingStore();
  if (!store) return null;
  return {
    store,
    now: () => new Date(),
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
