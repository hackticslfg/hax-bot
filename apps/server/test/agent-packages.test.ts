import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { and, eq, schema } from "@agenteschat/db";
import { openPersonAgentDm, rightHandId, zip } from "@agenteschat/engine";
import type { PackageCard, PackageDetails } from "@agenteschat/tokens/agent-package";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

const sample = join(import.meta.dir, "../../../docs/examples/estudio");
async function studio(patch: Record<string, unknown> = {}) {
  const files: [string, string][] = [];
  for await (const path of new Bun.Glob("**/*").scan({ cwd: sample, onlyFiles: true })) {
    const contents = await Bun.file(join(sample, path)).text();
    files.push([path, path === "manifest.json" ? JSON.stringify({ ...JSON.parse(contents), ...patch }) : contents]);
  }
  return zip(files);
}

let t: TestServer;
let owner: Browser;
let orgId: string;
let dmId: string;
let channelId: string;
let base: string;
let agentId: string;
let userId: string;

beforeEach(async () => {
  t = await createTestServer();
  owner = browser(t);
  await signUp(owner, "owner@example.com");
  userId = ((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id;
  ({ orgId, channelId } = await seedOrg(owner));
  const lodiId = await rightHandId(t.db, orgId);
  if (!lodiId) throw new Error("Missing Lodi");
  agentId = lodiId;
  base = `/api/app/organizations/${orgId}`;
  dmId = (await openPersonAgentDm(t.db, orgId, userId, lodiId)).id;
});
afterEach(() => t.close());

async function send(body: Uint8Array, channel = dmId) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(body)], "estudio.agentes", { type: "application/zip" }));
  form.set("channelId", channel);
  const upload = await owner(`${base}/artifacts/files`, { method: "POST", body: form });
  expect(upload.status).toBe(201);
  const { id } = (await upload.json()) as { id: string };
  const at = `${base}/channels/${channel}/messages`;
  const json = { body: channel === dmId ? "" : "@lodi", attachments: [id], clientId: crypto.randomUUID() };
  const post = await owner(at, { json });
  expect(post.status).toBe(201);
  const source = (await post.json()) as { id: string };
  expect((await owner(at, { json })).status).toBe(201);
  const messages = (
    (await (await owner(at)).json()) as {
      messages: { id: string; author: { id: string }; meta: { actionCard?: PackageCard } }[];
    }
  ).messages;
  const replies = messages.filter((m) => m.meta?.actionCard?.sourceMessageId === source.id);
  expect(replies).toHaveLength(1);
  const message = replies[0];
  const card = message?.meta.actionCard;
  if (!message || !card) throw new Error("No package card");
  expect(message.author.id).toBe(agentId);
  expect(card.forUserId).toBe(userId);
  expect(card.fileId).toBe(id);
  const path = `${base}/agent-packages/${message.id}`;
  return {
    path,
    card,
    decide: (decision: "install" | "decline", digest = card.digest) => owner(path, { json: { decision, digest } }),
  };
}
const luma = () =>
  t.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.handle, "luma")));

test("the example opens a Lodi card without a model turn. A single confirmation creates everything once", async () => {
  const { path, card, decide } = await send(await studio());
  expect(card).toMatchObject({
    kind: "agent_package",
    state: "pending",
    name: "Estúdio Maré",
    totals: { skills: 1, pages: 1, columns: 3, tasks: 2, routines: 1, scripts: 0 },
  });
  expect(card.agents.map((a) => a.handle)).toEqual(["luma", "cadu"]);
  expect(await luma()).toHaveLength(0);
  expect(await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, dmId))).toHaveLength(0);
  const review = await owner(path);
  expect(review.status).toBe(200);
  const data = (await review.json()) as PackageDetails;
  expect(data.wiki[0]?.body).toContain("Antes de publicar");
  expect(data.skills[0]?.files[0]?.path).toBe("references/duracao.csv");
  expect(data.routines[0]?.time).toBe("09:00");
  expect((await decide("install", "0".repeat(64))).status).toBe(409);
  const installed = await decide("install");
  if (installed.status !== 200) throw new Error(`${installed.status} ${await installed.text()}`);
  const result = (await installed.json()) as { card: PackageCard };
  expect(result.card.state).toBe("installed");
  expect(result.card.agentIds).toHaveLength(2);
  expect((await decide("install")).status).toBe(409);
  const [director] = await luma();
  expect(director).toMatchObject({
    ownerUserId: userId,
    role: "Direção criativa",
    appearance: card.agents[0]?.appearance,
    approvalsLevel: "always",
  });
  const pages = await t.db.select().from(schema.wikiPages).where(eq(schema.wikiPages.orgId, orgId));
  expect(pages.some((p) => p.title === "Guia de vídeos curtos" && p.folder === "Estúdio/Produção")).toBe(true);
  const [skill] = await t.db.select().from(schema.skills).where(eq(schema.skills.slug, "ritmo-de-corte"));
  if (!skill) throw new Error("Missing skill");
  expect(await t.db.select().from(schema.agentSkills).where(eq(schema.agentSkills.skillId, skill.id))).toHaveLength(2);
  expect(await t.db.select().from(schema.skillFiles).where(eq(schema.skillFiles.skillId, skill.id))).toHaveLength(1);
  const [project] = await t.db
    .select()
    .from(schema.issueProjects)
    .where(eq(schema.issueProjects.name, "Vídeos do estúdio"));
  if (!project) throw new Error("Missing project");
  const tasks = await t.db.select().from(schema.issues).where(eq(schema.issues.projectId, project.id));
  const [column] = await t.db.select().from(schema.issueColumns).where(eq(schema.issueColumns.name, "Montagem"));
  expect(tasks).toHaveLength(2);
  expect(tasks.find((i) => i.title === "Corte do reel de verão")).toMatchObject({
    status: "in_progress",
    columnId: column?.id,
  });
  const [routine] = await t.db
    .select()
    .from(schema.routines)
    .where(eq(schema.routines.name, "Revisão semanal de pautas"));
  expect(routine).toMatchObject({
    agentId: director?.id,
    access: "act",
    ownActions: [],
    active: true,
    target: { type: "dm" },
  });
});

