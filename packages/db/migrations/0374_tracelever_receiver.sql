-- POA-42: TraceLever failure receiver. Delivery is at-least-once, so one row per event_id.
CREATE TABLE IF NOT EXISTS tracelever_events (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  client_id text NOT NULL,
  integration text NOT NULL,
  state text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tracelever_events_org_event UNIQUE (org_id, event_id)
);
--> statement-breakpoint
-- POA-42 §3: one OPEN digest per workspace. An existing workspace may already hold more than one
-- open issue with this title (the v1 handler made no such promise), so the oldest by board number stays the
-- digest and the others are renamed out of the way: nothing is closed, deleted or reassigned, because a person
-- closes tasks, never this receiver.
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
-- Closed digests keep their title, so the predicate carries the status: the next failure must be able to make
-- a new task after a person closes the old one.
CREATE UNIQUE INDEX IF NOT EXISTS issues_one_tracelever_digest
  ON issues (org_id)
  WHERE title = 'TraceLever failing integrations' AND status NOT IN ('done', 'canceled');
