CREATE TABLE "worker_heartbeats" (
	"worker" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"processing" text NOT NULL,
	CONSTRAINT "worker_heartbeat_processing" CHECK ("worker_heartbeats"."processing" in ('enabled', 'disabled', 'refused'))
);
