import type { PubSub, RealtimeEvent } from "@agenteschat/adapters";
import { and, type Database, desc, eq, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { publishMessageCreated } from "./events";
import { commentIssue, createIssue } from "./issues";
import { insertMessage, messageView } from "./messages";
import {
  DIGEST_TITLE,
  decideTraceLeverEvent,
  parseTraceLeverEvent,
  type TraceLeverDecision,
} from "./tracelever-events";
import { untrustedBlock } from "./untrusted";
import { SIGNATURE_WINDOW_S } from "./webhook-signature";

const { agents, channels, issues, traceleverEvents } = schema;

/** Commit the receipt, task changes, and pending publications together. A retry can then finish publishing. */
export async function handleTraceLeverEvent(
  deps: { db: Database; pubsub: PubSub },
  orgId: string,
  payload: Record<string, unknown>,
  configuredClients: readonly string[],
): Promise<TraceLeverDecision> {
  const decision = decideTraceLeverEvent({ event: parseTraceLeverEvent(payload), configuredClients });
  if (decision.action === "drop") return decision;
  const { eventId, clientId, clientName, integration, state, error, firstSeenAt, lastOkAt } = decision.event;
  // ponytail: undated events follow receipt order. Use an emitter sequence when one is available.
  const time = Date.parse((state === "ok" ? lastOkAt : firstSeenAt) ?? "");
  if (time > Date.now() + SIGNATURE_WINDOW_S * 1000) return { action: "drop", reason: "bad_payload" };
  const observedAt = Number.isFinite(time) ? new Date(time) : null;
  const receipt = and(eq(traceleverEvents.orgId, orgId), eq(traceleverEvents.eventId, eventId));

  const result = await deps.db.transaction(async (tx): Promise<TraceLeverDecision> => {
    // Serialize digest changes across webhook deliveries. The index also protects against concurrent board edits.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`tracelever:${orgId}`}, 0))`);
    const [previous] = await tx.select({ id: traceleverEvents.id }).from(traceleverEvents).where(receipt);
    if (previous) return { action: "drop", reason: "duplicate" };

    if (observedAt) {
      const [latest] = await tx
        .select({ at: traceleverEvents.observedAt, state: traceleverEvents.state })
        .from(traceleverEvents)
        .where(
          and(
            eq(traceleverEvents.orgId, orgId),
            eq(traceleverEvents.clientId, clientId),
            eq(traceleverEvents.integration, integration),
            isNotNull(traceleverEvents.observedAt),
          ),
        )
        .orderBy(desc(traceleverEvents.observedAt), desc(traceleverEvents.state))
        .limit(1);
      if (
        latest?.at &&
        (latest.at > observedAt || (latest.at.getTime() === time && latest.state === "ok" && state === "failing"))
      )
        return { action: "drop", reason: "stale" };
    }

    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.handle, "hax"), isNull(agents.archivedAt)));
    if (!agent) return { action: "drop", reason: "missing_agent" };
    const [ops] = await tx
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.orgId, orgId), eq(channels.name, "tracelever-ops"), isNull(channels.archivedAt)));
    const [open] = await tx
      .select({ id: issues.id })
      .from(issues)
      .where(and(eq(issues.orgId, orgId), schema.traceLeverOpenDigest))
      .limit(1);
    const pendingEvents: [string, RealtimeEvent][] = [];
    const writes = {
      db: tx as unknown as Database,
      pubsub: {
        ...deps.pubsub,
        publish: async (topic: string, event: RealtimeEvent) => void pendingEvents.push([topic, event]),
      },
    };
    const actor = { type: "agent" as const, agentId: agent.id, channelId: ops?.id ?? "" };
    if (decision.action === "recovered") {
      if (open) {
        const text = `${decision.key}\n${lastOkAt ?? new Date().toISOString()}`;
        await commentIssue(writes, actor, orgId, open.id, `recovered\n${untrustedBlock("TraceLever", text)}`);
      }
    } else {
      const issue =
        open ??
        (await createIssue(writes, actor, orgId, {
          title: DIGEST_TITLE,
          description:
            "Integrations TraceLever verifies as failing. One entry per client and integration. Close it when resolved.",
          assignees: [{ type: "agent", id: agent.id }],
          audience: { mode: "everyone" },
          source: { type: "webhook", provider: "tracelever" },
        }));
      const detail = [decision.key, error, `Event ${eventId}`].filter(Boolean).join("\n");
      await commentIssue(
        writes,
        actor,
        orgId,
        issue.id,
        `TraceLever failure:\n${untrustedBlock("TraceLever", detail)}`,
      );
      if (ops) {
        const detail = `${clientName || clientId} — ${integration}`;
        const message = await insertMessage(tx, {
          orgId,
          channelId: ops.id,
          author: { type: "agent", agentId: agent.id, runId: null, hop: 1, stretchId: null },
          body: `TraceLever failure added to ${DIGEST_TITLE}:\n${untrustedBlock("TraceLever", detail)}`,
        });
        await publishMessageCreated(writes.pubsub, messageView(message));
      }
    }

    await tx
      .insert(traceleverEvents)
      .values({ orgId, eventId, clientId, integration, state, observedAt, pendingEvents });
    return decision;
  });

  if (result.action === "drop" && result.reason !== "duplicate") return result;
  await deps.db.transaction(async (tx) => {
    const [row] = await tx.select().from(traceleverEvents).where(receipt).for("update");
    if (!row?.pendingEvents.length) return;
    // A failed publish leaves these same event IDs available for the next delivery.
    for (const [topic, event] of row.pendingEvents) await deps.pubsub.publish(topic, event);
    await tx.update(traceleverEvents).set({ pendingEvents: [] }).where(eq(traceleverEvents.id, row.id));
  });
  return result;
}
