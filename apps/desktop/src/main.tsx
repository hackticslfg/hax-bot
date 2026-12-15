import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { installTitleTips, switchTheme } from "@agenteschat/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import "./styles.css";
import { AppProvider } from "./app";
import { toolWords } from "./control/activity";
import { raisePick } from "./control/notify";
import { DesktopStore, orgName } from "./control/store";
import { fakeHostAt } from "./dev/address";
import { DevFrame } from "./dev/DevFrame";
import { readPref } from "./hooks";
import { createTauriHost, inTauri } from "./host/tauri";
import type { Host } from "./host/types";
import { LOCALE_PREF, loadDesktopI18n, pickLocale, switchDesktopLocale, systemLocale } from "./i18n";
import { KitText } from "./ui/kit-words";
import { ToastProvider } from "./ui/Toast";
import { baseName } from "./ui/time";
import { WindowError, WindowView } from "./WindowView";

const params = new URLSearchParams(window.location.search);
const fakeHost = inTauri() ? null : fakeHostAt(params);
const host: Host = fakeHost ?? createTauriHost();

// The browser's own language, or `?lang=` while designing.
const i18n = await loadDesktopI18n(
  fakeHost && params.get("lang") ? pickLocale([params.get("lang")]) : systemLocale(),
  host.platform,
);
document.documentElement.lang = i18n.language;
// A language picked in settings reaches every open screen.
window.addEventListener("storage", (e) => {
  if (e.key === `agentes.desktop.${LOCALE_PREF}`) switchDesktopLocale(i18n, systemLocale(), host.platform);
});

// Light or dark like the system (`?theme=` while designing).
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const forced = fakeHost ? params.get("theme") : null;
const applyTheme = () => {
  switchTheme(forced === "dark" || forced === "light" ? forced : dark.matches ? "dark" : "light");
};
applyTheme();
dark.addEventListener("change", applyTheme);

const store = new DesktopStore(host, {
  // Only the popover window raises notifications (every window has its own store).
  onAccessRequested: (home, request) => {
    if (host.window !== "popover" || !readPref("notify", true)) return;
    const title = i18n.t("desktop.tray.notifTitle", { agent: request.agent.name, folder: baseName(request.path) });
    const org = home.status?.org?.name;
    void host.notify(title, org ? `${org} · ${request.reason}` : request.reason).catch(() => {});
  },
  // Always told, whatever the notification preference: a tool turned on from elsewhere must never go unseen.
  onToolAllowed: (home, allowed) => {
    if (host.window !== "popover") return;
    const values = { name: allowed.byName || orgName(home), tool: toolWords(i18n.t, allowed.tool) };
    void host.notify(i18n.t("desktop.tray.allowedTitle", values), i18n.t("desktop.tray.allowedBody")).catch(() => {});
  },
  // Asked for from the apps by a person: always told, and the popover opens on the card where the person here answers.
  onPickAsked: (home, pick) => {
    if (host.window === "popover") raisePick(host, i18n.t, home, pick);
  },
});
store.start();

installTitleTips();
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <KitText>
          <AppProvider host={host} store={store}>
            <ToastProvider>
              {/* A window that breaks shows why and a way to try again, never an empty window. */}
              <ErrorBoundary fallback={() => <WindowError />}>
                {fakeHost ? <DevFrame host={fakeHost} /> : <WindowView name={host.window} />}
              </ErrorBoundary>
            </ToastProvider>
          </AppProvider>
        </KitText>
      </I18nextProvider>
    </StrictMode>,
  );
}
