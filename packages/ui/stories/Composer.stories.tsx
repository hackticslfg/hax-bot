import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import {
  Composer,
  type ComposerAddLabels,
  ComposerFile,
  type ComposerFormatLabels,
  type ComposerProps,
  ComposerStart,
} from "../src/components/Composer";

const FORMAT: ComposerFormatLabels = {
  toolbar: "Formatting",
  bold: "Bold",
  italic: "Italic",
  strike: "Strikethrough",
  code: "Code",
  codeBlock: "Code block",
  link: "Link",
  bulletList: "Bulleted list",
  numberedList: "Numbered list",
  quote: "Quote",
  linkText: "text",
};
const EMOJI = {
  button: "Emoji",
  dialog: "Emojis",
  search: "Search emoji",
  noResults: "No emoji found",
  recent: "Recently used",
  results: "Results",
  categories: {
    smileys: "Smileys",
    people: "People",
    nature: "Nature",
    food: "Food and drink",
    activities: "Activities",
    travel: "Travel",
    objects: "Objects",
    symbols: "Symbols",
  },
};
const ADD: ComposerAddLabels = {
  button: "Add",
  tip: "Attach, emoji, agent or command",
  mention: "Call an agent",
};
const PEOPLE = [
  { key: "agent:ada", insert: "ada", label: "Ada", description: "@ada · Agent · Research", group: "In this channel" },
  {
    key: "agent:atlas",
    insert: "atlas",
    label: "Atlas",
    description: "@atlas · Agent · Ops",
    group: "In this channel",
  },
  {
    key: "user:walter",
    insert: "walter",
    label: "Walter",
    description: "@walter · Person",
    group: "In the workspace",
    note: "not in the channel",
  },
];

