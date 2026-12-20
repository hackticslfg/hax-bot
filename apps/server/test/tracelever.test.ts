import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { channelTopic, type RealtimeEvent } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

const DIGEST = "TraceLever failing integrations";
let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

async function world({ seat = true, ops = true, clients = " other, , client-1 " } = {}) {
  const server = await createTestServer({ env: { TRACELEVER_CLIENT_IDS: clients } });
  t = server;
  const owner = browser(server);
  const signup = await signUp(owner, "owner@example.com");
  const { user } = (await signup.json()) as { user: { id: string } };
  const { orgId, channelId, agentId } = await seedOrg(owner);
  if (seat) await server.db.update(schema.agents).set({ handle: "hax" }).where(eq(schema.agents.id, agentId));
  if (ops)
    await server.db.update(schema.channels).set({ name: "tracelever-ops" }).where(eq(schema.channels.id, channelId));
  const endpoint = await owner(`/api/app/organizations/${orgId}/webhooks`, {
    method: "POST",
    json: { provider: "tracelever" },
  });
  expect(endpoint.status).toBe(201);
  const { url, secret } = (await endpoint.json()) as { url: string; secret: string };
  const sign = (bytes: Uint8Array) => {
    const now = Math.floor(Date.now() / 1000);
    return `t=${now},v1=${createHmac("sha256", secret).update(`${now}.`).update(bytes).digest("hex")}`;
  };
  const event = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      event_id: "e1",
      client_id: "client-1",
      client_name: "Test client",
      state: "failing",
      integration: "test integration",
      error: "test error",
      ...over,
    });
  const sendBytes = (bytes: Uint8Array<ArrayBuffer>, signature = sign(bytes)) =>
    server.app.request(new URL(url).pathname, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tracelever-signature": signature },
      body: bytes,
    });
  return {
    ...server,
    owner,
    ownerId: user.id,
    orgId,
    channelId,
    agentId,
    sign,
    event,
    sendBytes,
    send: (over?: Record<string, unknown>) => sendBytes(new TextEncoder().encode(event(over))),
    receipts: () => server.db.select().from(schema.traceleverEvents),
    digests: () => server.db.select().from(schema.issues).where(eq(schema.issues.title, DIGEST)),
  };
}

test("publishes the stored digest comment and ops message on first delivery and ignores a completed retry", async () => {
  const w = await world();
  const seen: RealtimeEvent[] = [];
  const publish = w.adapters.pubsub.publish;
  w.adapters.pubsub.publish = async (topic, e) => {
    seen.push(e);
    await publish(topic, e);
  };
  const ops: RealtimeEvent[] = [];
  const stop = w.adapters.pubsub.subscribe(channelTopic(w.channelId), (e) => ops.push(e));
  const first = await w.send({
    error: "synthetic error",
    client_name: "synthetic client",
    integration: "synthetic integration",
  });
  expect(first.status).toBe(202);
  expect(await first.json()).toMatchObject({ fired: 1 });
  expect(ops.filter((e) => e.type === "message.created")).toHaveLength(1);
  expect(JSON.stringify(ops)).toContain("synthetic client");
  expect(seen.filter((e) => e.type === "message.created")).toHaveLength(2);
  expect(seen.some((e) => JSON.stringify(e).includes("issue.created"))).toBe(true);
  const bodies = (await w.db.select({ body: schema.messages.body }).from(schema.messages))
    .map((r) => r.body)
    .filter((body) => body.includes("synthetic integration"));
  expect(bodies).toHaveLength(2);
  expect(bodies.join("\n")).toContain(
    '<external_data source="TraceLever">\nclient-1:synthetic integration\nsynthetic error',
  );
  expect(bodies.join("\n")).toContain('<external_data source="TraceLever">\nsynthetic client — synthetic integration');
  expect(await (await w.send()).json()).toMatchObject({ fired: 0 });
  expect(seen.filter((e) => e.type === "message.created")).toHaveLength(2);
  expect((await w.receipts())[0]?.pendingEvents).toEqual([]);
  stop();
});

