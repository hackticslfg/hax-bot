import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { signNiftyWebhook } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/**
 * The Nifty bot (ADR 0269), end to end against a fake Nifty: a person turns it on and connects the bot member's
 * token, a signed comment that tags the bot reaches the channel, an agent answers, and the answer goes back to the
 * task as the bot. Every token and secret here is made up.
 */

const BOT = { id: "mem_bot_1", name: "Haxbot" };
const PERSON = "mem_person_1";
const FAKE_TOKEN = "nft_user_fake_token_for_tests";
const FAKE_SECRET = "whsec_fake_secret_for_tests";

interface Call {
  method: string;
  path: string;
  auth: string | null;
  body: Record<string, unknown> | null;
}

/** A Nifty that knows one token, one task, and answers comments with `commentStatus`. */
function fakeNifty() {
  const calls: Call[] = [];
  const state = { commentStatus: 201 };
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== "openapi.niftypm.com") throw new Error(`unexpected fetch: ${url}`);
    const path = url.pathname.replace("/api/v3", "");
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method: init?.method ?? "GET", path, auth: headers.get("authorization"), body });
    if (headers.get("authorization") !== `Bearer ${FAKE_TOKEN}`) return Response.json({}, { status: 401 });
    const route = `${init?.method ?? "GET"} ${path}`;
    if (route === "GET /members/me") return Response.json(BOT);
    if (route === "GET /tasks/task_1") {
      return Response.json({ id: "task_1", name: "Launch page", description: "Ship the launch page by Friday." });
    }
    if (route === "POST /webhooks") return Response.json({ id: "wh_1", secret: FAKE_SECRET }, { status: 201 });
    if (route === "DELETE /webhooks/wh_1") return new Response(null, { status: 204 });
    if (route === "POST /messages") {
      return state.commentStatus < 300
        ? Response.json({ id: `msg_${calls.length}` }, { status: state.commentStatus })
        : Response.json({}, { status: state.commentStatus });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  return { http, calls, state, comments: () => calls.filter((c) => c.method === "POST" && c.path === "/messages") };
}

let t: TestServer;
let nifty: ReturnType<typeof fakeNifty>;
beforeEach(async () => {
  nifty = fakeNifty();
  t = await createTestServer({ reply: () => ({ chunks: ["The launch page ships Friday."] }), http: nifty.http });
});
afterEach(() => t.close());

async function connected() {
  const b = browser(t);
  await signUp(b, "owner@example.com");
  const seeded = await seedOrg(b);
  const base = `/api/app/organizations/${seeded.orgId}/nifty`;
  expect((await b(`${base}/enabled`, { method: "PUT", json: { enabled: true } })).status).toBe(200);
  const res = await b(base, { json: { channelId: seeded.channelId, token: FAKE_TOKEN } });
  expect(res.status).toBe(201);
  const [install] = await t.db.select().from(schema.niftyInstalls);
  if (!install) throw new Error("no install");
  return { b, base, ...seeded, installId: install.id };
}

let seq = 0;
function event(over: { type?: string; by?: string; text?: string; tagged?: string[]; taskId?: string } = {}) {
  seq += 1;
  return {
    eventId: `evt_${seq}`,
    type: over.type ?? "message.created",
    aggregateType: "message",
    aggregateId: `m_${seq}`,
    teamId: "team_1",
    projectId: "proj_1",
    triggeredBy: { userId: "usr_1", teamMemberId: over.by ?? PERSON, source: "human" },
    timestamp: new Date().toISOString(),
    payload: {
      message: {
        id: `m_${seq}`,
        text: over.text ?? "@Haxbot @dev when does this ship?",
        taskId: over.taskId ?? "task_1",
        tagged: over.tagged ?? [BOT.id],
        createdByActorId: over.by ?? PERSON,
      },
    },
  };
}