// A controlled box holding its own text: what is typed stays, as in the app.
function Box(props: ComposerProps) {
  const [value, setValue] = useState(props.value);
  return <Composer {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: "Kit/Chat/Composer",
  component: Composer,
  subcomponents: { ComposerFile, ComposerStart },
  parameters: { layout: "padded" },
  render: (args) => <Box {...args} />,
  args: {
    value: "",
    onChange: fn(),
    onSend: fn(),
    label: "Message to #acme-ops",
    sendLabel: "Send",
    sendText: "Send ↵",
    placeholder: "Message #acme-ops",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 560, maxWidth: "100%", minHeight: 360 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

// By label, not role: the box is a combobox only when mentions, commands, links or channels are set.
const field = (root: HTMLElement) => within(root).getByLabelText("Message to #acme-ops") as HTMLTextAreaElement;

export const Empty: Story = {};
/** Before its conversation exists (a file's comments with none yet): the composer drawn, one press starts it. */
export const Start: Story = {
  render: () => <ComposerStart placeholder="Write about the picture…" onStart={fn()} />,
};
export const WithText: Story = {
  name: "With text",
  args: { value: "Deploy tomorrow at 9, Atlas will watch the rollout." },
};
export const WithAddMenuButton: Story = {
  name: "With add button",
  args: {
    add: ADD,
    emoji: EMOJI,
    onFiles: fn(),
    attachLabel: "Attach file",
    mentions: { listLabel: "People and agents", search: () => PEOPLE },
  },
};
export const Disabled: Story = { args: { disabled: true, value: "Locked for now" } };
export const SendBlocked: Story = {
  name: "Send blocked",
  args: { value: "Waiting for the upload", sendBlocked: true },
};
export const Working: Story = {
  args: { working: { stopLabel: "Stop Ada", stopText: "Stop Ada · Esc", onStop: fn() } },
};
export const AgentBusy: Story = { name: "Agent busy", args: { value: "Also check the invoices", agentBusy: true } };
export const WithPills: Story = {
  name: "With pills",
  args: { pills: <span className="ac-chip">Talking to Ada</span> },
};
export const WithHeader: Story = {
  name: "With header (reply)",
  args: {
    header: (
      <span>
        Replying to <strong>João</strong>: “Can we move the review to Friday?”
      </span>
    ),
  },
};
export const WithNotice: Story = {
  name: "With notice",
  args: {
    value: "A very long draft that goes past the limit",
    sendBlocked: true,
    notice: <span>This message is too long to send as text. Send it as a file instead.</span>,
  },
};
export const Attachments: Story = {
  args: {
    canSendEmpty: true,
    attachments: (
      <>
        <ComposerFile
          name="report-q3.pdf"
          detail="1.2 MB"
          status="done"
          removeLabel="Remove report-q3.pdf"
          onRemove={fn()}
        />
        <ComposerFile
          name="notes.txt"
          statusLabel="uploading…"
          status="uploading"
          progress={0.4}
          removeLabel="Remove notes.txt"
          onRemove={fn()}
        />
        <ComposerFile
          name="budget.xlsx"
          statusLabel="not sent"
          status="failed"
          removeLabel="Remove budget.xlsx"
          onRemove={fn()}
        />
        <ComposerFile name="uploading-no-progress.png" status="uploading" removeLabel="Remove" onRemove={fn()} />
      </>
    ),
  },
};
export const LongAttachmentName: Story = {
  name: "Long attachment name",
  args: {
    canSendEmpty: true,
    attachments: (
      <ComposerFile
        name="acme-quarterly-planning-review-walter-joao-ada-atlas-lodi-final-final-v12.pdf"
        detail="48.3 MB"
        status="done"
        removeLabel="Remove file"
        onRemove={fn()}
      />
    ),
  },
};
export const LongText: Story = {
  name: "Long text",
  args: {
    value:
      "Here is the full plan for the quarter. First, Ada gathers every open question from the Acme workspace and groups them by owner. Then Atlas drafts the answers, Lodi reviews them with Walter and João, and we post the summary before Friday. If anything is blocked, say so in this thread and we will re-plan on Monday morning together.\n\nSecond paragraph to make the box grow taller than its first lines.",
  },
};
export const UnbreakableText: Story = {
  name: "Unbreakable text",
  args: {
    value:
      "walter.joao.ada.atlas.lodi.acme.quarterly.planning.notes.final.v12@example.com/very/long/path/that/never/breaks",
  },
};
export const Narrow: Story = {
  args: {
    value: "A phone-width box with some text in it",
    add: ADD,
    emoji: EMOJI,
    onFiles: fn(),
    attachLabel: "Attach file",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 340, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};
export const MentionsOpen: Story = {
  name: "Mentions open",
  args: { mentions: { listLabel: "People and agents", search: (q) => PEOPLE.filter((p) => p.insert.startsWith(q)) } },
  play: async ({ canvasElement }) => {
    await userEvent.type(field(canvasElement), "Hi @a");
    await expect(await within(document.body).findByRole("listbox", { name: "People and agents" })).toBeVisible();
  },
};
export const CommandsOpen: Story = {
  name: "Commands open",
  args: {
    commands: {
      listLabel: "Commands",
      list: [
        { key: "report", label: "/report", description: "Ada builds a document" },
        { key: "plan", label: "/plan", description: "Atlas drafts a plan" },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    await userEvent.type(field(canvasElement), "/");
    await expect(await within(document.body).findByRole("listbox", { name: "Commands" })).toBeVisible();
  },
};
export const ChannelsOpen: Story = {
  name: "Channels open",
  args: {
    channels: {
      listLabel: "Channels",
      search: (q) => [{ key: "ops", insert: "acme-ops", label: "#acme-ops" }].filter((c) => c.insert.startsWith(q)),
    },
  },
  play: async ({ canvasElement }) => {
    await userEvent.type(field(canvasElement), "See #a");
    await expect(await within(document.body).findByRole("listbox", { name: "Channels" })).toBeVisible();
  },
};
export const AddMenuOpen: Story = {
  name: "Add menu open",
  args: {
    add: ADD,
    emoji: EMOJI,
    onFiles: fn(),
    attachLabel: "Attach file",
    mentions: { listLabel: "People and agents", search: () => PEOPLE },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Add" }));
    await expect(await within(document.body).findByRole("menu")).toBeVisible();
  },
};
export const FormatBarOpen: Story = {
  name: "Format bar open",
  args: { value: "Deploy tomorrow", format: FORMAT },
  play: async ({ canvasElement }) => {
    const box = field(canvasElement);
    box.focus();
    box.setSelectionRange(0, 6);
    // A bare setSelectionRange does not reach the box's onSelect in headless Chrome; React's key up check does.
    await userEvent.keyboard("{Shift}");
    await expect(await within(canvasElement).findByRole("toolbar", { name: "Formatting" })).toBeVisible();
  },
};
