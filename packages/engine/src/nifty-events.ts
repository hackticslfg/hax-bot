import { createHmac, timingSafeEqual } from "node:crypto";
import { and, type Database, eq, inArray, schema, sql } from "@agenteschat/db";
import { deliverNotice } from "./delivery";
import { openPersonAgentDm } from "./dms";

const { agentNiftyBindings, agents, niftyHandledMentions, niftyItems, organizationMembers, users } = schema;

/** Nifty signs with `t=<unix>,v1=<hex>` over "${t}.${rawBody}"; older than this is a replay. */
export const NIFTY_SIGNATURE_WINDOW_S = 300;

export function verifyNiftySignature(
  secret: string,
  rawBody: string,
  header: string | null,
  nowS: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  const parts = new Map(
    header
      .split(",")
      .map((kv) => kv.split("=", 2))
      .filter((kv) => kv.length === 2)
      .map(([k, v]) => [k.trim(), v.trim()]),
  );
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1");
  if (!Number.isFinite(t) || !v1 || Math.abs(nowS - t) > NIFTY_SIGNATURE_WINDOW_S) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(v1);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type NiftyBinding = {
  agentId: string;
  agentHandle: string | null;
  niftyMemberId: string;
  niftyEmail: string | null;
  isDefaultFallback: boolean;
  allowedProjectIds: string[];
};

export type NiftyDecision =
  | {
      action: "drop";
      reason: "not_a_mention" | "not_human" | "bot_seat" | "project_not_allowed" | "no_agent" | "duplicate";
    }
  | { action: "wake"; agentId: string; projectId: string; messageId: string; memberId: string; summary: string };

type Payload = Record<string, unknown>;
const get = (o: unknown, ...p: string[]): unknown =>
  p.reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Payload)[k] : undefined), o);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A Nifty comment id that a mention belongs to: the message, its thread root, or the item it is on. */
export function niftyMessageOf(payload: Payload) {
  const message = (get(payload, "message") ?? payload) as Payload;
  const id = str(message.id) || str(get(payload, "id"));
  // Nifty's messageCreate is oneOf: a message is on a task OR a thread, never both.
  const onTask = str(message.taskId) || str(get(payload, "taskId"));
  const onParent = str(message.parentMessageId) || str(get(payload, "parentMessageId"));
  return { id, onTask, onParent, invalid: Boolean(onTask && onParent) };
}

/**
 * Whether a Nifty event wakes an agent, and which (v4.0 spec §3): default deny on projects, humans only, never a
 * bound bot seat, one wake per (message, seat). Pure: the caller persists and delivers.
 */
export function decideNiftyEvent(input: {
  event: string;
  payload: Payload;
  bindings: NiftyBinding[];
  handled: boolean;
}): NiftyDecision {
  const { event, payload, bindings, handled } = input;
  if (event !== "messageCreate" && event !== "message.updated") return { action: "drop", reason: "not_a_mention" };
  const message = niftyMessageOf(payload);
  if (message.invalid || !message.id) return { action: "drop", reason: "not_a_mention" };
  if (str(get(payload, "triggeredBy", "source")) !== "human") return { action: "drop", reason: "not_human" };
  const actor = str(get(payload, "triggeredBy", "teamMemberId"));
  if (!actor || bindings.some((b) => b.niftyMemberId === actor)) return { action: "drop", reason: "bot_seat" };
  const projectId = str(get(payload, "projectId")) || str(get(payload, "message", "projectId"));
  // Default deny: an empty allowlist means every project is dropped.
  if (!projectId || !bindings.some((b) => b.allowedProjectIds.includes(projectId))) {
    return { action: "drop", reason: "project_not_allowed" };
  }
  const mention = [...bindings].find((b) => !b.isDefaultFallback && mentions(payload, b));
  const binding = mention ?? bindings.find((b) => b.isDefaultFallback);
  if (!binding) return { action: "drop", reason: "no_agent" };
  if (handled) return { action: "drop", reason: "duplicate" };
  const title = str(get(payload, "message", "text")) || str(get(payload, "title"));
  return {
    action: "wake",
    agentId: binding.agentId,
    projectId,
    messageId: message.id,
    memberId: binding.niftyMemberId,
    summary: `Nifty mention in ${projectId}: ${title.slice(0, 200)}`,
  };
}

/** `@agent+handle@hacktics.com` is how a seat's mention arrives: match it against the binding's seat. */
function mentions(payload: Payload, binding: NiftyBinding) {
  const raw = get(payload, "message", "mentions") ?? get(payload, "mentions");
  const list = Array.isArray(raw) ? raw : [];
  return list.some((m) => {
    const id = str(get(m, "teamMemberId")) || str(get(m, "id"));
    if (id) return id === binding.niftyMemberId;
    const email = str(get(m, "email")).toLowerCase();
    return Boolean(email) && email === (binding.niftyEmail ?? "").toLowerCase();
  });
}

