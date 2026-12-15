ALTER TABLE "budget_settings" ADD COLUMN "extra_requests" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "budget_settings" ADD COLUMN "extra_day_utc" date;--> statement-breakpoint
ALTER TABLE "budget_settings" ADD COLUMN "extra_granted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "budget_settings" ADD CONSTRAINT "budget_extra" CHECK ("budget_settings"."extra_requests" between 0 and 100000);