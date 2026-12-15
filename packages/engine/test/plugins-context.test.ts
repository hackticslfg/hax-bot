import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  buildRunContext,
  createAgent,
  PLUGIN_BIN,
  PLUGIN_RUN,
  type PluginStatus,
  pluginRecipe,
  pluginsContext,
  postPersonMessage,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * What an agent is told of its plugins (ADR 0280 §8): each ready one's own words, its program's path in them, while
 * it is on the computer the agent works on now. Telegram's has no program and is told wherever the agent works.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

async function contextSetup() {
  f = await setup();
  const studio = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Studio" });
  const laptop = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Laptop" });
  const workOn = (machineId: string | null, agentId = f.agent.id) =>
    f.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, agentId));
  await workOn(studio.machineId);
  const add = (
    plugin: string,
    status: PluginStatus,
    machineId: string | null,
    options: { account?: string; agentId?: string } = {},
  ) =>
    f.db.insert(schema.agentPlugins).values({
      orgId: f.org.id,
      agentId: options.agentId ?? f.agent.id,
      plugin,
      status,
      machineId,
      account: options.account ?? null,
    });
  const told = () => pluginsContext(f.db, f.org.id, f.agent.id);
  return { studio: studio.machineId, laptop: laptop.machineId, workOn, add, told };
}

/** Whether the context teaches `plugin`: its recipe's first line, the program's path in it. */
const teaches = (text: string | null, plugin: Parameters<typeof pluginRecipe>[0]) =>
  (text ?? "").includes(pluginRecipe(plugin).teach.split("\n")[0]?.slice(0, 20) ?? "-");

describe("pluginsContext", () => {
  test("none ready, nothing said", async () => {
    const c = await contextSetup();
    expect(await c.told()).toBeNull();
    for (const status of ["installing", "waiting", "broken", "failed"] as const) {
      await f.db.delete(schema.agentPlugins);
      await c.add("whatsapp", status, c.studio);
      expect([status, await c.told()]).toEqual([status, null]);
    }
  });

  test("a ready plugin on the agent's computer: its words, the program's path and the account", async () => {
    const c = await contextSetup();
    await c.add("whatsapp", "ready", c.studio, { account: "+5511999990000" });
    const text = await c.told();
    expect(text).toStartWith(
      "# Plugins\n\nThese are set up for you, signed in to the team's accounts. Their keys and sessions stay on your computer: never read, print or copy their files.\n\n",
    );
    expect(text).toContain(`run it as \`~/${PLUGIN_BIN}/wacli\``);
    expect(text).not.toContain("{cmd}");
    expect(text).toEndWith("\n- Signed in as +5511999990000.");
  });

  test("only what is ready on the computer it works on now; Telegram wherever it works", async () => {
    const c = await contextSetup();
    await c.add("whatsapp", "ready", c.studio);
    await c.add("x-api", "ready", c.laptop, { account: "@acme" });
    await c.add("google-play", "installing", c.studio);
    await c.add("app-store-connect", "ready", c.studio, { account: "Acme Rockets" });
    await c.add("telegram", "ready", null, { account: "@acme_bot" });
    const onStudio = await c.told();
    expect(teaches(onStudio, "whatsapp")).toBe(true);
    expect(teaches(onStudio, "app-store-connect")).toBe(true);
    expect(teaches(onStudio, "telegram")).toBe(true);
    expect(teaches(onStudio, "x-api")).toBe(false);
    expect(teaches(onStudio, "google-play")).toBe(false);
    // App Store Connect runs through its launcher, which fetches the tokens the server signs.
    expect(onStudio).toContain(`run it as \`~/${PLUGIN_RUN}/asc\``);
    expect(onStudio).not.toContain("@acme.");
    expect(onStudio).toContain("- Signed in as @acme_bot.");

    // Moved to the laptop: what is on the studio isn't told any more, what is on the laptop is.
    await c.workOn(c.laptop);
    const onLaptop = await c.told();
    expect(teaches(onLaptop, "x-api")).toBe(true);
    expect(onLaptop).toContain("- Signed in as @acme.");
    expect(teaches(onLaptop, "whatsapp")).toBe(false);
    expect(teaches(onLaptop, "app-store-connect")).toBe(false);
    expect(teaches(onLaptop, "telegram")).toBe(true);

    // With no computer at all, only Telegram's.
    await c.workOn(null);
    const nowhere = await c.told();
    expect(teaches(nowhere, "telegram")).toBe(true);
    expect(teaches(nowhere, "x-api")).toBe(false);
  });

  test("another agent's plugins, or another workspace's rows, are never told", async () => {
    const c = await contextSetup();
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops", role: "Ops", instructions: "", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await c.workOn(c.studio, ops.id);
    await c.add("whatsapp", "ready", c.studio, { agentId: ops.id });
    expect(await c.told()).toBeNull();
    expect(teaches(await pluginsContext(f.db, f.org.id, ops.id), "whatsapp")).toBe(true);
    expect(await pluginsContext(f.db, crypto.randomUUID(), ops.id)).toBeNull();
  });
});

describe("the run's context", () => {
  test("joins the agent's prompt when it has tools, never without", async () => {
    const c = await contextSetup();
    await c.add("whatsapp", "ready", c.studio, { account: "+5511999990000" });
    const said = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev hello",
    });
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, said.id));
    if (!run) throw new Error("no run");
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    if (!agent) throw new Error("no agent");
    const withTools = systemText(
      (await buildRunContext(f.db, run, agent, { maxMessages: 10, toolsAvailable: true })).system,
    );
    expect(withTools).toContain("# Plugins");
    expect(withTools).toContain(`~/${PLUGIN_BIN}/wacli`);
    const without = systemText((await buildRunContext(f.db, run, agent, { maxMessages: 10 })).system);
    expect(without).not.toContain("# Plugins");
  });
});
