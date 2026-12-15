import { useAgentSkills } from "@agenteschat/client";
import { Button, Card, Chip } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ResourceIcon, resourceName, useConnectedById } from "@/components/AccessLevels";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { AgentAsksLine, agentConnectorTools } from "./AgentTools";
import { CardHead, useAgentEdit } from "./context";
import { useRepoSuffix } from "./Repos";

/**
 * Overview › Aplicativos: what the agent may use, in the open on the first tab rather than behind a row of the Ficha.
 * Each app at its level, the workspace's own tools, its skills and how many actions ask first; the Aplicativos tab
 * changes them.
 */
export function AppsCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent, saved, can, resources, accessState, goTo } = useAgentEdit();
  const items = useConnectedById();
  const skills = useAgentSkills(org.id, agent.id);
  const repoSuffix = useRepoSuffix();
  const levels = saved.levels ?? {};
  const using = resources.filter((r) => (levels[r.id] ?? "none") !== "none");
  const connectors = using.filter((r) => r.kind === "connector");
  const builtins = using.filter((r) => r.kind === "builtin");
  const enabledSkills = (skills.data ?? []).filter((s) => s.enabled);
  // Who may not read its access sees no card, never an empty one.
  if (accessState === "unavailable") return null;
  return (
    <Card as="section" className="agp-card" aria-labelledby="ov-apps">
      <CardHead
        id="ov-apps"
        icon="plug"
        title={t("agentPage.tabs.access")}
        action={
          <Button variant="link" onClick={() => goTo("access")}>
            {can("levels") ? t("agentPage.overview.changeAccess") : t("agentPage.overview.seeAccess")}
          </Button>
        }
      />
      {accessState === "loading" ? (
        <LoadingLine width={200} />
      ) : (
        <div className="agp-kv">
          {connectors.length ? (
            <span className="agp-chips">
              {connectors.map((r) => {
                const n = resourceName(t, r, items);
                return (
                  <span key={r.id} className="ac-chip agp-res">
                    <ResourceIcon resource={r} items={items} name={n} />
                    {t(
                      levels[r.id] === "write"
                        ? "agentPage.overview.levelWrite"
                        : levels[r.id] === "custom"
                          ? "agentPage.overview.levelCustom"
                          : "agentPage.overview.levelRead",
                      { name: n },
                    )}
                    {r.connector === "github" && repoSuffix}
                  </span>
                );
              })}
            </span>
          ) : (
            <span className="small muted">{t("agentPage.overview.noConnectors")}</span>
          )}
          {builtins.length > 0 && (
            <div>
              <span className="agp-k">{t("access.kind.builtin")}</span>
              <span className="agp-chips">
                {builtins.map((r) => {
                  const n = resourceName(t, r, items);
                  return (
                    <span key={r.id} className="ac-chip agp-res">
                      <ResourceIcon resource={r} items={items} name={n} />
                      {n}
                    </span>
                  );
                })}
              </span>
            </div>
          )}
          {enabledSkills.length > 0 && (
            <div>
              <span className="agp-k">{t("skills.agentTitle")}</span>
              <span className="agp-chips">
                {enabledSkills.map((s) => (
                  <Chip key={s.id} icon="book">
                    {s.name}
                  </Chip>
                ))}
              </span>
            </div>
          )}
          <AgentAsksLine
            agentName={agent.name}
            groups={agentConnectorTools(t, connectors, levels, items)}
            items={items}
            canChange={false}
            onChange={() => goTo("access")}
          />
        </div>
      )}
    </Card>
  );
}
