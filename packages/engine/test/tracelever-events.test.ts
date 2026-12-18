import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { decideTraceLeverEvent, parseTraceLeverEvent, verifyTraceLeverSignature } from "../src/tracelever-events";

const SECRET = "tl_test_secret";
const body = JSON.stringify({ event_id: "e1", client_id: "c1", integration: "google_ads", state: "failing" });
const sign = (t: number, raw = body) => `t=${t},v1=${createHmac("sha256", SECRET).update(`${t}.${raw}`).digest("hex")}`;

const event = (over: Record<string, unknown> = {}) => ({
  event_id: "e1",
  client_id: "c1",
  client_name: "Client One",
  integration: "google_ads",
  state: "failing",
  first_seen_at: "2026-12-17T08:00:00Z",
  last_ok_at: "2026-12-16T08:00:00Z",
  error: "invalid_grant",
  evidence_ref: "data_health:2026-12-17",
  ...over,
});

const now = 1_767_000_000;

describe("X-TraceLever-Signature", () => {
  it("accepts a fresh valid signature", () => {
    expect(verifyTraceLeverSignature(SECRET, Buffer.from(body), sign(now), now)).toBe(true);
  });
  it("rejects a bad signature", () => {
    expect(verifyTraceLeverSignature(SECRET, Buffer.from(body), `t=${now},v1=deadbeef`, now)).toBe(false);
  });
  it("rejects malformed signatures before comparing bytes", () => {
    for (const header of [`${sign(now)}=junk`, `${sign(now)},t=0`, sign(now).replace("v1=", "v1=g")]) {
      expect(verifyTraceLeverSignature(SECRET, Buffer.from(body), header, now)).toBe(false);
    }
  });
  it("rejects a stale timestamp (replay)", () => {
    expect(verifyTraceLeverSignature(SECRET, Buffer.from(body), sign(now - 301), now)).toBe(false);
  });
  it("rejects the signature of another body", () => {
    expect(verifyTraceLeverSignature(SECRET, Buffer.from("{}"), sign(now), now)).toBe(false);
  });
});

describe("decideTraceLeverEvent", () => {
  const parse = (p: Record<string, unknown>) => parseTraceLeverEvent(p);

  it("fires on a verified failing integration of a configured client", () => {
    const d = decideTraceLeverEvent({ event: parse(event()), configuredClients: ["c1"] });
    expect(d).toMatchObject({ action: "failing", key: "c1:google_ads" });
  });
  it("does not decide duplicates here: the event_id insert does (delivery is at-least-once)", () => {
    const a = decideTraceLeverEvent({ event: parse(event()), configuredClients: ["c1"] });
    const b = decideTraceLeverEvent({ event: parse(event()), configuredClients: ["c1"] });
    expect(a).toMatchObject({ action: "failing", key: "c1:google_ads" });
    expect(b).toMatchObject({ action: "failing", key: "c1:google_ads" });
  });
  it("drops a client that isn't configured", () => {
    const d = decideTraceLeverEvent({ event: parse(event()), configuredClients: ["other"] });
    expect(d).toEqual({ action: "drop", reason: "unknown_client" });
  });
  it("keeps one key for the same client+integration", () => {
    const a = decideTraceLeverEvent({ event: parse(event()), configuredClients: ["c1"] });
    const b = decideTraceLeverEvent({
      event: parse(event({ event_id: "e2" })),
      configuredClients: ["c1"],
    });
    expect(a.action === "failing" && b.action === "failing" && a.key === b.key).toBe(true);
  });
  it("failing -> ok -> failing: recovery, then the same key again", () => {
    const f1 = decideTraceLeverEvent({ event: parse(event()), configuredClients: ["c1"] });
    const ok = decideTraceLeverEvent({
      event: parse(event({ event_id: "e2", state: "ok" })),
      configuredClients: ["c1"],
    });
    const f2 = decideTraceLeverEvent({
      event: parse(event({ event_id: "e3" })),
      configuredClients: ["c1"],
    });
    expect(ok).toMatchObject({ action: "recovered", key: "c1:google_ads" });
    expect(f1).toMatchObject({ action: "failing", key: "c1:google_ads" });
    expect(f2).toMatchObject({ action: "failing", key: "c1:google_ads" });
  });
  it("drops a body that isn't an event", () => {
    expect(parse({ state: "pending" })).toBeNull();
    expect(decideTraceLeverEvent({ event: null, configuredClients: ["c1"] })).toEqual({
      action: "drop",
      reason: "bad_payload",
    });
  });
});
