import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { meWithRole } from "../../test/fake-api";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Work/Routines",
  parameters: { covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx"] } },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/routines`;
const page = () => within(document.body);

/** Scheduled, event-driven and paused routines in one list. */
export const List: StoryObj = screen(path);

/**
 * A member whose roles give no extra rights, on routines others made: no New routine, and each row read only (no
 * switch, no Run now), as the server says with `canManage`.
 */
export const MemberWithoutExtraRights: StoryObj = screen(path, {
  state: (s) => {
    meWithRole(s, []);
    return s;
  },
  prepare: (api) => {
    const list = api.routines.list;
    api.routines.list = async (orgId) => (await list(orgId)).map((r) => ({ ...r, canManage: false }));
  },
});

export const NewRoutineDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New routine" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A row opened: its details, with the Runs tab beside them. */
export const RoutineDetails: StoryObj = screen(path, {
  play: async () => {
    const row = await page().findByText("Weekly summary", {}, { timeout: 5000 });
    await userEvent.click(row);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});
