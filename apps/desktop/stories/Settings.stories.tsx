import type { Meta, StoryObj } from "@storybook/react-vite";
import { within } from "storybook/test";
import type { LayerSection } from "../src/host/types";
import { desktopWindow, NEW_RELEASE, press, routeAt, scrollToEnd, type WindowOptions, words } from "./window";

// Settings › This computer (`src/layer/settings`): the kit's dialog over the site in the main window (a stand-in of
// the site behind it), on a Mac where agentes.chat runs and Acme's agents work.
const meta = {
  title: "Desktop/Settings",
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: ["window/app", "layer/settings"] },
} satisfies Meta;
export default meta;

const settings = (section: LayerSection, more = "", options: WindowOptions = {}) =>
  desktopWindow(
    `window=app&scenario=here&mac=ready&requests=0${more}&${routeAt({ screen: "settings", section })}`,
    options,
  );

export const Overview: StoryObj = {
  ...settings("overview", "", { covers: ["settings/overview"] }),
  tags: ["long-text"],
};

/** Screen Recording, Full Disk Access and notifications off. */
export const OverviewNeedsYou: StoryObj = desktopWindow(
  `window=app&scenario=here&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
);

/** Two workspaces' agents work here, on a server elsewhere. */
export const OverviewTwoWorkspaces: StoryObj = desktopWindow(
  `window=app&scenario=selfhost&mac=ready&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
);

/**
 * On a PC: the window has no title bar of the system's (ADR 0306), so the dialog starts under the window's bar, which
 * drags it, with the window's buttons in its corner.
 */
export const OverviewOnWindows: StoryObj = desktopWindow(
  `window=app&scenario=windows&requests=0&${routeAt({ screen: "settings", section: "overview" })}`,
);

/** The site isn't there (offline): This computer's sections alone, with the line that says so. */
export const OverviewWithoutTheSite: StoryObj = settings("overview", "&site=0");

export const Folders: StoryObj = settings("folders", "", { covers: ["settings/folders"] });

export const Server: StoryObj = {
  ...settings("server", "", { covers: ["settings/server"] }),
  tags: ["long-text"],
};

export const ServerReachOn: StoryObj = settings("server", "&reach=1");

export const ServerFailing: StoryObj = settings("server", "&phase=failing");

export const ServerBackupFailed: StoryObj = settings("server", "&backup=failed");

export const Activity: StoryObj = settings("activity", "", { covers: ["settings/activity"] });

export const AppSettings: StoryObj = settings("app", "", { covers: ["settings/app"] });

/** Each section to its end: what the window shows below the fold. */
const toEnd = { play: async () => scrollToEnd() };

/** Who uses this Mac, its phones, and how it keeps running. */
export const OverviewEnd: StoryObj = settings("overview", "", {
  ...toEnd,
  covers: ["essential/powerRestart", "essential/autoLogin"],
});

export const FoldersEnd: StoryObj = settings("folders", "", toEnd);

export const ServerEnd: StoryObj = settings("server", "", toEnd);

export const ActivityEnd: StoryObj = settings("activity", "", toEnd);

export const AppSettingsEnd: StoryObj = settings("app", "", toEnd);

/** Adding a Claude Code account: the CLI's sign-in open in the browser, waiting. */
export const AccountSigningIn: StoryObj = settings("folders", "", {
  play: async () => {
    const [add] = await within(document.body).findAllByRole("button", { name: words().prefs.accounts.add });
    add?.click();
    await within(document.body).findByRole("dialog", { name: words().prefs.accounts.signInClaude });
  },
});

/** App settings › Updates, the app's own update. */
const updates = (options: WindowOptions) =>
  desktopWindow(
    `window=app&scenario=here&mac=ready&requests=0&${routeAt({ screen: "settings", section: "app", focus: "updates" })}`,
    { answers: { "/api/desktop/latest": NEW_RELEASE }, ...options },
  );

/** Check now found a newer version. */
export const UpdateAvailable: StoryObj = updates({ play: () => press(words().prefs.updates.checkNow) });

/** Update and reopen, downloading: its progress and Cancel. */
export const UpdateDownloading: StoryObj = updates({
  setup: (host) => {
    // Held at 40%: the fake's own download ends in a second and a half.
    const heard = new Set<(got: number, total: number | null) => void>();
    host.onUpdateProgress = (cb) => {
      heard.add(cb);
      return () => heard.delete(cb);
    };
    host.installUpdate = () => {
      for (const cb of heard) cb(19_200_000, 48_000_000);
      return new Promise(() => {});
    };
  },
  play: async () => {
    await press(words().prefs.updates.checkNow);
    await press(words().prefs.updates.install);
  },
});

/** An update that couldn't install itself: the download and the steps by hand. */
export const UpdateByHand: StoryObj = updates({
  play: async () => {
    await press(words().prefs.updates.checkNow);
    await press(words().prefs.updates.install);
  },
});

/** agentes.chat no longer runs here; its data is kept. */
export const ServerNotRunHere: StoryObj = settings("server", "&run=0");

/** People reach it through the person's own address, which no longer leads here. */
export const ServerAddressDown: StoryObj = settings("server", "&reach=1&way=address&health=address");
