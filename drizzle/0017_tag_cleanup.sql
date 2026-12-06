CREATE TABLE "tag_merge_suggestions" (
	"source_tag_id" uuid PRIMARY KEY NOT NULL,
	"target_tag_id" uuid NOT NULL,
	"source_key" text NOT NULL,
	"target_key" text NOT NULL,
	CONSTRAINT "tag_merge_suggestion_distinct" CHECK ("tag_merge_suggestions"."source_tag_id" <> "tag_merge_suggestions"."target_tag_id")
);
--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" ADD CONSTRAINT "tag_merge_suggestions_source_tag_id_tags_id_fk" FOREIGN KEY ("source_tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_merge_suggestions" ADD CONSTRAINT "tag_merge_suggestions_target_tag_id_tags_id_fk" FOREIGN KEY ("target_tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tag_merge_suggestions_target_idx" ON "tag_merge_suggestions" USING btree ("target_tag_id");