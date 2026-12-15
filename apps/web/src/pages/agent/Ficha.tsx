import type { Routine } from "@agenteschat/client";
import { useAgentDetail, useRoutines, useUsage } from "@agenteschat/client";
import { audienceSummary, editorsMode, editorsOf, editorsSummary, modeOf } from "@agenteschat/client/lib/audience";
import { formatMonth, formatPercent, formatUsd, upcomingAt } from "@agenteschat/client/lib/format";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { zoneOf } from "@agenteschat/client/lib/routines";
import {
  Avatar,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  GroupHeading,
  Icon,
  Meter,
  PlanMeter,
  RoleMark,
  Switch,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { usd } from "@/components/AgentFields";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { usePersonalView } from "@/hooks/usePersonalView";
import type { Field } from "@/lib/agent-edit";
import { planMeterText, usageShown } from "@/lib/plan-usage";
import { isDoneOnce, useRoutineControls, useWhen } from "@/pages/RoutinesPage";
import { ComputerNow } from "./ComputerNow";
import { useAgentEdit } from "./context";
import { AudienceEditor, BudgetEditor, ChannelsEditor, EditorsEditor, OwnerEditor } from "./SettingsTab";
import { Cell, WorkCard } from "./Work";

/** The fact sheet's own dialogs; who thinks, where it works and the browser open the page's (`openWork`). */
type FichaDialog = "usage" | "budget" | "owner" | "audience" | "editors" | "channels" | "routines";

/**
 * The overview's fact sheet ("ficha"): what were the cells under the name and six cards, as two lists of rows (How
 * it works, then who it works with). A row says the value and opens a dialog: the page's own for who thinks, where it
 * works and the browser; for the rest, the same editors the Settings tab has, which edit the draft and save with the
 * dialog's Save (or the page's save bar). Who can't change a value reads it there.
 */
export function Ficha() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const { agent, g, viewer, saved, openWork, workOpen } = useAgentEdit();
  const detail = useAgentDetail(org.id, agent.id);
  const usage = useUsage(org.id);
  const routines = useRoutines(org.id);
  const { solo } = usePersonalView();
  const [open, setOpen] = useState<FichaDialog | null>(null);
  const shownOpen = open ?? workOpen;

  /* Its usage: its plan's limits, the budget once it spent through the API (ADR 0063 §5). */
  const used = detail.data?.budgetUsedPercent ?? 0;
  const shown = usageShown(agent.brain, used);
  const spent = usage.data?.find((u) => u.agentId === agent.id)?.costUsd;
  const limit = detail.data?.monthlyBudgetUsd ?? detail.data?.defaultBudgetUsd;
  const money = viewer === "admin" && spent !== undefined && limit !== undefined;
  const budgetLine = money
    ? `${formatUsd(locale, spent)} ${t("agentPage.stats.of", { amount: usd(t, locale, limit) })}`
    : t("agentPage.numbers.budget", { percent: formatPercent(locale, used) });

  const owner = agent.ownerUserId ? dir.memberById.get(agent.ownerUserId) : undefined;
  // Or the role that answers for it, whoever holds it at the time (ADR 0085, addendum of 2026-11-21).
  const ownerRole = agent.ownerRoleId ? dir.roleById.get(agent.ownerRoleId) : undefined;
  // Alone in a personal workspace, being its owner and who talks to it say nothing new while they hold what they hold
  // there (the person's, everyone or only them): Settings keeps both, and a list of people always shows (ADR 0159).
  const ownerShown = !(solo && agent.ownerUserId === me.user.id);
  const audienceShown = !solo || modeOf(agent) === "people";
  // Who edits how it works (ADR 0085 addendum of 2026-11-17), the same way: alone, only once it names someone. Nobody
  // edits how the right hand works (ADR 0137).
  const editorsShown = !isRightHand(agent) && (!solo || editorsMode(editorsOf(agent)) === "people");
  const channels = (detail.data?.channels ?? []).filter((c) => saved.channels?.includes(c.id) ?? true);
  // A one-off that already fired and finished is past: Routines keeps it under its done ones.
  const mine = (routines.data ?? []).filter((r) => r.agentId === agent.id && !isDoneOnce(r));
  const next = mine
    .flatMap((r) => (r.nextRunAt ? [{ at: r.nextRunAt, zone: zoneOf(r) }] : []))
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(0);

  return (
    <>
      <WorkCard
        onOpen={openWork}
        open={shownOpen}
        before={<ComputerNow />}
        after={
          <>
            {shown.plan ? (
              <Cell
                row
                icon={<Icon name="clock" size={16} />}
                label={t("agentPage.tabs.usage")}
                value={
                  <span className="agp-frow__usage">
                    <PlanMeter
                      compact
                      usage={shown.plan.usage}
                      text={planMeterText(t, locale)}
                      label={shown.plan.account}
                    />
                    {shown.budget && <span>{budgetLine}</span>}
                  </span>
                }
                open={shownOpen === "usage"}
                openLabel={t("agentPage.tabs.usage")}
                onOpen={() => setOpen("usage")}
              />
            ) : (
              shown.budget && (
                <Cell
                  row
                  icon={<Icon name="wallet" size={16} />}
                  label={t("agentPage.settings.budget")}
                  value={
                    <span className="agp-frow__usage">
                      <Meter value={Math.min(100, used)} max={100} label={t("agent.budgetUsed")} />
                      <span>{budgetLine}</span>
                    </span>
                  }
                  open={shownOpen === "budget"}
                  openLabel={t("agentPage.settings.budget")}
                  onOpen={() => setOpen("budget")}
                />
              )
            )}
          </>
        }
      />

      <div className="agp-work">
        <GroupHeading id="agp-ficha-with" title={t("agentPage.ficha.with")} />
        <section className="agp-ficha__card" aria-labelledby="agp-ficha-with">
          {ownerShown && (
            <Cell
              row
              icon={
                ownerRole ? (
                  <RoleMark color={ownerRole.color} icon={ownerRole.icon} size={18} />
                ) : owner ? (
                  <Avatar kind="person" size="xs" name={owner.name} imageUrl={owner.image} />
                ) : (
                  <Icon name="members" size={16} />
                )
              }
              label={t("newAgent.owner")}
              value={
                ownerRole
                  ? ownerRole.name
                  : owner
                    ? owner.userId === me.user.id
                      ? t("newAgent.you", { name: owner.name })
                      : owner.name
                    : t("newAgent.noOwnerOption")
              }
              more={ownerRole ? t("audience.roleMembers", { count: ownerRole.people }) : undefined}
              open={shownOpen === "owner"}
              openLabel={t("newAgent.owner")}
              onOpen={() => setOpen("owner")}
            />
          )}
          {audienceShown && (
            <Cell
              row
              icon={<Icon name="message" size={16} />}
              label={t("audience.section")}
              value={audienceSummary(t, agent, (id) => dir.memberById.get(id)?.name, dir.roleName, org)}
              open={shownOpen === "audience"}
              openLabel={t("audience.section")}
              onOpen={() => setOpen("audience")}
            />
          )}
          {editorsShown && (
            <Cell
              row
              icon={<Icon name="edit" size={16} />}
              label={t("editors.section")}
              value={editorsSummary(t, agent, (id) => dir.memberById.get(id)?.name, dir.roleName)}
              open={shownOpen === "editors"}
              openLabel={t("editors.section")}
              onOpen={() => setOpen("editors")}
            />
          )}
          <Cell
            row
            icon={<Icon name="channel" size={16} />}
            label={t("newAgent.channels")}
            value={channels.length ? channels.map((c) => `#${c.name}`).join(", ") : t("agentPage.none")}
            open={shownOpen === "channels"}
            openLabel={t("newAgent.channels")}
            onOpen={() => setOpen("channels")}
          />
          {mine.length > 0 && (
            <Cell
              row
              icon={<Icon name="routines" size={16} />}
              label={t("agentPage.overview.routines")}
              value={mine.map((r) => r.name).join(", ")}
              sub={
                next
                  ? t("agentPage.overview.nextRun", { when: upcomingAt(t, locale, next.at, undefined, next.zone) })
                  : // One that waits for an event (a PR, an email) has no next time and isn't paused.
                    mine.some((r) => r.active)
                    ? null
                    : t("agentPage.overview.paused")
              }
              open={shownOpen === "routines"}
              openLabel={t("agentPage.overview.routines")}
              onOpen={() => setOpen("routines")}
            />
          )}
        </section>
      </div>

      <Dialog
        open={open === "usage"}
        onOpenChange={(o) => !o && setOpen(null)}
        title={t("agentPage.tabs.usage")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <UsageBody />
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setOpen(null)}>{t("common.close")}</Button>
          <GoButton tab="usage" label={t("agentPage.overview.seeAll")} onGo={() => setOpen(null)} />
        </DialogFooter>
      </Dialog>
      <EditDialog
        open={open === "budget"}
        onClose={() => setOpen(null)}
        title={t("agentPage.settings.budget")}
        fields={["budget"]}
      >
        <BudgetEditor />
      </EditDialog>
      <EditDialog
        open={open === "owner"}
        onClose={() => setOpen(null)}
        title={t("newAgent.owner")}
        fields={["owner"]}
        // Choosing an owner who was in the lists takes them out of them (OwnerEditor): Cancel puts them all back.
        reverts={["owner", "audience", "editors"]}
      >
        <OwnerEditor />
      </EditDialog>
      <EditDialog
        open={open === "audience"}
        onClose={() => setOpen(null)}
        title={t("audience.title", g)}
        fields={["audience"]}
      >
        <AudienceEditor layout="rows" />
      </EditDialog>
      <EditDialog
        open={open === "editors"}
        onClose={() => setOpen(null)}
        title={t("editors.title", g)}
        fields={["editors"]}
      >
        <EditorsEditor layout="rows" />
      </EditDialog>
      <EditDialog
        open={open === "channels"}
        onClose={() => setOpen(null)}
        title={t("newAgent.channels")}
        fields={["channels"]}
      >
        <ChannelsEditor />
      </EditDialog>
      <Dialog
        open={open === "routines"}
        onOpenChange={(o) => !o && setOpen(null)}
        title={t("agentPage.overview.routines")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <ul className="agp-list">
            {mine.map((r) => (
              <RoutineLine key={r.id} routine={r} onGo={() => setOpen(null)} />
            ))}
          </ul>
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setOpen(null)}>{t("common.close")}</Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/** A tab of the page, from a dialog: the dialog closes first. */
function GoButton({ tab, label, onGo }: { tab: "usage"; label: string; onGo: () => void }) {
  const { goTo } = useAgentEdit();
  return (
    <Button
      variant="primary"
      onClick={() => {
        onGo();
        goTo(tab);
      }}
    >
      {label}
    </Button>
  );
}

/**
 * A dialog over one of the Settings tab's editors. Who may change it gets Cancel (puts its fields back) and Save (the
 * page's save, as the save bar's); everyone else reads it and closes. Closing any other way is Cancel.
 */
function EditDialog({
  open,
  onClose,
  title,
  fields,
  reverts = fields,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  fields: Field[];
  reverts?: Field[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { can, changes, edits, revert, save, saving } = useAgentEdit();
  const editable = fields.some((f) => can(f));
  // A choice that changes nothing ("Quem pode editar"'s second one with nobody picked) doesn't stay behind either.
  const dropIdle = () => {
    for (const f of reverts) if (edits[f] !== undefined && !changes.some((c) => c.field === f)) revert(f);
  };
  const cancel = () => {
    for (const c of changes) if (reverts.includes(c.field)) revert(c.key);
    dropIdle();
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && cancel()} title={title} closeLabel={t("common.close")}>
      <DialogBody>{children}</DialogBody>
      <DialogFooter>
        {editable ? (
          <>
            <Button onClick={cancel}>{t("common.cancel")}</Button>
            <Button
              variant="primary"
              loading={saving}
              onClick={() =>
                void save().then((ok) => {
                  if (!ok) return;
                  dropIdle();
                  onClose();
                })
              }
            >
              {t("common.save")}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{t("common.close")}</Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}

/** Usage: its plan's limits (and the budget once it spent through the API), or the budget alone. */
function UsageBody() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org } = useOrg();
  const { agent, viewer } = useAgentEdit();
  const detail = useAgentDetail(org.id, agent.id);
  const usage = useUsage(org.id);
  const used = detail.data?.budgetUsedPercent ?? 0;
  const shown = usageShown(agent.brain, used);
  const spent = usage.data?.find((u) => u.agentId === agent.id)?.costUsd;
  const limit = detail.data?.monthlyBudgetUsd ?? detail.data?.defaultBudgetUsd;
  const budgetText =
    viewer === "admin" && spent !== undefined && limit !== undefined
      ? t("agentPage.overview.spentOf", {
          spent: formatUsd(locale, spent),
          limit: usd(t, locale, limit),
          month: formatMonth(locale, new Date()),
        })
      : t(detail.data?.monthlyBudgetUsd === null ? "agentPage.overview.percentDefault" : "agentPage.overview.percent", {
          percent: formatPercent(locale, used),
        });
  return (
    <div className="agp-budget">
      {shown.plan && (
        <PlanMeter compact usage={shown.plan.usage} text={planMeterText(t, locale)} label={shown.plan.account} />
      )}
      {shown.budget && <span className="small muted">{budgetText}</span>}
    </div>
  );
}

/** One of its routines: when it runs next, a switch for who may pause it, a link to its page. */
function RoutineLine({ routine: r, onGo }: { routine: Routine; onGo: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const controls = useRoutineControls(r);
  const when = useWhen();
  return (
    <li className="agp-li ac-faceline">
      <span className="agp-ib">
        <Icon name="routines" size={14} />
      </span>
      <span className="agp-li__t">
        <Link
          className="ac-captop agp-li__link"
          to="/org/$orgId/routines"
          params={{ orgId: org.id }}
          search={{ open: r.id }}
          onClick={onGo}
        >
          {r.name}
        </Link>
        <span>
          {r.nextRunAt
            ? t("agentPage.overview.nextRun", {
                when: upcomingAt(t, i18n.language, r.nextRunAt, undefined, zoneOf(r)),
              })
            : // On and waiting for its event (a PR, an email): what starts it, never "paused".
              r.active
              ? when(r)
              : t("agentPage.overview.paused")}
        </span>
      </span>
      {r.canManage && (
        <span className="agp-li__tail ac-captop">
          <Switch
            checked={r.active}
            onCheckedChange={(on) => controls.setActive(on)}
            aria-label={t(r.active ? "routines.pause" : "routines.resume")}
          />
        </span>
      )}
    </li>
  );
}
