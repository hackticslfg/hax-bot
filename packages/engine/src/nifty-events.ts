import { createHmac, timingSafeEqual } from "node:crypto";
import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema, sql } from "@agenteschat/db";
import { canTalkTo, speakerOf } from "./audience";
import { openSecret, SealedValueError } from "./crypto";
import { deliverNotice } from "./delivery";
import { openPersonAgentDm } from "./dms";
import { can, getMembership } from "./organizations";
import { untrustedBlock } from "./untrusted";

const { agentNiftyBindings, agents, niftyHandledMentions, niftyItems, organizationMembers, users } = schema;
const API = "https://openapi.niftypm.com/api/v3";
const NIFTY_SIGNATURE_WINDOW_S = 300;

export function verifyNiftySignature(
  secret: string,
  rawBody: Uint8Array,
  header: string | null,
  nowS: number = Math.floor(Date.now() / 1000),
): boolean {
  const match = /^t=(\d+),[ \t]*v1=([0-9a-f]{64})$/i.exec(header ?? "");
  const [, timestamp, signature] = match ?? [];
  if (!secret || match?.[0] !== header || !timestamp || !signature) return false;
  const t = Number(timestamp);
  if (!Number.isSafeInteger(t) || Math.abs(nowS - t) > NIFTY_SIGNATURE_WINDOW_S) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

type Payload = Record<string, unknown>;
const object = (v: unknown): Payload => (v && typeof v === "object" && !Array.isArray(v) ? (v as Payload) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

function taggedMembers(message: Payload): Set<string> {
  const raw = Array.isArray(message.tagged) ? message.tagged : [];
  const ids = new Set(raw.map((entry) => str(entry) || str(object(entry).id)).filter(Boolean));
  if (Array.isArray(message.mentions)) {
    for (const entry of message.mentions) {
      const { type, id } = object(entry);
      if (type === "member" && typeof id === "string" && id) ids.add(id);
    }
  }
  for (const match of str(message.text).matchAll(/<@([0-9A-Za-z_!]+)>/g)) {
    if (match[1]) ids.add(match[1]);
  }
  return ids;
}

function eventOf(headers: Headers, envelope: Payload) {
  const type = headers.get("x-webhook-event");
  const teamId = str(envelope.teamId);
  const actor = object(envelope.triggeredBy);
  const memberId = str(actor.teamMemberId);
  if (!teamId || !memberId || actor.source !== "human" || type !== envelope.type) return null;
  const payload = object(envelope.payload);
  const projectId = str(envelope.projectId);
  if (type === "task.assignees.added") {
    const eventId = str(envelope.eventId);
    const targetId = str(payload.parentId);
    const tagged = str(payload.relatedId);
    if (!eventId || !targetId || !tagged || payload.relation !== "assignees") return null;
    return {
      teamId,
      memberId,
      projectId,
      messageId: `task.assignees.added:${eventId}`,
      targetId,
      kind: "task",
      projectResource: "tasks",
      tagsComplete: true,
      tagged: new Set([tagged]),
      text: "Task assigned in Nifty",
    };
  }
  if (type !== "message.created" && type !== "message.updated") return null;
  const message = object(payload.message);
  const messageId = str(message.id);
  const task = str(message.taskId);
  const doc = str(message.documentId);
  const chat = str(message.chatId);
  const file = str(message.fileId);
  const parent = str(message.parentMessageId);
  if (!messageId || (task && parent)) return null;
  const text = str(message.text);
  return {
    teamId,
    memberId,
    projectId,
    messageId,
    text,
    tagged: taggedMembers(message),
    tagsComplete: Array.isArray(message.tagged),
    kind: task ? "task" : doc ? "doc" : file ? "file" : "chat",
    targetId: task || doc || file || chat || parent || messageId,
    projectResource: task ? "tasks" : doc ? "documents" : chat ? "chats" : file ? "files" : undefined,
  };
}

/** The associated data for the selected seat's encrypted token. */
export const niftyBindingAad = (orgId: string, bindingId: string) => `nifty-seat|${orgId}|${bindingId}`;

type NiftyDeps = { db: Database; keyWrappers: KeyWrapper[]; fetch?: typeof fetch };

export async function handleNiftyEvent(deps: NiftyDeps, orgId: string, headers: Headers, envelope: Payload) {
  const event = eventOf(headers, envelope);
  if (!event) return 0;
  const { teamId, messageId, memberId, targetId, kind } = event;
  const rows = await deps.db
    .select({ binding: agentNiftyBindings, agent: agents })
    .from(agentNiftyBindings)
    .innerJoin(agents, and(eq(agents.id, agentNiftyBindings.agentId), eq(agents.orgId, orgId)))
    .where(and(eq(agentNiftyBindings.orgId, orgId), eq(agentNiftyBindings.niftyTeamId, teamId)));
  if (rows.some(({ binding }) => binding.niftyMemberId === memberId)) return 0;

  const handles = new Set(event.text.match(/(?<![\p{L}\p{N}_-])@[\p{L}\p{N}_-]+/gu) ?? []);
  const deliver = async ({ binding, agent }: (typeof rows)[number]) => {
    if (agent.archivedAt || binding.allowedProjectIds.length === 0) return false;
    const mentioned =
      event.tagged.has(binding.niftyMemberId) ||
      (binding.isDefaultFallback && agent.handle && handles.has(`@${agent.handle}`));
    if (!mentioned && event.tagsComplete) return false;
    if (event.projectId && !binding.allowedProjectIds.includes(event.projectId)) return false;

    const claim = { orgId, niftyTeamId: teamId, niftyMessageId: messageId, niftyMemberId: binding.niftyMemberId };
    const table = niftyHandledMentions;
    const [handled] = await deps.db
      .select({ id: table.niftyMessageId })
      .from(table)
      .where(
        and(
          eq(table.orgId, claim.orgId),
          eq(table.niftyTeamId, claim.niftyTeamId),
          eq(table.niftyMessageId, claim.niftyMessageId),
          eq(table.niftyMemberId, claim.niftyMemberId),
        ),
      );
    if (handled) return false;
    if (!binding.wrappedDataKey || !binding.kekId) {
      throw new Error(`Nifty seat ${binding.id} has no sealed token`);
    }
    if (!deps.keyWrappers.some((wrapper) => wrapper.id === binding.kekId)) {
      throw new Error(`Nifty seat ${binding.id} has no loaded key wrapper`);
    }
    const token = await openSecret(
      deps.keyWrappers,
      {
        ciphertext: binding.tokenCiphertext,
        wrappedDataKey: binding.wrappedDataKey,
        kekId: binding.kekId,
      },
      niftyBindingAad(orgId, binding.id),
    ).catch((error: unknown) => {
      if (error instanceof SealedValueError) return null;
      throw error;
    });
    if (!token) return false;
    const signal = AbortSignal.timeout(4_000);
    const read = async (resource: string, id: string, query = ""): Promise<Payload> => {
      if (!/^[A-Za-z0-9_!-]+$/.test(id)) return {};
      const response = await (deps.fetch ?? fetch)(`${API}/${resource}/${encodeURIComponent(id)}${query}`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)) return {};
        throw new Error(`Nifty API read failed (${response.status})`);
      }
      return object(await response.json());
    };
    // The individual member response omits the team. Only /members/me identifies the token's workspace.
    const seat = await read("members", "me");
    if (seat.id !== binding.niftyMemberId || object(seat.team).id !== teamId || seat.pending || seat.removed)
      return false;

    let projectId = event.projectId;
    if (!projectId) {
      if (!event.projectResource) return false;
      const target = await read(event.projectResource, targetId);
      projectId = str(target.projectId) || str(object(target.project).id);
    }
    if (!binding.allowedProjectIds.includes(projectId)) return false;
    let text = event.text;
    if (!mentioned) {
      const message = await read("messages", messageId, "?expand=tagged");
      if (message.id !== messageId || message.teamId !== teamId || !taggedMembers(message).has(binding.niftyMemberId)) {
        return false;
      }
      text = str(message.text) || text;
    }

    const member = await read("members", memberId);
    const email = str(member.email).trim().toLowerCase();
    if (!email || member.id !== memberId || member.pending || member.removed) return false;
    return deps.db.transaction(async (tx) => {
      const people = await tx
        .select({ id: users.id, verified: users.emailVerified })
        .from(users)
        .innerJoin(
          organizationMembers,
          and(eq(organizationMembers.userId, users.id), eq(organizationMembers.orgId, orgId)),
        )
        .where(eq(sql`lower(${users.email})`, email))
        .limit(2);
      const [person] = people;
      if (!person?.verified || people.length !== 1) return false;
      const membership = await getMembership(tx, person.id, orgId);
      const [current] = await tx
        .select()
        .from(agents)
        .where(and(eq(agents.id, agent.id), eq(agents.orgId, orgId), isNull(agents.archivedAt)));
      if (!current || !can(membership, "post") || !canTalkTo(current, person.id, speakerOf(membership))) return false;

      const [allowed] = await tx
        .select({ projects: agentNiftyBindings.allowedProjectIds })
        .from(agentNiftyBindings)
        .where(
          and(
            eq(agentNiftyBindings.id, binding.id),
            eq(agentNiftyBindings.orgId, orgId),
            eq(agentNiftyBindings.agentId, agent.id),
            eq(agentNiftyBindings.niftyTeamId, teamId),
            eq(agentNiftyBindings.niftyMemberId, binding.niftyMemberId),
          ),
        )
        .for("share");
      if (!allowed?.projects.includes(projectId)) return false;

      // The receipt rolls back with a failed DM or notice write. Concurrent retries cannot both deliver it.
      const [inserted] = await tx.insert(table).values(claim).onConflictDoNothing().returning();
      if (!inserted) return false;
      const dm = await openPersonAgentDm(tx, orgId, person.id, agent.id);
      const delivered = await deliverNotice(tx, {
        orgId,
        agentId: agent.id,
        channelId: dm.id,
        threadId: null,
        hop: 0,
        stretchId: null,
        notice: {
          kind: "channel_work",
          from: "Nifty",
          text: untrustedBlock(
            "Nifty",
            `Project ${projectId}\n${kind} ${targetId}\n${messageId.startsWith("task.assignees.added:") ? "Assignment" : "Message"} ${messageId}\n${text}`,
          ),
        },
        wake: true,
        trigger: "dm",
        readOutside: true,
      });
      const runId = delivered.runs[0]?.id;
      if (runId) {
        await tx
          .update(table)
          .set({ runId })
          .where(
            and(
              eq(table.orgId, orgId),
              eq(table.niftyTeamId, teamId),
              eq(table.niftyMessageId, messageId),
              eq(table.niftyMemberId, binding.niftyMemberId),
            ),
          );
      }
      await tx
        .insert(niftyItems)
        .values({ orgId, agentId: agent.id, teamId, kind, targetId, projectId })
        .onConflictDoUpdate({
          target: [niftyItems.orgId, niftyItems.agentId, niftyItems.teamId, niftyItems.kind, niftyItems.targetId],
          set: { lastEventAt: new Date(), projectId },
        });
      return true;
    });
  };

  let fired = 0;
  const failures: unknown[] = [];
  for (const row of rows) {
    try {
      if (await deliver(row)) fired++;
    } catch (error) {
      failures.push(error);
    }
  }
  // Finish other seats before asking Nifty to retry. Committed seats already have their receipts.
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, `Nifty delivery failed for ${failures.length} seats`);
  return fired;
}
