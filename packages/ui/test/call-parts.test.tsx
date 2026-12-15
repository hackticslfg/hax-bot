import { describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { fireEvent, render, within } from "@testing-library/react";
import { Avatar, CallControls, CallTile } from "../src";

const words = {
  mute: "Mute",
  cameraOff: "Turn off camera",
  share: "Share your screen",
  captions: "Captions",
  invite: "Invite an agent",
  leave: "Leave",
};
const noop = () => {};

describe("CallControls", () => {
  test("each toggle keeps its words and says its state with aria-pressed", () => {
    let mutes = 0;
    const { container } = render(
      <CallControls
        words={words}
        muted
        onMute={() => mutes++}
        cameraOff={false}
        onCamera={noop}
        captions
        onCaptions={noop}
        onLeave={noop}
      />,
    );
    const bar = within(container);
    const mute = bar.getByRole("button", { name: "Mute" });
    expect(mute.getAttribute("aria-pressed")).toBe("true");
    expect(bar.getByRole("button", { name: "Turn off camera" }).getAttribute("aria-pressed")).toBe("false");
    expect(bar.getByRole("button", { name: "Captions" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(mute);
    expect(mutes).toBe(1);
  });

  test("every icon-only control names itself in the kit's tip (its title)", () => {
    const { container } = render(
      <CallControls
        words={words}
        muted={false}
        onMute={noop}
        cameraOff
        onCamera={noop}
        sharing={false}
        onShare={noop}
        captions={false}
        onCaptions={noop}
        onInvite={noop}
        onLeave={noop}
      />,
    );
    for (const name of [words.mute, words.cameraOff, words.share, words.captions])
      expect(within(container).getByRole("button", { name }).getAttribute("title")).toBe(name);
  });

  test("what the call can't do has no button", () => {
    const { container } = render(<CallControls words={words} muted={false} onMute={noop} onLeave={noop} />);
    const names = within(container)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Mute", "Leave"]);
  });

  test("leaving: every control waits", () => {
    const { container } = render(
      <CallControls words={words} muted={false} onMute={noop} onInvite={noop} onLeave={noop} leaving />,
    );
    for (const b of within(container).getAllByRole("button")) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  test("a bar's controls (sm): icons only, each named in its tip, what comes after leave in the same row", () => {
    const { container } = render(
      <CallControls
        words={words}
        muted={false}
        onMute={noop}
        onInvite={noop}
        onLeave={noop}
        size="sm"
        end={<button type="button">Open</button>}
      />,
    );
    const row = container.querySelector(".ac-call-controls--sm > .ac-call-controls__row");
    for (const name of ["Mute", "Invite an agent", "Leave", "Open"])
      expect(row?.contains(within(container).getByRole("button", { name }))).toBe(true);
    expect(container.querySelector(".ac-btn__label")).toBeNull();
    expect(within(container).getByRole("button", { name: "Leave" }).getAttribute("title")).toBe("Leave");
  });
});

describe("Avatar in a call", () => {
  test("speaking marks the face itself, and only while it speaks", () => {
    const { container } = render(
      <>
        <Avatar name="Walter" speaking />
        <Avatar kind="agent" name="Ada" speaking={false} />
      </>,
    );
    const [walter, ada] = [...container.querySelectorAll<HTMLElement>(".ac-avatar")];
    expect(walter?.dataset.speaking).toBe("");
    expect(ada?.dataset.speaking).toBeUndefined();
  });
});

describe("CallTile", () => {
  const face = <Avatar name="Maya Demo" size="fill" />;

  test("the muted mark carries its why as its name and tip", () => {
    const why = "Voice time for this month is used up.";
    const { container } = render(<CallTile name="Ada" face={face} muted={why} />);
    const mark = within(container).getByRole("img", { name: why });
    expect(mark.getAttribute("title")).toBe(why);
  });

  test("a long name keeps the whole of itself in its tip", () => {
    const name = "Maximiliana Wolfeschlegelsteinhausenberger";
    const { container } = render(<CallTile name={name} face={face} />);
    expect(container.querySelector(".ac-call-tile__name")?.getAttribute("title")).toBe(name);
  });

  test("thinking: the chip leads with the kit's pixel loader, other chips have none", () => {
    const thinking = render(<CallTile name="Ada" face={face} state="thinking" chip="Thinking" />);
    expect(thinking.container.querySelector(".ac-call-tile__chip > .ac-pixspin")).not.toBeNull();
    const joining = render(<CallTile name="Ada" face={face} state="joining" chip="Ada will join in a moment" />);
    expect(joining.container.querySelector(".ac-pixspin")).toBeNull();
  });

  test("a camera covers the face; speaking and the agent's state show on the tile", () => {
    const { container } = render(
      <CallTile name="Ada" face={face} video={<canvas />} speaking state="joining" chip="Ada will join in a moment" />,
    );
    const tile = container.firstElementChild as HTMLElement;
    expect(tile.dataset.state).toBe("joining");
    expect(tile.hasAttribute("data-speaking")).toBe(true);
    expect(tile.querySelector(".ac-call-tile__face")).toBeNull();
    expect(tile.textContent).toContain("Ada will join in a moment");
  });
});
