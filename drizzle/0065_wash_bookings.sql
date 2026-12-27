CREATE TYPE "public"."wash_booking_status" AS ENUM('escolhendo_horario', 'aguardando_confirmacao', 'confirmado', 'cancelado');--> statement-breakpoint
CREATE TABLE "wash_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone_e164" text,
	"customer_name" text,
	"vehicle" text NOT NULL,
	"services" jsonb NOT NULL,
	"total" numeric(12, 2),
	"has_quote_items" boolean DEFAULT false NOT NULL,
	"slot_date" date NOT NULL,
	"slot_time" text NOT NULL,
	"status" "wash_booking_status" NOT NULL,
	"confirmed_by" text,
	"auto_confirm_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"attention" text,
	"notes" text,
	"confirmed_at" timestamp with time zone,
	"text_sent_at" timestamp with time zone,
	"pdf_sent_at" timestamp with time zone,
	"send_attempts" integer DEFAULT 0 NOT NULL,
	"last_send_at" timestamp with time zone,
	"last_send_error" text,
	"request_message_id" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wash_bookings_request_message_id_unique" UNIQUE("request_message_id")
);
--> statement-breakpoint
CREATE INDEX "wash_bookings_slot_date_idx" ON "wash_bookings" USING btree ("slot_date");--> statement-breakpoint
CREATE INDEX "wash_bookings_phone_idx" ON "wash_bookings" USING btree ("phone_e164");