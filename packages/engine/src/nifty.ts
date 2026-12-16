import { createNiftyClient, type KeyWrapper, NiftyApiError, verifyNiftySignature } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import { recordAudit } from "./audit";
import { openSecret, sealSecret, sha256 } from "./crypto";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { INTEGRATION_LIMITS, type IntegrationPrincipal } from "./integrations/apps";
import { postAsApp, type TrafficDeps } from "./integrations/traffic";
import { requireChangePermission, requirePermission } from "./organizations";
import { PermanentJobError } from "./outbox";
import { standingRefusal } from "./standing";

const { agentRuns, channels, messages, niftyDeliveries, niftyInstalls, niftyTaskLinks, organizationSettings } = schema;

/**
 * Nifty bot member (ADR 0269). Nifty has no bot identity for outside apps, so the bot is a Nifty member the
 * workspace controls: a person makes it in Nifty and gives us its personal access token. We register a webhook with
 * that token; a comment that tags the bot becomes an integration app's message in the chosen channel (one thread per
 * Nifty task, so agents answer as they would anyone outside, ADR 0251), and an agent's reply to it goes back to the
 * task as the bot. Off until an admin turns on `organization_settings.nifty`.
 */
export interface NiftyDeps {
  db: Database;
  keyWrappers: KeyWrapper[];
  /** `outboundFetch()` in the server; a fake Nifty in tests. */
  fetch: typeof fetch;
  /** Tests: a fake Nifty's address instead of `NIFTY_API_URL`. */
  baseUrl?: string;
}

export interface NiftyView {
  enabled: boolean;
  install: {
    channelId: string;
    botName: string;
    botMemberId: string;
    status: "active" | "broken";
    lastError: string | null;
    createdAt: string;
  } | null;
}

type Install = typeof niftyInstalls.$inferSelect;

const aad = (orgId: string, installId: string, what: "token" | "webhook") => `nifty|${what}|${orgId}|${installId}`;

const tokenOf = (deps: NiftyDeps, row: Install) =>
  openSecret(
    deps.keyWrappers,
    { ciphertext: row.tokenCiphertext, wrappedDataKey: row.tokenWrappedDataKey, kekId: row.tokenKekId },
    aad(row.orgId, row.id, "token"),
  );

const clientOf = async (deps: NiftyDeps, row: Install) =>
  createNiftyClient(await tokenOf(deps, row), deps.fetch, deps.baseUrl);

export async function niftyEnabled(db: Database, orgId: string) {
  const [row] = await db
    .select({ on: organizationSettings.nifty })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return row?.on === true;
}

const installOf = async (db: Database, orgId: string) =>
  (await db.select().from(niftyInstalls).where(eq(niftyInstalls.orgId, orgId)))[0] ?? null;

export async function niftyStatus(db: Database, actorId: string, orgId: string): Promise<NiftyView> {
  await requirePermission(db, actorId, orgId, "manage_connectors");
  const [enabled, row] = await Promise.all([niftyEnabled(db, orgId), installOf(db, orgId)]);
  return {
    enabled,
    install: row && {
      channelId: row.channelId,
      botName: row.botName,
      botMemberId: row.botMemberId,
      status: row.status,
      lastError: row.lastError,
      createdAt: row.createdAt.toISOString(),
    },
  };
}

/** The workspace's switch. Off stops both directions at once; the install and its webhook stay. */
export async function setNiftyEnabled(db: Database, actorId: string, orgId: string, enabled: boolean) {
  await requireChangePermission(db, actorId, orgId, "manage_connectors");
  await db
    .insert(organizationSettings)
    .values({ orgId, nifty: enabled })
    .onConflictDoUpdate({ target: organizationSettings.orgId, set: { nifty: enabled, updatedAt: new Date() } });
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: enabled ? "nifty.enabled" : "nifty.disabled",
    target: { type: "organization", id: orgId },
  });
  return niftyStatus(db, actorId, orgId);
}

/**
 * Connects the bot with its member's token: reads who it is, registers the webhook at
 * `{publicUrl}/api/integrations/nifty/{installId}/events` and keeps the token and the webhook's secret sealed.
 */
