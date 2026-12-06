CREATE TABLE "category_votes" (
	"article_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"value" integer NOT NULL,
	"voted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "category_votes_article_id_category_id_pk" PRIMARY KEY("article_id","category_id"),
	CONSTRAINT "category_vote_value" CHECK ("category_votes"."value" in (-1, 0, 1))
);
--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "manual_offset" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "score_definitions" ADD COLUMN "include_category_weight" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "category_votes" ADD CONSTRAINT "category_votes_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_votes" ADD CONSTRAINT "category_votes_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "category_votes_category_idx" ON "category_votes" USING btree ("category_id");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "category_offset_finite" CHECK ("categories"."manual_offset" > '-Infinity'::float8 and "categories"."manual_offset" < 'Infinity'::float8);