/**
 * The webhook path: persist the wake (one row per message and seat, so a Nifty retry or a `message.updated` storm
 * cannot wake the same agent twice) and return the decision. Delivery to the agent's conversation is wired by the
 * caller: `deliverNotice` on the `niftyItems.threadId` of this item.
 */
export async function handleNiftyEvent(
  deps: { db: Database },
  orgId: string,
  headers: Headers,
  payload: Payload,
): Promise<NiftyDecision> {
  const event = headers.get("x-nifty-event")?.trim() || str(get(payload, "event")) || "messageCreate";
  const rows = await deps.db
    .select({
      agentId: agentNiftyBindings.agentId,
      agentHandle: agents.handle,
      niftyMemberId: agentNiftyBindings.niftyMemberId,
      niftyEmail: agentNiftyBindings.niftyEmail,
      isDefaultFallback: agentNiftyBindings.isDefaultFallback,
      allowedProjectIds: agentNiftyBindings.allowedProjectIds,
    })
    .from(agentNiftyBindings)
    .leftJoin(agents, eq(agents.id, agentNiftyBindings.agentId))
    .where(eq(agentNiftyBindings.orgId, orgId));
  const bindings: NiftyBinding[] = rows.map((r) => ({ ...r, allowedProjectIds: r.allowedProjectIds ?? [] }));
  const message = niftyMessageOf(payload);
  const handledRows =
    message.id && bindings.length
      ? await deps.db
          .select({ memberId: niftyHandledMentions.niftyMemberId })
          .from(niftyHandledMentions)
          .where(
            and(
              eq(niftyHandledMentions.orgId, orgId),
              eq(niftyHandledMentions.niftyMessageId, message.id),
              inArray(
                niftyHandledMentions.niftyMemberId,
                bindings.map((b) => b.niftyMemberId),
              ),
            ),
          )
      : [];
  const decision = decideNiftyEvent({
    event,
    payload,
    bindings,
    handled: handledRows.some((h) => bindings.some((b) => b.niftyMemberId === h.memberId)),
  });
  if (decision.action === "wake") {
    const inserted = await deps.db
      .insert(niftyHandledMentions)
      .values({ orgId, niftyMessageId: decision.messageId, niftyMemberId: decision.memberId })
      .onConflictDoNothing()
      .returning({ id: niftyHandledMentions.niftyMessageId });
    if (!inserted.length) return { action: "drop", reason: "duplicate" };
    const teamId = str(get(payload, "teamId"));
    const kind = str(get(payload, "taskId")) ? "task" : str(get(payload, "docId")) ? "doc" : "chat";
    const targetId = str(get(payload, "taskId")) || str(get(payload, "docId")) || decision.messageId;
    if (teamId) {
      await deps.db
        .insert(niftyItems)
        .values({ orgId, agentId: decision.agentId, teamId, kind, targetId, projectId: decision.projectId })
        .onConflictDoUpdate({
          target: [niftyItems.orgId, niftyItems.agentId, niftyItems.teamId, niftyItems.kind, niftyItems.targetId],
          set: { lastEventAt: new Date(), projectId: decision.projectId },
        });
    }
  }
  return decision;
}

/**
 * Brings an accepted mention to the agent it was addressed to: in the DM of the org member whose Nifty seat wrote it,
 * the only conversation a seat has no channel id for. Anything else stays recorded with behind = null.
 * Reuses the channel_work notice (agent-only: no preview, no unread for people): a mention is work waiting.
 */
export async function wakeNiftyAgent(
  deps: { db: Database },
  orgId: string,
  actorEmail: string | null,
  decision: { agentId: string; projectId: string | null; summary: string; url?: string | null },
) {
  if (!actorEmail) return null;
  const [person] = await deps.db
    .select({ id: users.id })
    .from(users)
    .innerJoin(organizationMembers, and(eq(organizationMembers.userId, users.id), eq(organizationMembers.orgId, orgId)))
    .where(eq(sql`lower(${users.email})`, actorEmail.toLowerCase()))
    .limit(1);
  if (!person) return null;
  const dm = await openPersonAgentDm(deps.db, orgId, person.id, decision.agentId);
  return deps.db.transaction((tx) =>
    deliverNotice(tx, {
      orgId,
      agentId: decision.agentId,
      channelId: dm.id,
      threadId: null,
      hop: 0,
      stretchId: null,
      notice: {
        kind: "channel_work",
        text: decision.summary,
        from: "Nifty",
        refs: { who: actorEmail, ...(decision.projectId ? { project: decision.projectId } : {}), ...(decision.url ? { url: decision.url } : {}) },
      },
      wake: true,
      trigger: "dm",
      readOutside: true,
    }),
  );
}