export async function connectNifty(
  deps: NiftyDeps & { publicUrl: string },
  actorId: string,
  orgId: string,
  input: { channelId: string; token: string },
) {
  await requireChangePermission(deps.db, actorId, orgId, "manage_connectors");
  if (!(await niftyEnabled(deps.db, orgId))) throw new ConflictError("Turn Nifty on first", "nifty.off");
  if (await installOf(deps.db, orgId)) throw new ConflictError("Nifty is already connected", "nifty.connected");
  const [channel] = await deps.db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.id, input.channelId),
        eq(channels.kind, "channel"),
        isNull(channels.archivedAt),
      ),
    );
  if (!channel) throw new ValidationError("Pick one of the workspace's channels", "nifty.channel");
  const token = input.token.trim();
  const client = createNiftyClient(token, deps.fetch, deps.baseUrl);
  const me = await client.me().catch((error) => {
    if (error instanceof NiftyApiError && (error.status === 401 || error.status === 403)) {
      throw new ValidationError("Nifty didn't accept this token", "nifty.token");
    }
    throw error;
  });
  if (!me.id) throw new ValidationError("Nifty didn't say whose token this is", "nifty.token");
  const id = Bun.randomUUIDv7();
  const url = `${deps.publicUrl.replace(/\/$/, "")}/api/integrations/nifty/${id}/events`;
  const hook = await client.createWebhook("agentes.chat", url).catch((error) => {
    if (error instanceof NiftyApiError && error.status < 500) {
      throw new ValidationError(`Nifty refused the webhook (${error.status})`, "nifty.webhook");
    }
    throw error;
  });
  try {
    if (!hook.id || !hook.secret) throw new Error("Nifty returned no webhook secret");
    const wrapper = deps.keyWrappers[0];
    if (!wrapper) throw new Error("no key wrapper");
    const t = await sealSecret(wrapper, token, aad(orgId, id, "token"));
    const w = await sealSecret(wrapper, hook.secret, aad(orgId, id, "webhook"));
    await deps.db.transaction(async (tx) => {
      await tx.insert(niftyInstalls).values({
        id,
        orgId,
        channelId: input.channelId,
        tokenCiphertext: t.ciphertext,
        tokenWrappedDataKey: t.wrappedDataKey,
        tokenKekId: t.kekId,
        botMemberId: me.id,
        botName: me.name || "Bot",
        webhookId: hook.id,
        webhookSecretCiphertext: w.ciphertext,
        webhookWrappedDataKey: w.wrappedDataKey,
        webhookKekId: w.kekId,
        installedByUserId: actorId,
      });
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: actorId },
        action: "nifty.connected",
        target: { type: "nifty_install", id },
        details: { botMemberId: me.id, channelId: input.channelId },
      });
    });
  } catch (error) {
    // Nothing of ours points at the webhook now: take it back so Nifty stops calling.
    await client.deleteWebhook(hook.id).catch(() => {});
    throw error;
  }
  return niftyStatus(deps.db, actorId, orgId);
}

/**
 * Removes the webhook in Nifty (best effort: a token Nifty no longer takes can't) and forgets the install, its
 * links and deliveries. The token itself is revoked in Nifty by a person, and the bot member removed there.
 */
export async function disconnectNifty(deps: NiftyDeps, actorId: string, orgId: string) {
  await requireChangePermission(deps.db, actorId, orgId, "manage_connectors");
  const row = await installOf(deps.db, orgId);
  if (!row) throw new NotFoundError("Nifty isn't connected", "nifty.not_connected");
  const webhookRemoved = await (await clientOf(deps, row))
    .deleteWebhook(row.webhookId)
    .then(() => true)
    .catch(() => false);
  await deps.db.delete(niftyInstalls).where(eq(niftyInstalls.id, row.id));
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "nifty.disconnected",
    target: { type: "nifty_install", id: row.id },
    details: { webhookRemoved },
  });
  return { webhookRemoved };
}

/** A webhook body as Nifty documents it: an envelope, the resource under `payload.{resource}`. */
interface NiftyEvent {
  type?: unknown;
  triggeredBy?: { userId?: unknown; teamMemberId?: unknown } | null;
  payload?: {
    // The v3 Message fields Nifty lists (`text`, `taskId`, `tagged`, `createdByActorId`); Nifty shows no example
    // of a `message.created` body, so each is read as optional and checked.
    message?: { id?: unknown; text?: unknown; taskId?: unknown; tagged?: unknown; createdByActorId?: unknown };
  } | null;
}