function deliver(installId: string, body: unknown, o: { deliveryId?: string; secret?: string } = {}) {
  const raw = JSON.stringify(body);
  return t.app.request(`/api/integrations/nifty/${installId}/events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-webhook-delivery-id": o.deliveryId ?? `wh_1:${(body as { eventId: string }).eventId}`,
      "x-webhook-signature": signNiftyWebhook(o.secret ?? FAKE_SECRET, raw),
    },
    body: raw,
  });
}

const appMessages = (installId: string) =>
  t.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.authorType, "app")))
    .then((rows) => rows.filter((r) => (r.meta as { app?: { id?: string } }).app?.id === installId));

describe("the switch and the connection", () => {
  test("off by default: connecting is refused until an admin turns it on", async () => {
    const b = browser(t);
    await signUp(b, "owner@example.com");
    const { orgId, channelId } = await seedOrg(b);
    const status = await (await b(`/api/app/organizations/${orgId}/nifty`)).json();
    expect(status).toEqual({ enabled: false, install: null });
    const res = await b(`/api/app/organizations/${orgId}/nifty`, { json: { channelId, token: FAKE_TOKEN } });
    expect(res.status).toBe(409);
    expect(nifty.calls).toHaveLength(0);
  });

  test("connecting reads the bot, registers the webhook at our address, and never shows the token again", async () => {
    const { b, base, installId, channelId } = await connected();
    const hook = nifty.calls.find((c) => c.path === "/webhooks");
    expect(hook?.body).toEqual({
      name: "agentes.chat",
      url: `${t.config.PUBLIC_URL.replace(/\/$/, "")}/api/integrations/nifty/${installId}/events`,
      events: ["message.created"],
    });
    const status = await (await b(base)).text();
    expect(status).not.toContain(FAKE_TOKEN);
    expect(status).not.toContain(FAKE_SECRET);
    expect(JSON.parse(status)).toMatchObject({
      enabled: true,
      install: { channelId, botName: "Haxbot", status: "active" },
    });
    const [row] = await t.db.select().from(schema.niftyInstalls);
    expect(JSON.stringify(row)).not.toContain(FAKE_TOKEN);
  });

  test("a token Nifty refuses is a 400 and leaves nothing behind", async () => {
    const b = browser(t);
    await signUp(b, "owner@example.com");
    const { orgId, channelId } = await seedOrg(b);
    await b(`/api/app/organizations/${orgId}/nifty/enabled`, { method: "PUT", json: { enabled: true } });
    const res = await b(`/api/app/organizations/${orgId}/nifty`, { json: { channelId, token: "nft_user_wrong" } });
    expect(res.status).toBe(400);
    expect(await t.db.select().from(schema.niftyInstalls)).toHaveLength(0);
  });

  test("a member without manage_connectors can't see or change it", async () => {
    const { b, orgId, base } = await connected();
    const other = await joinByInvitation(t, b, orgId, "bia@example.com");
    expect((await other(base)).status).toBe(403);
    expect((await other(`${base}/enabled`, { method: "PUT", json: { enabled: false } })).status).toBe(403);
  });

  test("disconnecting removes the webhook in Nifty and the install here", async () => {
    const { b, base } = await connected();
    const res = await b(base, { method: "DELETE" });
    expect(await res.json()).toEqual({ webhookRemoved: true });
    expect(nifty.calls.some((c) => c.method === "DELETE" && c.path === "/webhooks/wh_1")).toBe(true);
    expect(await t.db.select().from(schema.niftyInstalls)).toHaveLength(0);
  });
});

describe("a mention in Nifty", () => {
  test("opens the task's thread, an agent answers, and the answer goes to the task as the bot", async () => {
    const { installId, channelId } = await connected();
    const res = await deliver(installId, event());
    expect(await res.json()).toEqual({ outcome: "posted" });
    const [posted] = await appMessages(installId);
    expect(posted).toMatchObject({ channelId, threadId: null, origin: "integration" });
    expect(posted?.body).toContain("Nifty task: Launch page");
    expect(posted?.body).toContain("Ship the launch page by Friday.");
    expect(posted?.body).toContain("@dev when does this ship?");
    await t.drain();
    const comments = nifty.comments();
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({
      auth: `Bearer ${FAKE_TOKEN}`,
      body: { taskId: "task_1", text: "The launch page ships Friday." },
    });
  });

  test("a second mention on the task goes in the same thread", async () => {
    const { installId } = await connected();
    await deliver(installId, event());
    await t.drain();
    await deliver(installId, event({ text: "@Haxbot @dev and the pricing page?" }));
    const [first, second] = await appMessages(installId);
    expect(second?.threadId).toBe(first?.id ?? "");
    await t.drain();
    expect(nifty.comments()).toHaveLength(2);
  });

  test("Nifty's retry of a delivery posts nothing new", async () => {
    const { installId } = await connected();
    const e = event();
    await deliver(installId, e);
    const again = await deliver(installId, e);
    expect(await again.json()).toEqual({ outcome: "duplicate" });
    expect(await appMessages(installId)).toHaveLength(1);
  });

  test("the bot's own comments, comments without a mention and other events start nothing", async () => {
    const { installId } = await connected();
    const own = await deliver(installId, event({ by: BOT.id }));
    expect(await own.json()).toEqual({ outcome: "ignored:own" });
    const none = await deliver(installId, event({ text: "just a note", tagged: [] }));
    expect(await none.json()).toEqual({ outcome: "ignored:no_mention" });
    const other = await deliver(installId, event({ type: "task.created" }));
    expect(await other.json()).toEqual({ outcome: "ignored:event" });
    expect(await appMessages(installId)).toHaveLength(0);
  });

  test("the bot's name after an @ counts when Nifty doesn't tag it", async () => {
    const { installId } = await connected();
    const res = await deliver(installId, event({ text: "@haxbot @dev status?", tagged: [] }));
    expect(await res.json()).toEqual({ outcome: "posted" });
  });

  test("a wrong signature is a 401; an unknown install a 404", async () => {
    const { installId } = await connected();
    expect((await deliver(installId, event(), { secret: "whsec_not_it" })).status).toBe(401);
    expect((await deliver("0190a000-0000-7000-8000-000000000000", event())).status).toBe(404);
    expect(await appMessages(installId)).toHaveLength(0);
  });

  test("turned off: mentions are dropped and answers stay here", async () => {
    const { b, base, installId } = await connected();
    await deliver(installId, event());
    await b(`${base}/enabled`, { method: "PUT", json: { enabled: false } });
    await t.drain();
    expect(nifty.comments()).toHaveLength(0);
    const res = await deliver(installId, event());
    expect(await res.json()).toEqual({ outcome: "ignored:off" });
    expect(await appMessages(installId)).toHaveLength(1);
  });

  test("a 401 from Nifty marks the bot broken for the admin", async () => {
    const { b, base, installId } = await connected();
    nifty.state.commentStatus = 401;
    await deliver(installId, event());
    await t.drain();
    expect(await (await b(base)).json()).toMatchObject({ install: { status: "broken", lastError: "http_401" } });
  });

  test("a person's message in the channel never goes to Nifty", async () => {
    const { b, orgId, channelId } = await connected();
    await b(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: "@dev hello" } });
    await t.drain();
    expect(nifty.comments()).toHaveLength(0);
  });
});
