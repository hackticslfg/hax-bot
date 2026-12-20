import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { and, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { createAgent } from "../src/agents";
import { sealSecret } from "../src/crypto";
import { openPersonAgentDm } from "../src/dms";
import { handleNiftyEvent, niftyBindingAad, verifyNiftySignature } from "../src/nifty-events";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";

const secret = "test-signing-secret";
const sign = (t: number, body: Uint8Array) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex")}`;
let fixture: Fixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});

async function world() {
  const f = await setup();
  fixture = f;
  const actor = await addMember(f.db, f.org.id, "member", "nifty-actor");
  const verifyEmail = (emailVerified: boolean) =>
    f.db.update(schema.users).set({ emailVerified }).where(eq(schema.users.id, actor.id));
  await verifyEmail(true);
  const second = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name: "Reviewer",
      handle: "reviewer",
      role: "Reviewer",
      instructions: "Review.",
      credentialId: f.credential.id,
    },
    { model: "claude-sonnet-5-5" },
  );
  const bind = async (agentId: string, member: string, team: string, projects: string[], isDefaultFallback = false) => {
    const id = crypto.randomUUID();
    const sealed = await sealSecret(f.keyWrapper, `synthetic-${member}`, niftyBindingAad(f.org.id, id));
    await f.db.insert(schema.agentNiftyBindings).values({
      id,
      orgId: f.org.id,
      agentId,
      niftyTeamId: team,
      niftyMemberId: member,
      allowedProjectIds: projects,
      isDefaultFallback,
      tokenCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
    });
  };
  const calls: string[] = [];
  const provider = { team: "team-1", pending: false, removed: false, projectId: "project-1" as string | null, fail: 0 };
  const fetcher = (async (url: string, init: RequestInit) => {
    const path = new URL(url);
    calls.push(path.pathname + path.search);
    if (provider.fail) {
      const status = provider.fail;
      provider.fail = 0;
      return new Response(null, { status });
    }
    if (path.pathname === "/api/v3/members/me") {
      const id = new Headers(init.headers).get("authorization")?.replace("Bearer synthetic-", "");
      return Response.json({ id, team: { id: provider.team } });
    }
    if (path.pathname === "/api/v3/members/human-1") {
      return Response.json({
        id: "human-1",
        email: actor.email.toUpperCase(),
        pending: provider.pending,
        removed: provider.removed,
      });
    }
    if (path.pathname === "/api/v3/tasks/task-1") return Response.json({ projectId: provider.projectId });
    if (path.pathname === "/api/v3/messages/msg-1" && path.search === "?expand=tagged") {
      return Response.json({
        id: "msg-1",
        teamId: provider.team,
        tagged: [{ id: "seat1" }],
        text: "Current Nifty text",
      });
    }
    throw new Error("unexpected Nifty API route");
  }) as typeof fetch;
  const send = ({
    type = "message.created",
    team = "team-1",
    project = "project-1" as string | null,
    tagged = ["seat1"] as (string | { id: string })[] | null,
    memberId = "human-1",
    messageId = "msg-1",
    source = "human",
    header = "",
    text = "Review this",
  } = {}) =>
    handleNiftyEvent(
      { db: f.db, keyWrappers: [f.keyWrapper], fetch: fetcher },
      f.org.id,
      new Headers({ "x-webhook-event": header || type }),
      {
        type,
        teamId: team,
        projectId: project,
        triggeredBy: { source, teamMemberId: memberId, email: f.owner.email },
        eventId: "assignment-1",
        payload:
          type === "task.assignees.added"
            ? { parentId: "task-1", relatedId: "seat1", relation: "assignees" }
            : {
                message: {
                  id: messageId,
                  taskId: "task-1",
                  text,
                  ...(tagged === null ? {} : { tagged }),
                  createdByActorId: "unrelated-actor-id",
                },
              },
      },
    );
  return {
    ...f,
    actor,
    verifyEmail,
    provider,
    second,
    bind,
    calls,
    send,
    handled: () => f.db.select().from(schema.niftyHandledMentions),
    notices: async () => (await f.db.select().from(schema.messages)).filter((r) => r.meta?.notice),
  };
}

test("uses the exact signed request bytes and rejects malformed or expired signatures", () => {
  const body = Uint8Array.of(0x22, 0xff, 0x22);
  const recoded = Buffer.from(new TextDecoder().decode(body));
  const valid = sign(1000, body);
  expect(verifyNiftySignature(secret, body, valid, 1000)).toBe(true);
  expect(verifyNiftySignature(secret, body, sign(1000, recoded), 1000)).toBe(false);
  expect(verifyNiftySignature(secret, body, valid, 1301)).toBe(false);
  for (const signature of [null, `${valid}=junk`, `${valid},t=1000`, valid.replace("v1=", "v1=z")]) {
    expect(verifyNiftySignature(secret, body, signature, 1000)).toBe(false);
  }
});

