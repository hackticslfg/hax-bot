/**
 * Settings › This computer › Overview (ADR 0265 §6): this computer's picture and name (renamed here for every
 * workspace) and whether something needs the person (the workspaces are listed below, the version in App settings); then
 * "Always ready", what keeps agents working here without anyone looking, and "Who uses this computer".
 */
import { Button, Input, Section, useUnsavedInDialog } from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../../app";
import { unpairedWorkspaces } from "../../control/pair";
import { macStateOf } from "../../control/tray";
import { useWorkspaces } from "../../hooks";
import { MacPortrait } from "../../ui/bits";
import { useToast } from "../../ui/Toast";
import { AlwaysOn } from "./AlwaysOn";
import type { SettingsContext } from "./Settings";
import { WhoUses } from "./ThisMac";

export function Overview({ ctx }: { ctx: SettingsContext }) {
  const { t } = useTranslation();
  const store = useStore();
  const host = useHost();
  const snap = useSnapshot();
  const toast = useToast();
  const { homes, essentials } = ctx;
  // Every workspace the person is signed in to where agents may work here, not paired yet: Allow.
  const offers = unpairedWorkspaces(useWorkspaces(), snap);
  const current = homes.find((h) => h.status?.machine)?.status?.machine?.name ?? "";
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(current);
  // A name typed and not saved: a press outside asks before the dialog closes.
  useUnsavedInDialog(renaming && name.trim() !== current);
  const [saving, setSaving] = useState(false);
  // The name arrives with the first status.
  useEffect(() => {
    if (current && !renaming) setName(current);
  }, [current, renaming]);
  // Renaming starts in the field.
  useEffect(() => {
    if (renaming) document.getElementById("machine-name")?.focus();
  }, [renaming]);

  const saveName = async () => {
    const clean = name.trim();
    if (!clean || clean === current) {
      setRenaming(false);
      return;
    }
    setSaving(true);
    try {
      await store.requestAll({ type: "config.set", patch: { name: clean } });
      await Promise.all(homes.map((h) => store.refresh(h.homeId)));
      toast(t("desktop.prefs.general.saved"));
      setRenaming(false);
    } catch {
      toast(t("desktop.common.error"), "alert");
    } finally {
      setSaving(false);
    }
  };

  const needs = essentials.needs;

  return (
    <>
      <div className="dk-sx__head">
        <MacPortrait state={macStateOf(homes)} size={96} />
        <div className="dk-sx__headtext">
          {renaming ? (
            <form
              className="dk-inline-form dk-sx__rename"
              // Esc ends the renaming, not the dialog.
              data-own-escape
              onSubmit={(e) => {
                e.preventDefault();
                void saveName();
              }}
            >
              <Input
                id="machine-name"
                value={name}
                maxLength={64}
                aria-label={t("desktop.prefs.general.nameLabel")}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  // Esc ends the renaming, not the settings.
                  e.preventDefault();
                  setName(current);
                  setRenaming(false);
                }}
              />
              <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!name.trim()}>
                {t("desktop.prefs.general.save")}
              </Button>
            </form>
          ) : (
            <h2>
              <span>{current || t("desktop.settings.nav.thisDevice")}</span>
              {current && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="edit"
                  aria-label={t("desktop.settings.overview.rename")}
                  onClick={() => setRenaming(true)}
                />
              )}
            </h2>
          )}
          {essentials.read && (
            <p className={needs > 0 ? "dk-sx__warn" : "dk-sx__ok"} aria-live="polite">
              {needs > 0 ? t("desktop.settings.nav.needs", { count: needs }) : t("desktop.settings.overview.allSet")}
            </p>
          )}
        </div>
      </div>

      <Section title={t("desktop.settings.overview.always")}>
        <AlwaysOn essentials={essentials} chooseReach={() => ctx.show("server", "reach")} />
      </Section>

      <Section
        title={t("desktop.settings.overview.who")}
        action={
          <Button
            size="sm"
            icon="plus"
            onClick={() => void host.showLayer({ screen: "firstRun", mode: "add" }).catch(() => {})}
          >
            {t("desktop.prefs.thisMac.addWorkspace")}
          </Button>
        }
      >
        {/* The screen's one filled button: a fix above while something needs the person, else the first Allow. */}
        <WhoUses homes={homes} offers={offers} primary={needs === 0} />
      </Section>
    </>
  );
}
