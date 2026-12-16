# Spec — Nifty bot-user integration (`hackticslfg/hax-bot`)

**Status:** v4.0 (Build-ready) · **Updated:** 2026-12-16 · **Issue:** `#5`
**Verified against:** Nifty OpenAPI v3 `0.203.0` (`https://developers.niftypm.com/docs/openapi/v3.json`), Nifty Webhooks v2 (`https://developers.niftypm.com/docs/webhooks.md`, `/docs/webhook-events.md`), and `hackticslfg/hax-bot` (`origin/main` at migration `0372`).

Supersedes v2.1 (2026-11-30). PR `#3` is closed; PR `#5` is to be reworked onto this document.

---

## 1. Locked decision points

1. **Bot identity = 1 dedicated Nifty member seat per haxbot agent (`1:1` default, shared-seat fallback).**
   Nifty's public v3 API has no third-party bot principal (`user` / `teamMember` only; native "Hired agents" has no public registration API). Provision one Nifty seat per agent (`agent+<handle>@hacktics.com` -> `agents.id` in `agent_nifty_bindings`), plus an optional `is_default_fallback = true` shared seat (`bot@hacktics.com`) that routes by `@handle` in comment text when seat count is capped.
2. **Phase 1 routing = full engine webhook router waking `agentId` directly (not `postAsApp`).**
   Register `"nifty"` as a first-class webhook provider (`POST /api/webhooks/nifty/:endpointId`) and wake the target `agents.id` via `deliverNotice` (same pattern as `packages/engine/src/git/github-events.ts:533`). Waking `agentId` directly preserves the agent's `context_items` memory, org rules, approvals, and Nifty MCP tools (`https://mcp.niftypm.com/mcp`) authenticated as that agent's Nifty seat.
3. **Blast-radius control = explicit project allowlist (`allowed_project_ids`, default deny).**
   `allowed_project_ids` defaults to `'{}'`. Events whose resolved `projectId` is missing or not in `allowed_project_ids` are dropped (`200 OK` no-op). Roll out on internal Hacktics project(s) before enabling any client-shared Nifty project.
4. **Trust boundary & authority mapping.**
   All Nifty text (task titles, descriptions, comments, filenames) enters the prompt wrapped in `[marker removed]`. Resolve `triggeredBy.teamMemberId` via `GET /api/v3/members/{id}` -> match email to haxbot `users.email` + `organization_members` (`canTalkTo` at `github-events.ts:500`). Unmatched/guest Nifty users run with `behind = null` so sensitive actions still pause on internal haxbot approval cards.
5. **Loop & edit-storm guards.**
   Drop events unless `triggeredBy.source === "human"` and `triggeredBy.teamMemberId` is **not** in `agent_nifty_bindings.nifty_member_id` for that team. Because Nifty `message.updated` delivers the **full current resource with no diff**, persist `(org_id, nifty_message_id, nifty_member_id)` in `nifty_handled_mentions` so comment edits only wake an agent newly added to `tagged`.

## 2. Exact Nifty v3 API & webhook contracts

Base URL: `https://openapi.niftypm.com/api/v3`
Auth header on every call: `Authorization: Bearer <nft_user_... | nft_oauth_...>`
Rate-limit headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (honor `429` backoff).

### 2.1 Seat invitation & token verification (install / settings)

- **Invite bot seat** (optional helper via admin token; otherwise invite in Nifty UI):
  `POST /api/v3/members` — scope `members:write`, role permission `inviteToTeam` (or `inviteToProject` when `projectId` is passed). Consumes 1 seat (`409` at plan cap); idempotent on existing active email.

```json
{
  "email": "agent+iggy@hacktics.com",
  "name": "Iggy",
  "roleId": "member"
}
```

- **Verify each bot seat's token on save:**
  `GET /api/v3/members/me` — scope `members:read`.
  - Returns `{ "id": "<teamMemberId>", "userId": "<userId>", "name": "...", "email": "...", "pending": false, "removed": false, "team": { "id": "<teamId>", "name": "..." } }`.
  - Store `nifty_member_id = res.id` and `nifty_team_id = res.team.id`. Reject if `pending === true`, `removed === true`, or `team.id` differs from the org's bound Nifty team.

### 2.2 Workspace webhook registration & lifecycle (1 per Nifty team)

- **Register:** `POST /api/v3/webhooks` — scope `webhooks:write`, role permission `manageWebhooks`, optional `Idempotency-Key` (10-min window).

```json
{
  "name": "haxbot (<orgSlug>)",
  "url": "https://haxbot.hacktics.com/api/webhooks/nifty/<endpointId>",
  "events": ["message.created", "message.updated", "task.assignees.added"],
  "apiVersion": "latest",
  "active": true
}
```

