import { expect, test } from "bun:test";
import { CHAT_LIST_STYLES, chatPrefsOf } from "../src";

test("the sidebar's list style is kept when known, dropped when not", () => {
  expect(CHAT_LIST_STYLES).toEqual(["detailed", "compact"]);
  expect(chatPrefsOf({ listStyle: "compact", textSize: "lg" })).toEqual({ listStyle: "compact", textSize: "lg" });
  expect(chatPrefsOf({ listStyle: "huge" })).toEqual({});
});
