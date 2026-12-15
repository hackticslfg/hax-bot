/**
 * What an agent is told of its plugins (ADR 0280), apart from the installs so the context builder imports only this.
 */
import { and, type Database, eq, schema } from "@agenteschat/db";
import { isPluginId, pluginRecipe } from "./catalog";
import { pluginCommand } from "./scripts";

const { agentPlugins, agents } = schema;

/**
 * The agent's ready plugins, as its context says them (ADR 0280): each recipe's own words, its program's path in
 * them. A plugin on a computer the agent no longer works on isn't told.
 */
export async function pluginsContext(db: Database, orgId: string, agentId: string): Promise<string | null> {
  // One statement on every run's hot path: the agent's computer comes with its plugins.
  const rows = await db
    .select({
      plugin: agentPlugins.plugin,
      machineId: agentPlugins.machineId,
      account: agentPlugins.account,
      agentMachineId: agents.machineId,
    })
    .from(agentPlugins)
    .innerJoin(agents, eq(agents.id, agentPlugins.agentId))
    .where(and(eq(agentPlugins.orgId, orgId), eq(agentPlugins.agentId, agentId), eq(agentPlugins.status, "ready")));
  const parts: string[] = [];
  for (const row of rows) {
    if (!isPluginId(row.plugin)) continue;
    const recipe = pluginRecipe(row.plugin);
    if (recipe.program && row.machineId !== row.agentMachineId) continue;
    const text = recipe.teach.replaceAll("{cmd}", pluginCommand(recipe));
    parts.push(`${text}${row.account ? `\n- Signed in as ${row.account}.` : ""}`);
  }
  if (parts.length === 0) return null;
  return [
    "# Plugins",
    "These are set up for you, signed in to the team's accounts. Their keys and sessions stay on your computer: never read, print or copy their files.",
    ...parts,
  ].join("\n\n");
}