- **Note on wildcards:** `task.*` matches lifecycle events only, **not** `task.assignees.added` (`task.*.*`). List the 3 exact event names above.
- **Response (`201`, `webhookCreated`):** `{ "id": "<webhookId>", "secret": "whsec_<shown_once>", "events": [...], "apiVersion": "latest", "active": true, "failCount": 0 }`. Encrypt `secret` immediately into `webhook_endpoints.secret_ciphertext` (`secret` is never returned on `GET`).
- **Health, secret rotation & recovery:**
  - `POST /api/v3/webhooks/{id}/test` (`webhooks:write`) — sends synthetic probe (`payload: { "_test": true, ... }`, `triggeredBy: { "source": "system" }`).
  - `GET /api/v3/webhooks/{id}/deliveries?limit=25` (`webhooks:read`) — newest-first delivery attempts (kept 30 days).
  - `PATCH /api/v3/webhooks/{id}` with `{ "active": true }` (`webhooks:write`) — re-enables after 10 consecutive failed events auto-disable the webhook and resets `failCount` to `0`.
  - `POST /api/v3/webhooks/{id}/rotate-secret` (`webhooks:write`) — mints a new `whsec_...` with **zero overlap window**.
  - **Never return HTTP `410 Gone`** from our receiver unless intentionally deleting the webhook in Nifty.

### 2.3 Inbound webhook verification & payload shapes

**HTTP request (`POST /api/webhooks/nifty/:endpointId`, 10-second timeout):**

| Header | Format / rule |
| --- | --- |
| `X-Webhook-Signature` | `t=<unix_seconds>,v1=<hex_hmac_sha256>` where `v1 = HMAC-SHA256(secret, "${t}.${rawBody}")` over **raw request bytes**. Compare via `crypto.timingSafeEqual`; reject if `abs(now_s - t) > 300`. |
| `X-Webhook-Delivery-Id` | `<webhookId>:<eventId>` — identical across all retries (up to 4 retries: ~30s, ~5m, ~30m, ~2h). Deduplicate on this in `webhook_events`. |
| `X-Webhook-Event` | Exact event name (e.g. `message.created`, `message.updated`, `task.assignees.added`, or `message.test` on `/test`). |
| `X-Webhook-Id` | `<webhookId>` |
| `User-Agent` | `Nifty-Webhooks/2.0` |

**Delivery envelope:**

```json
{
  "eventId": "Qm7vR2xLp0aZ9tKd",
  "type": "message.created",
  "aggregateType": "message",
  "aggregateId": "4SsY67bC",
  "teamId": "Hf0SZf1HdkBAr2Xp",
  "projectId": null,
  "triggeredBy": {
    "userId": "RawEFOKjU5yw9hM",
    "teamMemberId": "Mb3kQ9wRt6vY0zAe",
    "source": "human"
  },
  "timestamp": "2026-09-04T11:38:38.495Z",
  "payload": {}
}
```

- **Actor vs member ids:** `triggeredBy.teamMemberId` equals `member.id` from `GET /api/v3/members/me` and `GET /api/v3/members/{id}`. Do **not** compare `triggeredBy.teamMemberId` with `payload.message.createdByActorId` (actor ids are separate UUIDs under `GET /api/v3/actors/{id}`).
- **`message.created` & `message.updated`:** `payload.message` contains `{ id, text, type, taskId, chatId, documentId, fileId, annotationId, parentMessageId, tagged: ["<teamMemberId>"], files: ["<fileId>"], createdByActorId }`. `message.updated` carries **only the full current `message` object (no `previous` / `changedFields` diff)**. Match `payload.message.tagged` (plus fallback `<@([0-9A-Za-z_!]+)>` in `text`) against `agent_nifty_bindings.nifty_member_id`.
- **`task.assignees.added`:** membership event payload is `{ "parentId": "<taskId>", "relatedId": "<teamMemberId>", "relation": "assignees" }` (one delivery per added assignee). Match `payload.relatedId` against `agent_nifty_bindings.nifty_member_id`.
- **Project resolution:** top-level `projectId` can be `null`; resolve `projectId` from the hydrated task/chat/doc before checking `allowed_project_ids`.
- **Ack SLA:** persist to `webhook_events`, enqueue async wake job, and return `200 OK` within `< 1s` (Nifty aborts at `10s`).

### 2.4 Context hydration & outbound replies (as the woken agent's seat)

