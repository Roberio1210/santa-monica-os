ALTER TABLE "commercial_policy" ADD COLUMN "max_installments_up_to_threshold" integer;--> statement-breakpoint
ALTER TABLE "commercial_policy" ADD COLUMN "min_negotiation_amount" numeric(12, 2);--> statement-breakpoint
UPDATE "commercial_policy" SET "max_installments_up_to_threshold" = 4, "min_negotiation_amount" = 500 WHERE "active" AND "max_installments" = 6;