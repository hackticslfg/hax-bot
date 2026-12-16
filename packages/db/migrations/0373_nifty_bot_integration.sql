-- 0373: Nifty bot-user integration (v4.0 spec, docs/specs/nifty-bot-user-integration.md).
-- One Nifty member seat per haxbot agent (+ optional shared fallback seat). Replaces the v2 single-install design.

CREATE TABLE IF NOT EXISTS agent_nifty_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  nifty_team_id text NOT NULL,
  nifty_member_id text NOT NULL,
  nifty_email text,
  token_ciphertext bytea NOT NULL,
  wrapped_data_key bytea,
  kek_id text,
  is_default_fallback boolean NOT NULL DEFAULT false,
  -- default deny: every Nifty project is dropped until a person allows it
  allowed_project_ids text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, nifty_team_id, nifty_member_id)
);
CREATE INDEX IF NOT EXISTS agent_nifty_bindings_agent_idx ON agent_nifty_bindings (org_id, agent_id);

CREATE TABLE IF NOT EXISTS nifty_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  thread_id uuid,
  team_id text NOT NULL,
  kind text NOT NULL,
  target_id text NOT NULL,
  project_id text,
  last_event_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, agent_id, team_id, kind, target_id)
);

-- message.updated carries no diff, so a comment edit wakes an agent only when it is newly tagged
CREATE TABLE IF NOT EXISTS nifty_handled_mentions (
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  nifty_message_id text NOT NULL,
  nifty_member_id text NOT NULL,
  run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, nifty_message_id, nifty_member_id)
);

DROP TABLE IF EXISTS nifty_deliveries;
DROP TABLE IF EXISTS nifty_task_links;
DROP TABLE IF EXISTS nifty_installs;
