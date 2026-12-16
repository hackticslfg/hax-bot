import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { decideNiftyEvent, verifyNiftySignature, type NiftyBinding } from "../src/nifty-events";

const secret = "s3cret";
const sign = (t: number, body: string) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

const binding = (over: Partial<NiftyBinding> = {}): NiftyBinding => ({
  agentId: "agent-1",
  agentHandle: "hax",
  niftyMemberId: "seat-1",
  niftyEmail: "agent+hax@hacktics.com",
  isDefaultFallback: false,
  allowedProjectIds: ["proj-1"],
  ...over,
});

const payload = (over: Record<string, unknown> = {}) => ({
  event: "messageCreate",
  projectId: "proj-1",
  triggeredBy: { source: "human", teamMemberId: "human-1" },
  message: { id: "msg-1", text: "@hax check this", mentions: [{ teamMemberId: "seat-1" }] },
  ...over,
});

describe("verifyNiftySignature", () => {
  const body = '{"a":1}';
  test("accepts a fresh signature", () => {
    expect(verifyNiftySignature(secret, body, sign(1000, body), 1000)).toBe(true);
  });
  test("refuses one older than the window", () => {
    expect(verifyNiftySignature(secret, body, sign(1000, body), 1301)).toBe(false);
  });
  test("refuses a tampered body", () => {
    expect(verifyNiftySignature(secret, '{"a":2}', sign(1000, body), 1000)).toBe(false);
  });
  test("refuses no header at all", () => {
    expect(verifyNiftySignature(secret, body, null, 1000)).toBe(false);
  });
});

describe("decideNiftyEvent", () => {
  const decide = (p: Record<string, unknown>, over: Partial<NiftyBinding> = {}, handled = false) =>
    decideNiftyEvent({ event: "messageCreate", payload: p, bindings: [binding(over)], handled });

  test("wakes the mentioned seat", () => {
    expect(decide(payload())).toMatchObject({ action: "wake", agentId: "agent-1", projectId: "proj-1" });
  });
  test("default deny: an empty allowlist drops every project", () => {
    expect(decide(payload(), { allowedProjectIds: [] })).toEqual({ action: "drop", reason: "project_not_allowed" });
  });
  test("drops a project that is not allowlisted", () => {
    expect(decide(payload({ projectId: "proj-2" }))).toEqual({ action: "drop", reason: "project_not_allowed" });
  });
  test("drops anything not triggered by a human", () => {
    const p = payload({ triggeredBy: { source: "api", teamMemberId: "human-1" } });
    expect(decide(p)).toEqual({ action: "drop", reason: "not_human" });
  });
  test("drops a bound bot seat, so agents never answer each other", () => {
    const p = payload({ triggeredBy: { source: "human", teamMemberId: "seat-1" } });
    expect(decide(p)).toEqual({ action: "drop", reason: "bot_seat" });
  });
  test("drops a message with both taskId and parentMessageId (oneOf)", () => {
    const p = payload({ message: { id: "m", taskId: "t", parentMessageId: "p", mentions: [{ teamMemberId: "seat-1" }] } });
    expect(decide(p)).toEqual({ action: "drop", reason: "not_a_mention" });
  });
  test("a replayed message is a duplicate, not a second wake", () => {
    expect(decide(payload(), {}, true)).toEqual({ action: "drop", reason: "duplicate" });
  });
  test("falls back to the shared seat when no agent seat is mentioned", () => {
    const p = payload({ message: { id: "msg-1", text: "hi", mentions: [] } });
    expect(decideNiftyEvent({
      event: "messageCreate",
      payload: p,
      bindings: [binding({ isDefaultFallback: true, niftyMemberId: "bot-1", niftyEmail: "bot@hacktics.com" })],
      handled: false,
    })).toMatchObject({ action: "wake", memberId: "bot-1" });
  });
});