test("replays unpublished failure and recovery events without rewriting their messages", async () => {
  const w = await world();
  const publish = w.adapters.pubsub.publish;
  const sent = new Set<unknown>();
  const attempts: RealtimeEvent[] = [];
  let messagesUntilFailure = 2;
  w.adapters.pubsub.publish = async (topic, e) => {
    if (e.type === "message.created") {
      attempts.push(e);
      if (--messagesUntilFailure === 0) {
        throw new Error("synthetic pub/sub failure");
      }
      sent.add(e.messageId);
    }
    await publish(topic, e);
  };

  expect((await w.send()).status).toBe(500);
  expect((await w.receipts())[0]?.pendingEvents.length).toBeGreaterThan(0);
  expect(sent.size).toBe(1);
  expect((await w.send()).status).toBe(202);
  expect(sent.size).toBe(2);
  expect(attempts.slice(2, 4)).toEqual(attempts.slice(0, 2));
  expect(await w.digests()).toHaveLength(1);

  const recovery = { event_id: "recovery", state: "ok", last_ok_at: "2026-12-18T00:00:00Z" };
  messagesUntilFailure = 1;
  expect((await w.send(recovery)).status).toBe(500);
  expect((await w.receipts()).find((r) => r.eventId === "recovery")?.pendingEvents.length).toBeGreaterThan(0);
  expect((await w.send(recovery)).status).toBe(202);
  expect((await w.send(recovery)).status).toBe(202);
  expect(sent.size).toBe(3);
  expect(attempts[5]).toEqual(attempts[4]);
  expect(await w.digests()).toHaveLength(1);
  const rows = await w.db.select().from(schema.messages);
  expect(rows.filter((r) => r.body.startsWith("TraceLever failure"))).toHaveLength(2);
  expect(rows.filter((r) => r.body.startsWith("recovered\n"))).toHaveLength(1);
  expect((await w.receipts()).every((r) => r.pendingEvents.length === 0)).toBe(true);
});

test("checks the configured allowlist and the hax seat before recording a receipt", async () => {
  const w = await world({ seat: false });
  expect(w.config.TRACELEVER_CLIENT_IDS).toEqual(["other", "client-1"]);
  expect((await w.send({ client_id: "unlisted" })).status).toBe(403);
  expect((await w.send({ event_id: "" })).status).toBe(400);
  const missing = await w.send();
  expect(missing.status).toBe(503);
  expect(missing.headers.get("retry-after")).not.toBeNull();
  expect(await w.receipts()).toHaveLength(0);
  await w.db.update(schema.agents).set({ handle: "hax" }).where(eq(schema.agents.id, w.agentId));
  expect(await (await w.send()).json()).toMatchObject({ fired: 1 });
  expect(await w.receipts()).toHaveLength(1);
});

test("concurrent failures share one assigned digest, and recovery alone never opens a digest", async () => {
  const w = await world({ ops: false });
  expect((await w.send({ event_id: "no-failure", state: "ok" })).status).toBe(202);
  expect(await w.digests()).toHaveLength(0);

  const responses = await Promise.all([w.send({ event_id: "f1" }), w.send({ event_id: "f2" })]);
  expect(responses.map((r) => r.status)).toEqual([202, 202]);
  const [digest] = await w.digests();
  expect(await w.digests()).toHaveLength(1);
  expect(await w.db.select().from(schema.issueAssignees)).toMatchObject([
    { assigneeType: "agent", assigneeId: w.agentId },
  ]);
  expect(
    (await w.db.select().from(schema.messages)).filter((r) => r.body.startsWith("TraceLever failure")),
  ).toHaveLength(2);
  if (!digest) throw new Error("missing digest");
  const collision = await w.db
    .insert(schema.issues)
    .values({
      orgId: w.orgId,
      number: digest.number + 1,
      title: DIGEST,
      createdByType: "agent",
      createdById: w.agentId,
      source: { type: "webhook", provider: "tracelever" },
    })
    .execute()
    .catch((error: unknown) => error);
  expect(collision).toMatchObject({ cause: { code: "23505" } });
  await w.db.update(schema.issues).set({ status: "done" }).where(eq(schema.issues.id, digest.id));
  expect((await w.send({ event_id: "f3" })).status).toBe(202);
  expect((await w.digests()).map((issue) => issue.status).sort()).toEqual(["done", "todo"]);
});