export type NiftyOutcome =
  | { status: 200; outcome: "posted" | "duplicate" | `ignored:${string}` }
  | { status: 400 | 401 | 404; outcome: string };

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether the comment calls the bot: tagged (Nifty's mention list), or its name after an @ in the words. */
export function mentionsBot(message: { text: string; tagged: unknown }, bot: { memberId: string; name: string }) {
  if (Array.isArray(message.tagged) && message.tagged.some((t) => t === bot.memberId)) return true;
  return bot.name !== "" && new RegExp(`(^|[^\\w])@${escapeRegExp(bot.name)}(?![\\w])`, "i").test(message.text);
}

/**
 * `POST /api/integrations/nifty/{installId}/events`: checks the signature over the raw bytes, keeps each delivery id
 * once, drops the bot's own comments, and posts a comment that mentions the bot in the task's thread. Answers 200
 * for anything it decided to drop, so Nifty doesn't retry it; a failure to post forgets the delivery and throws,
 * so Nifty's retry tries again.
 */
export async function receiveNiftyEvent(
  deps: NiftyDeps & TrafficDeps,
  installId: string,
  rawBody: string,
  headers: Headers,
  nowMs = Date.now(),
): Promise<NiftyOutcome> {
  const [row] = await deps.db.select().from(niftyInstalls).where(eq(niftyInstalls.id, installId));
  if (!row) return { status: 404, outcome: "not_found" };
  const secret = await openSecret(
    deps.keyWrappers,
    { ciphertext: row.webhookSecretCiphertext, wrappedDataKey: row.webhookWrappedDataKey, kekId: row.webhookKekId },
    aad(row.orgId, row.id, "webhook"),
  );
  if (!verifyNiftySignature(secret, headers.get("x-webhook-signature"), rawBody, nowMs)) {
    return { status: 401, outcome: "invalid_signature" };
  }
  if (!(await niftyEnabled(deps.db, row.orgId))) return { status: 200, outcome: "ignored:off" };
  const deliveryId = headers.get("x-webhook-delivery-id")?.trim() ?? "";
  if (!deliveryId || deliveryId.length > 200) return { status: 400, outcome: "delivery_id" };
  const fresh = await deps.db
    .insert(niftyDeliveries)
    .values({ orgId: row.orgId, installId: row.id, deliveryId, payloadHash: sha256(rawBody) })
    .onConflictDoNothing()
    .returning({ id: niftyDeliveries.deliveryId });
  if (!fresh.length) return { status: 200, outcome: "duplicate" };
  const settle = async (status: string) => {
    await deps.db
      .update(niftyDeliveries)
      .set({ status })
      .where(and(eq(niftyDeliveries.installId, row.id), eq(niftyDeliveries.deliveryId, deliveryId)));
    return { status: 200 as const, outcome: status as `ignored:${string}` };
  };
  let event: NiftyEvent;
  try {
    event = JSON.parse(rawBody) as NiftyEvent;
  } catch {
    return settle("ignored:invalid_json");
  }
  if (event.type !== "message.created") return settle("ignored:event");
  const m = event.payload?.message;
  const taskId = typeof m?.taskId === "string" ? m.taskId : "";
  const text = typeof m?.text === "string" ? m.text.trim() : "";
  if (!taskId || !text) return settle("ignored:not_task_comment");
  // Loop guard: whatever the bot wrote never starts a run.
  if (event.triggeredBy?.teamMemberId === row.botMemberId || m?.createdByActorId === row.botMemberId) {
    return settle("ignored:own");
  }
  if (!mentionsBot({ text, tagged: m?.tagged }, { memberId: row.botMemberId, name: row.botName })) {
    return settle("ignored:no_mention");
  }
  if (await standingRefusal(deps.db, row.orgId)) return settle("ignored:standing");
  try {
    await postMention(deps, row, { taskId, text, messageId: typeof m?.id === "string" ? m.id : null, deliveryId });
  } catch (error) {
    await deps.db
      .delete(niftyDeliveries)
      .where(and(eq(niftyDeliveries.installId, row.id), eq(niftyDeliveries.deliveryId, deliveryId)));
    throw error;
  }
  await settle("posted");
  return { status: 200, outcome: "posted" };
}

const principalOf = (row: Install): IntegrationPrincipal => ({
  kind: "integration",
  appId: row.id,
  orgId: row.orgId,
  name: "Nifty",
  color: "teal",
  channels: new Map([[row.channelId, { canPost: true }]]),
});

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

async function postMention(
  deps: NiftyDeps & TrafficDeps,
  row: Install,
  c: { taskId: string; text: string; messageId: string | null; deliveryId: string },
) {
  const [link] = await deps.db
    .select()
    .from(niftyTaskLinks)
    .where(and(eq(niftyTaskLinks.installId, row.id), eq(niftyTaskLinks.niftyTaskId, c.taskId)));
  const max = INTEGRATION_LIMITS.text;
  if (link) {
    await postAsApp(deps, principalOf(row), {
      channelId: row.channelId,
      threadId: link.threadRootId,
      text: clip(c.text, max),
      idempotencyKey: c.deliveryId,
    });
    await deps.db
      .update(niftyTaskLinks)
      .set({ lastSeenMessageId: c.messageId })
      .where(and(eq(niftyTaskLinks.installId, row.id), eq(niftyTaskLinks.niftyTaskId, c.taskId)));
    return;
  }
  // The first mention on a task opens its thread with what the task says; a task the bot can't read still gets
  // the comment.
  const task = await (await clientOf(deps, row)).task(c.taskId).catch(() => null);
  const head = task ? `Nifty task: ${task.name}\n\n${clip(task.description ?? "", 2000)}`.trim() : "Nifty task";
  const { message } = await postAsApp(deps, principalOf(row), {
    channelId: row.channelId,
    text: clip(`${head}\n\n---\n${c.text}`, max),
    idempotencyKey: c.deliveryId,
  });
  // ponytail: two first mentions of one task at the same instant open two threads; the first link wins and the
  // second thread's replies don't go back. A row taken before posting if that shows up.
  await deps.db
    .insert(niftyTaskLinks)
    .values({
      orgId: row.orgId,
      installId: row.id,
      niftyTaskId: c.taskId,
      threadRootId: message.id,
      lastSeenMessageId: c.messageId,
    })
    .onConflictDoNothing();
}

/**
 * Job `nifty.reply` (queued by the message's own insert for an agent's message in the bot's channel): when the run
 * answered a Nifty mention, its message goes to that task as a comment by the bot. Anything else in the channel
 * stays here. A 401 marks the install broken; a 403 or 404 (the bot isn't in the task's project) is final; a 429,
 * a 5xx or the network is tried again by the outbox.
 */
export async function deliverNiftyReply(deps: NiftyDeps, orgId: string, installId: string, messageId: string) {
  if (!(await niftyEnabled(deps.db, orgId))) return;
  const [row] = await deps.db
    .select()
    .from(niftyInstalls)
    .where(and(eq(niftyInstalls.orgId, orgId), eq(niftyInstalls.id, installId)));
  if (row?.status !== "active") return;
  const [m] = await deps.db
    .select({ body: messages.body, runId: messages.agentRunId })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, messageId),
        eq(messages.authorType, "agent"),
        isNull(messages.deletedAt),
        sql`${messages.meta} -> 'notice' is null and coalesce(${messages.meta} ->> 'confidential', '') <> 'true'`,
      ),
    );
  if (!m?.runId || !m.body) return;
  const [trigger] = await deps.db
    .select({ id: messages.id, threadId: messages.threadId })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.id, m.runId),
        eq(messages.authorType, "app"),
        sql`${messages.meta} -> 'app' ->> 'id' = ${installId}::text`,
      ),
    );
  if (!trigger) return;
  const [link] = await deps.db
    .select({ taskId: niftyTaskLinks.niftyTaskId })
    .from(niftyTaskLinks)
    .where(
      and(eq(niftyTaskLinks.installId, installId), eq(niftyTaskLinks.threadRootId, trigger.threadId ?? trigger.id)),
    );
  if (!link) return;
  const record = (set: Partial<Install>) =>
    deps.db
      .update(niftyInstalls)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(niftyInstalls.id, installId));
  try {
    await (await clientOf(deps, row)).comment(link.taskId, m.body, `agentes-${messageId}`);
  } catch (error) {
    if (!(error instanceof NiftyApiError)) {
      await record({ lastError: "network" });
      throw error;
    }
    const lastError = `http_${error.status}`;
    // A personal access token has no refresh: a person connects the bot again.
    if (error.status === 401) {
      await record({ status: "broken", lastError });
      throw new PermanentJobError("Nifty refused the bot's token");
    }
    await record({ lastError });
    if (error.status === 408 || error.status === 429 || error.status >= 500) throw error;
    throw new PermanentJobError(`Nifty answered ${error.status}`);
  }
  if (row.lastError) await record({ lastError: null });
}