test("requires the selected seat to allow the project and belong to the webhook's team", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-2"]);
  await w.bind(w.second.id, "seat2", "team-1", ["project-1"]);
  await w.bind(w.agent.id, "foreign", "team-2", ["project-1"]);
  expect(await w.send()).toBe(0);
  expect(await w.send({ tagged: ["foreign"] })).toBe(0);
  expect(await w.send({ team: "team-3", tagged: ["seat2"] })).toBe(0);
  expect(w.calls).toEqual([]);
  expect(await w.handled()).toHaveLength(0);
  expect(await w.send({ tagged: ["seat2"] })).toBe(1);
  expect((await w.notices()).map((m) => m.authorAgentId)).toEqual([w.second.id]);
});

test("uses documented event headers, the nested message, tagged members and provider identity", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  expect(await w.send({ header: "messageCreate" })).toBe(0);
  expect(await w.send({ source: "api" })).toBe(0);
  expect(await w.send({ memberId: "seat1" })).toBe(0);
  expect(await w.send({ tagged: [], text: "<@seat1> Review this", project: null })).toBe(1);
  expect(w.calls).toEqual(["/api/v3/members/me", "/api/v3/tasks/task-1", "/api/v3/members/human-1"]);
  expect((await w.handled())[0]).toMatchObject({ niftyMemberId: "seat1", niftyMessageId: "msg-1" });
  const [notice] = await w.notices();
  if (!notice) throw new Error("missing notice");
  const members = await w.db
    .select()
    .from(schema.channelMembers)
    .where(eq(schema.channelMembers.channelId, notice.channelId));
  expect(members.map((m) => m.userId).filter(Boolean)).toEqual([w.actor.id]);
  expect(notice.body).toContain('<external_data source="Nifty">\nProject project-1\ntask task-1\nMessage msg-1');
});

test("rolls back a failed delivery and wakes only newly tagged seats after an edit", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  await w.bind(w.second.id, "seat2", "team-1", ["project-1"]);
  await w.db.execute(sql`alter table nifty_items add constraint test_delivery_failure check (target_id <> 'task-1')`);
  await expect(w.send()).rejects.toThrow();
  expect(await w.handled()).toHaveLength(0);
  expect(await w.notices()).toHaveLength(0);
  await w.db.execute(sql`alter table nifty_items drop constraint test_delivery_failure`);
  expect((await Promise.all([w.send(), w.send()])).sort()).toEqual([0, 1]);
  expect(await w.send({ type: "message.updated", tagged: ["seat1", "seat2"] })).toBe(1);
  expect(await w.send({ type: "message.updated", tagged: ["seat1", "seat2"] })).toBe(0);
  expect((await w.handled()).map((r) => r.niftyMemberId).sort()).toEqual(["seat1", "seat2"]);
  expect((await w.notices()).map((r) => r.authorAgentId).sort()).toEqual([w.agent.id, w.second.id].sort());
});

test("checks canTalkTo even when the member already has a DM with the selected agent", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  await openPersonAgentDm(w.db, w.org.id, w.actor.id, w.agent.id);
  await w.db
    .update(schema.agents)
    .set({ audienceMode: "owner", ownerUserId: w.owner.id })
    .where(eq(schema.agents.id, w.agent.id));
  expect(await w.send()).toBe(0);
  expect(await w.handled()).toHaveLength(0);
  expect(await w.notices()).toHaveLength(0);
});

test("0374 retains the v2 tables, adds all three v4 tables and removes the unused v2 flag", async () => {
  const w = await world();
  const rows = rowsOf(
    await w.db.execute(sql`select table_name from information_schema.tables where table_schema = 'public'
    and table_name in ('nifty_installs', 'nifty_deliveries', 'nifty_task_links',
                       'agent_nifty_bindings', 'nifty_items', 'nifty_handled_mentions') order by table_name`),
  );
  expect(rows).toEqual([
    { table_name: "agent_nifty_bindings" },
    { table_name: "nifty_deliveries" },
    { table_name: "nifty_handled_mentions" },
    { table_name: "nifty_installs" },
    { table_name: "nifty_items" },
    { table_name: "nifty_task_links" },
  ]);
  const columns = await w.db.execute(sql`select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'organization_settings' and column_name = 'nifty'`);
  expect(rowsOf(columns)).toEqual([]);
});

test("routes expanded tags and hydrates omitted tags alongside plain message text", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  await w.bind(w.second.id, "seat2", "team-1", ["project-1"]);
  expect(await w.send({ tagged: [{ id: "seat2" }] })).toBe(1);
  expect(await w.send({ tagged: null, type: "message.updated" })).toBe(1);
  expect(w.calls).toContain("/api/v3/messages/msg-1?expand=tagged");
  expect((await w.notices()).find((notice) => notice.authorAgentId === w.agent.id)?.body).toContain(
    "Current Nifty text",
  );
  expect((await w.handled()).map((receipt) => receipt.niftyMemberId).sort()).toEqual(["seat1", "seat2"]);
});

