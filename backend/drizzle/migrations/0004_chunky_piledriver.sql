CREATE TABLE IF NOT EXISTS "ai_response_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source_message_id" uuid,
	"source_review_id" uuid,
	"source" text NOT NULL,
	"memory_hash" text NOT NULL,
	"memory_text" text NOT NULL,
	"intent" text,
	"product_key" text,
	"product_title" text,
	"keywords_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"context_json" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"weight" integer DEFAULT 1 NOT NULL,
	"last_matched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_response_memories" ADD CONSTRAINT "ai_response_memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_response_memories" ADD CONSTRAINT "ai_response_memories_source_message_id_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_response_memories" ADD CONSTRAINT "ai_response_memories_source_review_id_ai_feedback_reviews_id_fk" FOREIGN KEY ("source_review_id") REFERENCES "public"."ai_feedback_reviews"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_response_memories_user_hash_unique" ON "ai_response_memories" USING btree ("user_id","memory_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_response_memories_user_status_updated_idx" ON "ai_response_memories" USING btree ("user_id","status","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_response_memories_user_intent_status_idx" ON "ai_response_memories" USING btree ("user_id","intent","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_response_memories_user_product_status_idx" ON "ai_response_memories" USING btree ("user_id","product_key","status");