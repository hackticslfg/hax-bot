import { and, type Database, desc, eq, isNull, notInArray, schema } from "@agenteschat/db";
import { commentIssue, createIssue } from "./issues";
import { DIGEST_TITLE, runTraceLeverEvent, type TraceLeverDecision, type TraceLeverPort } from "./tracelever-events";

const { agents, channels, issues, messages, traceleverEvents } = schema;

/** Where a failure is announced at once; a workspace without it still gets the task entry. */
const OPS_CHANNEL = "tracelever-ops";

/** Which client ids may fire: the ones configured here, never the payload's own word (POA-42 §5). */
const configuredClients = () =>
  (process.env.TRACELEVER_CLIENT_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export interface TraceLeverDeps {
  db: Database;
}

/**
 * A verified TraceLever event: recorded once, then the rolling digest task and #tracelever-ops (POA-42 §2-§4).
 * Never makes a second task, never closes or reopens it, never comments twice for one event. The order of the
 * writes lives in runTraceLeverEvent; this file is only the workspace behind it.
 */
export async function handleTraceLeverEvent(
  deps: TraceLeverDeps,
  orgId: string,
  payload: Record<string, unknown>,
): Promise<TraceLeverDecision> {
  return runTraceLeverEvent(workspace(deps, orgId), payload, configuredClients());
}

/** hax's seat and the ops channel, read once per event. */
function workspace(deps: TraceLeverDeps, orgId: string): TraceLeverPort {
  const seat = async () => {
    const [agent] = await deps.db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.handle, "hax"), isNull(agents.archivedAt)));
    if (!agent) return null;
    const [channel] = await deps.db
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.orgId, orgId), eq(channels.name, OPS_CHANNEL)));
    return { agentId: agent.id, channelId: channel?.id ?? null };
  };
  let who: Promise<Awaited<ReturnType<typeof seat>>> | null = null;
  const me = () => (who ??= seat());

  const openDigest = async () => {
    const [open] = await deps.db
      .select({ id: issues.id })
      .from(issues)
      .where(
        and(eq(issues.orgId, orgId), eq(issues.title, DIGEST_TITLE), notInArray(issues.status, ["done", "canceled"])),
      )
      .orderBy(desc(issues.createdAt))
      .limit(1);
    return open?.id ?? null;
  };

  return {
    async record(event) {
      const [row] = await deps.db
        .insert(traceleverEvents)
        .values({
          orgId,
          eventId: event.eventId,
          clientId: event.clientId,
          integration: event.integration,
          state: event.state,
        })
        .onConflictDoNothing({ target: [traceleverEvents.orgId, traceleverEvents.eventId] })
        .returning({ id: traceleverEvents.id });
      return Boolean(row);
    },
    async openDigest() {
      return (await me()) ? openDigest() : null;
    },
    async createDigest() {
      const hax = await me();
      if (!hax) return null;
      const actor = { type: "agent" as const, agentId: hax.agentId, channelId: hax.channelId ?? "" };
      try {
        const made = await createIssue(deps, actor, orgId, {
          title: DIGEST_TITLE,
          description:
            "Integrations TraceLever verifies as failing. One entry per client and integration; a person closes it.",
          assignees: [{ type: "agent", id: hax.agentId }],
        });
        return made.id;
      } catch (err) {
        // The unique digest index turned a concurrent failure away: the task it raced with is the one to use.
        const raced = await openDigest();
        if (raced) return raced;
        throw err;
      }
    },
    async comment(issueId, body) {
      const hax = await me();
      if (!hax) return;
      await commentIssue(
        deps,
        { type: "agent" as const, agentId: hax.agentId, channelId: hax.channelId ?? "" },
        orgId,
        issueId,
        body,
      );
    },
    async announce(body) {
      const hax = await me();
      if (!hax?.channelId) return;
      await deps.db
        .insert(messages)
        .values({ orgId, channelId: hax.channelId, authorType: "agent", authorAgentId: hax.agentId, body });
    },
  };
}
