import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";
import { ATLAS_ID, ENG_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen } from "../plays";

const meta = {
  title: "Web/Work/Approval menu",
  parameters: {
    covers: {
      route: "/org/$orgId/notifications",
      files: ["components/ApprovalItem.tsx", "components/ApprovalsLevelDialog.tsx"],
    },
  },
} satisfies Meta;
export default meta;

/** Atlas's deploy request, open beside the inbox's list. */
const APPROVAL = `/org/${ORG_ID}/notifications?approval=ap-deploy`;
const page = () => within(document.body);
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const state = (s: FakeState) => {
  s.notifications = [
    notification({
      id: "n-ap",
      kind: "approval",
      waiting: true,
      actors: [{ type: "agent", id: ATLAS_ID }],
      source: { approvalId: "ap-deploy", channelId: ENG_ID },
      latest: { title: "Run deploy workflow", text: "The 500 errors came back after release 2.14." },
      createdAt: ago(5),
      updatedAt: ago(5),
    }),
  ];
  return s;
};

/** The ⋯ beside the open request's Refuse and Approve. */
const openMore = async () => {
  const read = await waitFor(
    () => {
      const open = document.querySelector<HTMLElement>(".ib-read:not(.ib-read--none)");
      // The list keeps an empty pane beside it until an item opens.
      if (!open) throw new Error("no request open yet");
      return open;
    },
    { timeout: 5000 },
  );
  await userEvent.click(await within(read).findByRole("button", { name: "More options" }, { timeout: 5000 }));
  return page().findByRole("menu", {}, { timeout: 5000 });
};

/** Approve always and Change when it asks, under a waiting request's ⋯. */
export const RequestMenu: StoryObj = screen(APPROVAL, {
  state,
  play: async () => {
    await openMore();
  },
});

/** Change when it asks, from the request: the agent's three levels. */
export const ChangeWhenItAsks: StoryObj = screen(APPROVAL, {
  state,
  play: async () => {
    const menu = await openMore();
    await userEvent.click(within(menu).getByRole("menuitem", { name: /^Change when it asks/ }));
    await dialogOpen();
  },
});
