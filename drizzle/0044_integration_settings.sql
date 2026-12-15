CREATE TABLE "integration_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"freshrss_enabled" boolean,
	"freshrss_base_url" text,
	"freshrss_email" text,
	"freshrss_password" text,
	"karakeep_enabled" boolean,
	"karakeep_base_url" text,
	"karakeep_token" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_singleton" CHECK ("integration_settings"."id" = 1),
	CONSTRAINT "integration_freshrss_complete" CHECK ("integration_settings"."freshrss_enabled" is not true or ("integration_settings"."freshrss_base_url" is not null and "integration_settings"."freshrss_email" is not null and "integration_settings"."freshrss_password" is not null)),
	CONSTRAINT "integration_karakeep_complete" CHECK ("integration_settings"."karakeep_enabled" is not true or ("integration_settings"."karakeep_base_url" is not null and "integration_settings"."karakeep_token" is not null)),
	CONSTRAINT "integration_sizes" CHECK (coalesce(length("integration_settings"."freshrss_base_url"), 0) <= 2000 and coalesce(length("integration_settings"."freshrss_email"), 0) <= 320 and coalesce(length("integration_settings"."freshrss_password"), 0) <= 1000 and coalesce(length("integration_settings"."karakeep_base_url"), 0) <= 2000 and coalesce(length("integration_settings"."karakeep_token"), 0) <= 4000)
);
