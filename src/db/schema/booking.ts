import { boolean, date, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { id, source, timestamps } from "./common";

/**
 * Agendamentos de lavação feitos pelo WhatsApp ou lançados pela equipe. Separado de `appointments`
 * (Planejamento), que exige cliente, veículo e serviço já cadastrados.
 */
export const washBookingStatusEnum = pgEnum("wash_booking_status", ["escolhendo_horario", "aguardando_confirmacao", "confirmado", "cancelado"]);

export const washBookings = pgTable(
  "wash_bookings",
  {
    id: id(),
    phoneE164: text("phone_e164"),
    customerName: text("customer_name"),
    vehicle: text("vehicle").notNull(),
    services: jsonb("services").$type<string[]>().notNull(),
    /** `null` = o valor informado não conferiu com a tabela de preços. */
    total: numeric("total", { precision: 12, scale: 2 }),
    hasQuoteItems: boolean("has_quote_items").notNull().default(false),
    slotDate: date("slot_date").notNull(),
    slotTime: text("slot_time").notNull(),
    status: washBookingStatusEnum("status").notNull(),
    confirmedBy: text("confirmed_by"),
    autoConfirmAt: timestamp("auto_confirm_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    attention: text("attention"),
    notes: text("notes"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    textSentAt: timestamp("text_sent_at", { withTimezone: true }),
    pdfSentAt: timestamp("pdf_sent_at", { withTimezone: true }),
    sendAttempts: integer("send_attempts").notNull().default(0),
    lastSendAt: timestamp("last_send_at", { withTimezone: true }),
    lastSendError: text("last_send_error"),
    reminderAt: timestamp("reminder_at", { withTimezone: true }),
    /** `wamid` do pedido: a mesma mensagem nunca cria dois agendamentos. */
    requestMessageId: text("request_message_id").unique(),
    source: source(),
    ...timestamps,
  },
  (t) => [index("wash_bookings_slot_date_idx").on(t.slotDate), index("wash_bookings_phone_idx").on(t.phoneE164)],
);
