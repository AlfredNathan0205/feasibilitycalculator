ALTER TYPE "public"."final_status" ADD VALUE 'amendments_required';--> statement-breakpoint
ALTER TYPE "public"."requirement_state" ADD VALUE 'amendments_requested';--> statement-breakpoint
CREATE TABLE "brief_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brief_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"inputs" jsonb NOT NULL,
	"decision_snapshot" jsonb NOT NULL,
	"returned_because" jsonb,
	"amended_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approval_requirements" DROP CONSTRAINT "approval_requirements_rejection_comment_ck";--> statement-breakpoint
ALTER TABLE "approval_requirements" ADD COLUMN "round" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "approval_requirements" ADD COLUMN "superseded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "approval_requirements" ADD COLUMN "superseded_reason" text;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "amendments_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "brief_revisions" ADD CONSTRAINT "brief_revisions_brief_id_briefs_id_fk" FOREIGN KEY ("brief_id") REFERENCES "public"."briefs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brief_revisions" ADD CONSTRAINT "brief_revisions_amended_by_users_id_fk" FOREIGN KEY ("amended_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brief_revisions_brief_revision_key" ON "brief_revisions" USING btree ("brief_id","revision");--> statement-breakpoint
CREATE INDEX "brief_revisions_brief_id_idx" ON "brief_revisions" USING btree ("brief_id");--> statement-breakpoint
ALTER TABLE "approval_requirements" ADD CONSTRAINT "approval_requirements_rejection_comment_ck" CHECK ("approval_requirements"."state"::text NOT IN ('rejected', 'amendments_requested') OR ("approval_requirements"."comment" IS NOT NULL AND length(btrim("approval_requirements"."comment")) > 0));