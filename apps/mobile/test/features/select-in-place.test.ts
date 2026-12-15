import { describe, expect, test } from "bun:test";
import { createSelecting, selectableText } from "../../src/features/chat/selecting";

describe("Select text, in place", () => {
  test("one message at a time per screen, and what is selected in it", () => {
    const store = createSelecting();
    let changes = 0;
    const stop = store.subscribe(() => changes++);
    store.start("m1");
    expect(store.get()).toEqual({ id: "m1", picked: "" });
    store.pick("m1", "a passage");
    expect(store.get()?.picked).toBe("a passage");
    // Another message's selection (a row left behind) changes nothing; the same words again draw nothing.
    store.pick("m2", "other words");
    store.pick("m1", "a passage");
    expect(store.get()).toEqual({ id: "m1", picked: "a passage" });
    store.start("m2");
    expect(store.get()).toEqual({ id: "m2", picked: "" });
    // A row of the earlier message leaving (its field's blur) doesn't end the one open now.
    store.end("m1");
    expect(store.get()?.id).toBe("m2");
    store.end();
    expect(store.get()).toBeNull();
    stop();
    expect(changes).toBe(4);
  });

  test("the words as they read: blocks apart, list marks kept, no markdown marks", () => {
    expect(selectableText("Hi **Ana**, see [the plan](https://example.com).\n\n- one\n- two")).toBe(
      "Hi Ana, see the plan.\n\n• one\n• two",
    );
    expect(selectableText("1. first\n2. second")).toBe("1. first\n2. second");
    expect(selectableText("## Title\nWords under it")).toBe("Title\n\nWords under it");
    expect(selectableText("```\nconst a = 1;\n```")).toBe("const a = 1;");
    expect(selectableText("   ")).toBe("");
  });
});
