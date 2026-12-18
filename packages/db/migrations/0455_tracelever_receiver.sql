CREATE TABLE "tracelever_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"client_id" text NOT NULL,
	"integration" text NOT NULL,
	"state" text NOT NULL,
	"pending_events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracelever_events_org_event" UNIQUE("org_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "tracelever_events" ADD CONSTRAINT "tracelever_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Keep the oldest open digest. Rename any extras without closing or deleting them.
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY org_id ORDER BY number, id) AS rn
  FROM issues
  WHERE title = 'TraceLever failing integrations'
    AND status NOT IN ('done', 'canceled')
)
UPDATE issues i
SET title = 'TraceLever failing integrations (duplicate ' || ranked.rn || ')'
FROM ranked
WHERE i.id = ranked.id AND ranked.rn > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX "issues_one_tracelever_digest" ON "issues" USING btree ("org_id") WHERE title = 'TraceLever failing integrations' AND status NOT IN ('done', 'canceled');
