CREATE TABLE "source_default_tags" (
	"source_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "source_default_tags_source_id_tag_id_pk" PRIMARY KEY("source_id","tag_id")
);
--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "default_category_id" uuid;--> statement-breakpoint
ALTER TABLE "source_default_tags" ADD CONSTRAINT "source_default_tags_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_default_tags" ADD CONSTRAINT "source_default_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_default_tags_tag_idx" ON "source_default_tags" USING btree ("tag_id");--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_default_category_id_categories_id_fk" FOREIGN KEY ("default_category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;