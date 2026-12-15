import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ENG_ID, ORG_ID, screen } from "../app";
import { onPage, rightClick } from "../plays";

// In the desktop app a right click anywhere opens the app's own menu; a browser keeps its own there.
const meta = {
  title: "Desktop/Web app/Context menu",
  tags: ["fixed-size"],
  parameters: {
    covers: { route: "/org/$orgId/c/$channelId", desktop: ["components/DesktopMenus.tsx#ContextMenuHost"] },
  },
} satisfies Meta;
export default meta;

/** A right click on the title bar: back, forward and reload (and search, at a workspace's address in the app). */
export const OnThePage: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  desktop: {},
  play: async () => {
    await rightClick(await onPage(".titlebar"));
    await expect(
      await within(document.body).findByRole("menuitem", { name: "Reload" }, { timeout: 5000 }),
    ).toBeVisible();
  },
});
OnThePage.name = "Right click on the page";
