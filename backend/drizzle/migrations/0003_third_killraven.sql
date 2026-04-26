CREATE TABLE IF NOT EXISTS "ai_feedback_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"source_message_id" uuid,
	"source" text DEFAULT 'extension_improvement_pill' NOT NULL,
	"raw_note" text NOT NULL,
	"sanitized_note" text NOT NULL,
	"generated_text" text NOT NULL,
	"sanitized_generated_text" text NOT NULL,
	"reason" text,
	"classification" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"context_json" jsonb,
	"admin_notes" text,
	"reviewed_at" timestamp with time zone,
	"promoted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_feedback_reviews" ADD CONSTRAINT "ai_feedback_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ai_feedback_reviews" ADD CONSTRAINT "ai_feedback_reviews_source_message_id_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_feedback_reviews_status_created_idx" ON "ai_feedback_reviews" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_feedback_reviews_classification_idx" ON "ai_feedback_reviews" USING btree ("classification");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_feedback_reviews_user_created_idx" ON "ai_feedback_reviews" USING btree ("user_id","created_at");