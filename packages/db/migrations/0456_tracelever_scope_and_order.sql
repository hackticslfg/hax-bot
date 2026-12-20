ALTER TABLE "tracelever_events" ADD COLUMN "observed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "issues_one_tracelever_workspace_digest" ON "issues" USING btree ("org_id") WHERE title = 'TraceLever failing integrations'
  AND source @> '{"type":"webhook","provider":"tracelever"}'::jsonb
  AND channel_id IS NULL AND NOT restricted AND status NOT IN ('done', 'canceled');--> statement-breakpoint
CREATE INDEX "tracelever_events_integration_time_idx" ON "tracelever_events" USING btree ("org_id","client_id","integration","observed_at");--> statement-breakpoint
-- deploy-safe: the new partial index guards workspace digests. The old index only reserved a title.
DROP INDEX "issues_one_tracelever_digest";
