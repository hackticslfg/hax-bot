# 0269. A Nifty bot as a member the workspace controls

- Status: Proposed
- Date: 2026-12-15
- Code: adapter `packages/adapters/src/nifty.ts` (`createNiftyClient`, `verifyNiftySignature`); engine
  `packages/engine/src/nifty.ts` (`connectNifty`, `disconnectNifty`, `setNiftyEnabled`, `receiveNiftyEvent`,
  `deliverNiftyReply`), the `nifty.reply` row in `insertMessageWithRuns` (`messages.ts`); schema
  `packages/db/src/schema/nifty.ts` and `organization_settings.nifty`; server `apps/server/src/routes/nifty.ts`;
  tests `packages/adapters/test/nifty.test.ts`, `apps/server/test/nifty.test.ts`; spec
  `docs/specs/nifty-bot-user-integration.md`

## Context

People who plan their work in Nifty want to mention an agent on a task and get the answer in the task's thread.
Nifty has no bot identity for outside apps: its MCP server and OAuth tokens act as the person who granted them, so
whatever they post is that person's. The only identity a bot can have there today is a member account of its own,
with its own token, and Nifty's webhooks to hear it being mentioned.

## Decision

1. **The bot is a Nifty member the workspace controls.** A person creates it in Nifty (its name and picture are the
   bot's), makes a personal access token for it and sends it with the channel its mentions go to
   (`POST …/organizations/{orgId}/nifty`; a Settings card on the same routes comes next). The server reads who the
   token is (`GET /members/me`), registers a webhook for `message.created` at
   `{PUBLIC_URL}/api/integrations/nifty/{installId}/events`, and keeps the token and the webhook's secret sealed with
   the workspace's key. One bot per workspace.
2. **Off by default, per workspace.** `organization_settings.nifty`, changed by whoever may `manage_connectors`. Off
   stops both directions at once; the install and its webhook stay so turning it back on needs nothing else.
3. **A mention is an integration app's message (ADR 0251).** The webhook checks the signature over the raw bytes
   (`t=…,v1=…`, HMAC-SHA256, 5 minutes), keeps each `X-Webhook-Delivery-Id` once (`nifty_deliveries`), drops what the
   bot wrote (the loop guard: the event's `triggeredBy.teamMemberId` or the message's `createdByActorId` is the bot)
   and comments that don't tag it, then posts as the app `Nifty` in the channel: the task's first mention opens a
   thread with the task's name and description, later ones go in it (`nifty_task_links`). Agents answer as they
   answer any outside text: routing, mentions and a run's bounds are the integration app's.
4. **An agent's answer goes back as the bot.** The message's own insert queues `nifty.reply` for an agent's message
   from a run in the bot's channel; the job sends it only when the run's trigger is the bot's own post, to that
   task (`POST /messages` with `taskId`), with the bot's token. A person's message in the channel, or an agent's
   answer to one, never leaves. A 401 marks the install `broken` for a person to connect it again; a 403 or 404 (the
   bot isn't in the task's project) is final and shown as the last error; a 429, a 5xx or the network are tried
   again by the outbox.
5. **Disconnecting** deletes the webhook in Nifty and the install here. The token is revoked in Nifty by a person,
   who also removes the bot member there.

## Not now

- OAuth install and creating the bot member for the workspace: Nifty's API has no call that makes a member, and an
  OAuth token acts as the person who granted it, so the bot would post as them. When Nifty ships its own agent
  identity, it takes this path's place and the member stays as the fallback.
- Editing one progress comment for long work, attachments, and a reply when the bot isn't in a task's project.
