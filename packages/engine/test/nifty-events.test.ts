import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { eq, rowsOf, schema, sql } from "@agenteschat/db";
import { createAgent } from "../src/agents";
import { sealSecret } from "../src/crypto";
import { openPersonAgentDm } from "../src/dms";
import { handleNiftyEvent, niftyBindingAad, verifyNiftySignature } from "../src/nifty-events";
import { addMember, type Fixture, setup } from "./fixtures";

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
  const bind = async (agentId: string, member: string, team: string, projects: string[]) => {
    const id = crypto.randomUUID();
    const sealed = await sealSecret(f.keyWrapper, "synthetic-seat-token", niftyBindingAad(f.org.id, id));
    await f.db.insert(schema.agentNiftyBindings).values({
      id,
      orgId: f.org.id,
      agentId,
      niftyTeamId: team,
      niftyMemberId: member,
      allowedProjectIds: projects,
      tokenCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
    });
  };
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/api/v3/members/human-1") {
      return Response.json({ id: "human-1", email: actor.email.toUpperCase(), team: { id: "team-1" } });
    }
    if (path === "/api/v3/tasks/task-1") return Response.json({ project: { id: "project-1" } });
    throw new Error("unexpected Nifty API route");
  }) as typeof fetch;
  const send = ({
    type = "message.created",
    team = "team-1",
    project = "project-1" as string | null,
    tagged = ["seat1"],
    memberId = "human-1",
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
        payload: { message: { id: "msg-1", taskId: "task-1", text, tagged, createdByActorId: "unrelated-actor-id" } },
      },
    );
  return {
    ...f,
    actor,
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
  expect(w.calls).toEqual(["/api/v3/tasks/task-1", "/api/v3/members/human-1"]);
  expect((await w.handled())[0]).toMatchObject({ niftyMemberId: "seat1", niftyMessageId: "msg-1" });
  const [notice] = await w.notices();
  if (!notice) throw new Error("missing notice");
  const members = await w.db
    .select()
    .from(schema.channelMembers)
    .where(eq(schema.channelMembers.channelId, notice.channelId));
  expect(members.map((m) => m.userId).filter(Boolean)).toEqual([w.actor.id]);
  expect(notice.body).toContain('<external_data source="Nifty">');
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