1. **Hydrate task & recent thread** (using the target agent's `token_ciphertext`):
   - `GET /api/v3/tasks/{taskId}?expand=project,status,list,assignees,labels,subtasks,checklists,files` (`tasks:read`)
   - `GET /api/v3/messages?taskId={taskId}&limit=20` (`messages:read`; or `chatId` / `documentId` / `fileId` matching the message parent)
   - `GET /api/v3/members/{triggeredBy.teamMemberId}` (`members:read`, cached per `(team_id, member_id)` for 15 min)
2. **Post reply comment back to Nifty:**
   `POST /api/v3/messages` — scope `messages:write`, header `Idempotency-Key: haxbot-run-<runId>`.
   - **On a task / doc / file (`oneOf` strict rule in OpenAPI `messageCreate`):** `{ "taskId": "KfS0ha8P", "text": "<@Mb3kQ9wRt6vY0zAe> Spec landed and linked.", "tagged": ["Mb3kQ9wRt6vY0zAe"] }`.
     **Critical:** `messageCreate` enforces `oneOf` across `taskId`, `chatId`, `documentId`, `fileId`, `annotationId`, `parentMessageId`, `recipientMemberId`. **Never** send `parentMessageId` alongside `taskId` (`parentMessageId` is valid only for thread replies on a `chatId` discussion message; combining keys returns `400 validation_failed`).
   - **On a project/group chat discussion:** `{ "parentMessageId": "<rootChatMessageId>", "text": "...", "tagged": ["..."] }`.

## 3. `hackticslfg/hax-bot` implementation map (`origin/main`)

1. **DB migration `packages/db/migrations/0373_nifty_bot_integration.sql` & `packages/db/src/schema/connectors.ts`:**
   - `agent_nifty_bindings`: `(id uuid PK, org_id uuid FK, agent_id uuid FK -> agents.id ON DELETE CASCADE, nifty_team_id text NOT NULL, nifty_member_id text NOT NULL, nifty_email text, token_ciphertext bytea NOT NULL, is_default_fallback boolean NOT NULL DEFAULT false, allowed_project_ids text[] NOT NULL DEFAULT '{}', created_at timestamptz)` with `UNIQUE (org_id, nifty_team_id, nifty_member_id)`.
   - `nifty_items` (mirrors `github_items` at `connectors.ts:328`): `(id uuid PK, org_id uuid FK, agent_id uuid FK, thread_id uuid FK, team_id text NOT NULL, kind text NOT NULL, target_id text NOT NULL, project_id text, last_event_at timestamptz)` with `UNIQUE (org_id, agent_id, team_id, kind, target_id)` so repeat mentions on the same task/doc/chat thread resume the same haxbot `thread_id`.
   - `nifty_handled_mentions`: `(org_id uuid, nifty_message_id text, nifty_member_id text, run_id uuid, created_at timestamptz, PRIMARY KEY (org_id, nifty_message_id, nifty_member_id))` for `message.updated` mention deduplication.
2. **Webhook provider (`packages/engine/src/webhooks.ts:18`, `apps/server/src/routes/webhooks.ts:181`):**
   - Add `"nifty"` to `WEBHOOK_PROVIDERS` and `Provider`.
   - Wire `verifyNiftySignature` (`X-Webhook-Signature` `t=...,v1=...`, raw body bytes, 300s window), `extractEventId` (`X-Webhook-Delivery-Id`), and `extractMeta` (`X-Webhook-Event`).
3. **Nifty wake & reply engine (`packages/engine/src/nifty-events.ts`):**
   - Filter `_test` probes, non-human / bot-seat `triggeredBy`, non-allowlisted `projectId`, and already-handled `(message.id, memberId)` pairs.
   - Hydrate target context, wrap in `[marker removed]`, resolve `canTalkTo`, wake `agentId` via `deliverNotice` in the mapped `nifty_items.thread_id`, and post the agent's final reply via `POST /api/v3/messages` (`Idempotency-Key: haxbot-run-<runId>`).
4. **Settings UI (`packages/client` Connectors -> Nifty):**
   - Per-agent seat binding table (agent, Nifty PAT/OAuth token -> `GET /members/me` check, verified member badge, fallback toggle), project allowlist multi-select (`GET /api/v3/projects`), and 1-click webhook registration/test (`POST /api/v3/webhooks`, `POST /api/v3/webhooks/{id}/test`).

## 4. Open PR reconciliation (`hackticslfg/hax-bot`)

- **Close/supersede PR `#3`** (`agents/lodi/nifty-bot-spec`): holds the obsolete 2026-11-30 v2 draft (`X-Nifty-*` headers, single-bot `postAsApp` framing). **Done — closed.**
- **Rebase & align draft PR `#5`** (`agents/gadget/nifty-bot-impl`, opened 2026-12-16): keep its `verifyNiftySignature` (`X-Webhook-Signature: t=...,v1=...`), `X-Webhook-Delivery-Id` dedup, and SSRF tests; replace `nifty_installs` (1-bot-per-workspace + `postAsApp`) with `agent_nifty_bindings` + `nifty_items` + `nifty_handled_mentions` waking `agentId` directly, and add `allowed_project_ids` default-deny gating. Every Nifty payload shape flagged as unverified in PR `#5` is verified in §2 above.
- **What v2 leaves behind and must go:** `packages/engine/src/nifty.ts` (3 hits for `nifty_installs` / `postAsApp`), `apps/server/src/routes/nifty.ts`, `packages/adapters/nifty.ts`, its schema and tests. This is a replacement, not a patch.
