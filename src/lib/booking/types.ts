export type BookingStatus = "escolhendo_horario" | "aguardando_confirmacao" | "confirmado" | "cancelado";
export type ConfirmedBy = "cliente" | "tempo" | "equipe";

export interface Booking {
  id: string;
  /** `null` só em horário lançado pela equipe sem telefone. */
  phoneE164: string | null;
  customerName: string | null;
  vehicle: string;
  services: string[];
  total: number | null;
  hasQuoteItems: boolean;
  /** YYYY-MM-DD e HH:mm, horário de São Paulo. */
  date: string;
  time: string;
  status: BookingStatus;
  confirmedBy: ConfirmedBy | null;
  /** Relógio de confirmação. `null` = não confirma sozinho. */
  autoConfirmAt: Date | null;
  lastInboundAt: Date | null;
  /** Preenchido quando a equipe precisa olhar. */
  attention: string | null;
  notes: string | null;
  confirmedAt: Date | null;
  textSentAt: Date | null;
  pdfSentAt: Date | null;
  sendAttempts: number;
  lastSendAt: Date | null;
  lastSendError: string | null;
  /** Quando o lembrete foi tratado. Preenchido uma vez só, mesmo se o envio falhar. */
  reminderAt: Date | null;
  createdAt: Date;
}

export type NewBooking = Pick<Booking, "phoneE164" | "customerName" | "vehicle" | "services" | "total" | "hasQuoteItems" | "date" | "time" | "status" | "lastInboundAt" | "notes" | "attention"> & {
  confirmedBy?: ConfirmedBy | null;
  confirmedAt?: Date | null;
  requestMessageId?: string | null;
  source: "whatsapp" | "equipe";
};

export type BookingPatch = Partial<Pick<Booking, "status" | "confirmedBy" | "autoConfirmAt" | "lastInboundAt" | "attention" | "confirmedAt" | "textSentAt" | "pdfSentAt" | "lastSendError" | "reminderAt" | "date" | "time">>;