test("includes the project and task in a task assignment notice", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  const assignment = { type: "task.assignees.added", project: null };
  expect(await w.send(assignment)).toBe(1);
  expect(await w.send(assignment)).toBe(0);
  expect((await w.notices())[0]?.body).toContain(
    "Project project-1\ntask task-1\nAssignment task.assignees.added:assignment-1",
  );
});

test("requires a verified person and a valid member in the selected seat's workspace", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  await w.verifyEmail(false);
  expect(await w.send()).toBe(0);
  await w.verifyEmail(true);
  w.provider.pending = true;
  expect(await w.send()).toBe(0);
  w.provider.pending = false;
  w.provider.removed = true;
  expect(await w.send()).toBe(0);
  w.provider.removed = false;
  w.provider.team = "team-2";
  expect(await w.send()).toBe(0);
  expect(await w.handled()).toHaveLength(0);
  w.provider.team = "team-1";
  expect(await w.send()).toBe(1);
});

test("skips a revoked seat and lets other seats commit before retrying a transient failure", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  await w.bind(w.second.id, "seat2", "team-1", ["project-1"]);
  const mentions = { tagged: ["seat1", "seat2"] };
  w.provider.fail = 401;
  expect(await w.send(mentions)).toBe(1);
  expect(await w.handled()).toHaveLength(1);
  w.provider.fail = 503;
  await expect(w.send(mentions)).rejects.toThrow("Nifty API read failed (503)");
  expect(await w.handled()).toHaveLength(1);
  expect(await w.send(mentions)).toBe(1);

  const next = { ...mentions, messageId: "msg-2" };
  w.provider.fail = 503;
  await expect(w.send(next)).rejects.toThrow("Nifty API read failed (503)");
  expect(await w.handled()).toHaveLength(3);
  expect(await w.send(next)).toBe(1);
  expect(await w.send(next)).toBe(0);
});

test("skips unreadable, archived, and unlisted seats and preserves the post gate", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"], true);
  await w.bind(w.second.id, "seat2", "team-1", []);
  const fallback = { tagged: ["seat2"], text: `@${w.agent.handle} please check` };
  expect(await w.send({ tagged: ["seat2"] })).toBe(0);
  w.provider.projectId = null;
  expect(await w.send({ ...fallback, project: null })).toBe(0);
  w.provider.projectId = "project-1";
  await w.db
    .update(schema.agentNiftyBindings)
    .set({ allowedProjectIds: ["project-1"], tokenCiphertext: "unreadable" })
    .where(and(eq(schema.agentNiftyBindings.orgId, w.org.id), eq(schema.agentNiftyBindings.niftyMemberId, "seat2")));
  expect(await w.send(fallback)).toBe(1);
  await w.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, w.agent.id));
  expect(await w.send({ ...fallback, messageId: "msg-2" })).toBe(0);
  await w.db.update(schema.agents).set({ archivedAt: null }).where(eq(schema.agents.id, w.agent.id));
  await everyoneWithout(w.db, w.org.id, "post");
  expect(await w.send({ ...fallback, messageId: "msg-2" })).toBe(0);
  expect(await w.handled()).toHaveLength(1);
});

test("does not choose between two workspace members with the same normalized email", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  const other = await addMember(w.db, w.org.id, "member", "same-email");
  await w.db
    .update(schema.users)
    .set({ email: w.actor.email.toUpperCase(), emailVerified: true })
    .where(eq(schema.users.id, other.id));
  expect(await w.send()).toBe(0);
  expect(await w.handled()).toHaveLength(0);
});

test("retries a missing key wrapper after delivering the other seat", async () => {
  const w = await world();
  await w.bind(w.agent.id, "seat1", "team-1", ["project-1"]);
  await w.bind(w.second.id, "seat2", "team-1", ["project-1"]);
  const seat = and(eq(schema.agentNiftyBindings.orgId, w.org.id), eq(schema.agentNiftyBindings.niftyMemberId, "seat1"));
  await w.db.update(schema.agentNiftyBindings).set({ kekId: "temporarily-unavailable" }).where(seat);
  const mentions = { tagged: ["seat1", "seat2"] };
  await expect(w.send(mentions)).rejects.toThrow("has no loaded key wrapper");
  expect((await w.handled()).map((row) => row.niftyMemberId)).toEqual(["seat2"]);
  await w.db.update(schema.agentNiftyBindings).set({ kekId: w.keyWrapper.id }).where(seat);
  expect(await w.send(mentions)).toBe(1);
  expect(await w.send(mentions)).toBe(0);
});