test("Lodi keeps the MCP requests after installation without connecting, starting OAuth or granting an account", async () => {
  const mcps = [{ connector: "notion", agents: ["cadu"], why: "Read the storyboard." }];
  const { path, card, decide } = await send(await studio({ mcps }));
  expect(card.mcps?.[0]).toMatchObject({ ...mcps[0], label: "Notion" });
  expect(((await (await owner(path)).json()) as PackageDetails).mcps).toEqual(card.mcps);
  const installed = ((await (await decide("install")).json()) as { card: PackageCard }).card;
  expect(installed.mcps).toEqual(card.mcps);
  const created = await t.db.select().from(schema.agents).where(eq(schema.agents.orgId, orgId));
  expect(created.find((a) => a.id === installed.agentIds?.[1])?.handle).toBe("cadu");
  expect(await t.db.select().from(schema.oauthStates)).toHaveLength(0);
  expect(await t.db.select().from(schema.connectorConnections)).toHaveLength(0);
  expect((await t.db.select().from(schema.agentScopes)).filter((row) => row.connectionId)).toHaveLength(0);
});

test("a channel mention is for its sender only. Declining closes the card and an invalid package changes nothing", async () => {
  const { path, card, decide } = await send(await studio(), channelId);
  const other = await joinByInvitation(t, owner, orgId, "another@example.com", { role: "admin" });
  expect((await other(path, { json: { decision: "install", digest: card.digest } })).status).toBe(404);
  expect((await decide("decline")).status).toBe(200);
  expect((await decide("install")).status).toBe(409);
  expect((await send(new Uint8Array([1, 2, 3]))).card).toMatchObject({ state: "invalid", problem: "archive" });
  expect((await send(await studio({ skills: [] }))).card).toMatchObject({ state: "invalid", problem: "reference" });
  expect(await luma()).toHaveLength(0);
});

test("a late conflict rolls back the entire package, even agents and pages already written", async () => {
  const { decide } = await send(await studio());
  const made = await owner(`${base}/issue-projects`, { json: { name: "Vídeos do estúdio" } });
  expect(made.status).toBe(201);
  expect((await decide("install")).status).toBe(400);
  expect(await luma()).toHaveLength(0);
  expect(
    await t.db.select().from(schema.wikiPages).where(eq(schema.wikiPages.title, "Guia de vídeos curtos")),
  ).toHaveLength(0);
  expect((await decide("decline")).status).toBe(200);
});

test("replacing the uploaded package after a review invalidates the approval, even with the original digest", async () => {
  const { path, card, decide } = await send(await studio());
  expect((await owner(path)).status).toBe(200);
  const replacement = await studio({ name: "Outro estúdio" });
  const form = new FormData();
  form.set("file", new File([new Uint8Array(replacement)], "estudio.agentes", { type: "application/zip" }));
  expect((await owner(`${base}/artifacts/${card.fileId}/files`, { method: "POST", body: form })).status).toBe(200);
  expect((await decide("install")).status).toBe(409);
  expect(await luma()).toHaveLength(0);
  expect((await decide("decline")).status).toBe(200);
});
