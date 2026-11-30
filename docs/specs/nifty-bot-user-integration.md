# Spec — Nifty bot-user integration

Status: v2.1, 2026-11-30 · Author: Lodi · Mirrors the Drive doc *Spec: Nifty bot-user integration (haxbot fork)* (v2).

Goal: an agent of this fork appears in Nifty as a user with its own name and avatar, real members @mention it on a task, and it does the work and answers in the task thread.

## 1. What Nifty allows today

- No third-party bot identity. There is no public bot account type an app can register. The official MCP server connects Claude/ChatGPT/Cursor as the person: everything it does is authored by that member.
- "Hired agents" (own name + own key) are announced but still marked Coming soon.
- So the only identity we can give a bot today is a real member account we control, authenticated with its own PAT (or OAuth token) and driven by webhooks.

## 2. Approach

One-click install from the fork, no manual token pasting:

1. People page, Integrations, Connect Nifty, Nifty OAuth consent (a human with admin rights).
2. Callback provisions: a dedicated Nifty member for the bot, invite it to the chosen projects, store the token, register the webhook.
3. Nifty POSTs task/comment events, we detect @bot, run the agent, reply as the bot member in the thread.

Fallback path (kept, not primary): a person manually creates the bot member and pastes a PAT. Same code path after provisioning.

## 3. Where it lives in this repo

- apps/server: OAuth start/callback and webhook receiver, routes under /integrations/nifty/*
- packages/adapters: new nifty adapter (REST client + webhook signature verify)
- packages/engine: event to run orchestration, reusing the existing run pipeline
- packages/db: migration for install/member/task-link/delivery tables
- apps/web: Connect Nifty UI on the Integrations page, same pattern as the other providers

No new service, no new dependency: plain fetch against the Nifty REST API.

## 4. Data model

- nifty_install: workspace, nifty_team_id, encrypted access+refresh token, scopes, installed_by, created_at
- nifty_bot_member: install_id, nifty_member_id, display name, avatar, projects invited to
- nifty_task_link: nifty_task_id, local run/thread id, last_seen_comment_id
- nifty_delivery: webhook delivery id (dedupe), payload hash, status

Tokens encrypted at rest, never in logs, never in the client bundle.

## 5. Flows

Install. GET /integrations/nifty/start, consent, GET /integrations/nifty/callback?code=..., exchange code, create bot member, invite to selected projects, subscribe webhook, redirect to a success screen showing the handle and where it was added.

Mention. Nifty webhook (task comment created), verify signature, dedupe on delivery id, ignore if author is the bot, parse mention, if @bot present enqueue a run with task description, thread and attachments, post a short on-it comment, run, post the result as the bot member, mark delivery processed.

Thread replies. A mention in a thread resumes the same run context (nifty_task_link), so follow-up questions do not restart from zero.

## 6. Rules the bot follows

- Acts only on tasks where it was mentioned or assigned. No sweeping.
- Answers in the thread, one comment per turn, no comment spam.
- Never closes, reassigns or deletes tasks. Status changes only when explicitly asked.
- No credentials, customer data or secrets in comments.
- Loop guard: bot-authored events never trigger a run.

## 7. Edge cases

- Bot member not in the project: reply with a clear add-me-to-the-project failure, no silent retries
- 401: refresh once, then mark the install broken and tell the installer
- Webhook retries: delivery-id dedupe, idempotent comment post
- Long tasks: edit the same progress comment instead of posting new ones
- 429: back off, keep the queue

## 8. Milestones

1. Adapter, webhook receiver and dedupe, unit-tested against recorded payloads
2. Manual-PAT path end to end on a scratch Nifty team (mention, comment as bot)
3. OAuth install and provisioning (bot member, invites, webhook)
4. Integrations UI with success and failure states
5. Docs: self-hosting env vars and admin screenshots

## 9. Acceptance

- A member types @bot summarize this task in Nifty and gets a useful answer in the thread, authored by the bot's own account, within a minute
- The bot never appears as the installer in the activity log
- Uninstalling removes the webhook and revokes the token; a human can remove the bot member in Nifty

## 10. Open questions

- Auto-create the bot member, or ask the human to create it and hand us the PAT (avoids creating accounts in their team)?
- One bot per install, or one bot per project?
- When Nifty ships Hired agents, migrate to the native identity and keep our member path as fallback.