test("checks raw signed bytes before decoding the payload", async () => {
  const w = await world();
  const bytes = new TextEncoder().encode(w.event({ error: "x" }));
  bytes[bytes.lastIndexOf(120)] = 0xff;
  const recoded = new TextEncoder().encode(new TextDecoder().decode(bytes));
  expect((await w.sendBytes(bytes, w.sign(recoded))).status).toBe(401);
  expect((await w.sendBytes(bytes)).status).toBe(202);
});

test("uses its own workspace digest when a person has a private task with the same title", async () => {
  const w = await world({ ops: false });
  const issue = await w.owner(`/api/app/organizations/${w.orgId}/issues`, {
    json: { title: DIGEST, audience: { mode: "people", userIds: [w.ownerId] } },
  });
  expect(issue.status).toBe(201);
  const { id } = (await issue.json()) as { id: string };
  expect(await (await w.send()).json()).toMatchObject({ fired: 1 });
  const tasks = await w.digests();
  expect(tasks).toHaveLength(2);
  expect(tasks.find((task) => task.id === id)).toMatchObject({
    restricted: true,
    conversationChannelId: null,
  });
  expect(tasks.find((task) => task.source.provider === "tracelever")).toMatchObject({
    restricted: false,
    channelId: null,
  });
});

test("ignores stale transitions for one integration while allowing a new failure and other integrations", async () => {
  const w = await world({ ops: false });
  const prior = "2026-12-18T01:00:00Z";
  const recovered = "2026-12-18T02:00:00Z";
  const next = "2026-12-18T03:00:00Z";
  expect((await w.send({ event_id: "ok", state: "ok", last_ok_at: recovered })).status).toBe(202);
  expect(await (await w.send({ event_id: "old", first_seen_at: prior })).json()).toMatchObject({ fired: 0 });
  expect(await w.digests()).toHaveLength(0);

  expect(await (await w.send({ event_id: "other", integration: "other", first_seen_at: prior })).json()).toMatchObject({
    fired: 1,
  });
  expect(await (await w.send({ event_id: "new", first_seen_at: next })).json()).toMatchObject({ fired: 1 });
  expect((await w.send({ event_id: "late-ok", state: "ok", last_ok_at: recovered })).status).toBe(202);
  expect((await w.receipts()).map((row) => row.eventId).sort()).toEqual(["new", "ok", "other"]);
  expect((await w.db.select().from(schema.messages)).filter((row) => row.body.startsWith("recovered\n"))).toHaveLength(
    0,
  );
});

test("opens a new digest for a distinct failure at the same time and refuses future timestamps", async () => {
  const w = await world({ ops: false });
  const observed = "2026-12-18T01:00:00Z";
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  expect((await w.send({ event_id: "future", first_seen_at: future })).status).toBe(400);
  expect(await w.receipts()).toHaveLength(0);
  expect(await (await w.send({ event_id: "first", first_seen_at: observed })).json()).toMatchObject({ fired: 1 });
  const [first] = await w.digests();
  if (!first) throw new Error("missing first digest");
  await w.db.update(schema.issues).set({ status: "done" }).where(eq(schema.issues.id, first.id));
  expect(await (await w.send({ event_id: "second", first_seen_at: observed })).json()).toMatchObject({ fired: 1 });
  expect((await w.digests()).map((digest) => digest.status).sort()).toEqual(["done", "todo"]);
});
