-- POA-42: TraceLever failure receiver. Delivery is at-least-once, so one row per event_id.
CREATE TABLE IF NOT EXISTS tracelever_events (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  client_id text NOT NULL,
  integration text NOT NULL,
  state text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, event_id)
);

-- POA-42 §3: one digest task per workspace, even when two failures land at the same moment.
CREATE UNIQUE INDEX IF NOT EXISTS issues_one_tracelever_digest
  ON issues (org_id) WHERE title = 'TraceLever failing integrations';
