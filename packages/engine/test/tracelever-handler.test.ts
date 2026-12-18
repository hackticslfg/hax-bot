import { describe, expect, it } from "bun:test";
import { DIGEST_TITLE, runTraceLeverEvent, type TraceLeverPort } from "../src/tracelever-events";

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
const CONFIGURED = ["c1"];

/** A workspace in memory: the digest task is created once and the same id is reused while it is open. */
function fakePort(opts: { seen?: string[]; open?: boolean; seat?: boolean } = {}) {
  const calls: string[] = [];
  const comments: { issueId: string; body: string }[] = [];
  const seen = new Set(opts.seen ?? []);
  let issued = 0;
  let open: string | null = opts.open ? "task-0" : null;
  const port: TraceLeverPort = {
    async record(e) {
      calls.push("record");
      if (seen.has(e.eventId)) return false;
      seen.add(e.eventId);
      return true;
    },
    async openDigest() {
      calls.push("openDigest");
      return opts.seat === false ? null : open;
    },
    async createDigest() {
      calls.push("createDigest");
      if (opts.seat === false) return null;
      open = "task-" + ++issued;
      return open;
    },
    async comment(issueId, body) {
      calls.push("comment");
      comments.push({ issueId, body });
    },
    async announce() {
      calls.push("announce");
    },
  };
  return { port, calls, comments, open: () => open };
}

describe("runTraceLeverEvent", () => {
  it("drops a client that is not configured before any write (§5)", async () => {
    const f = fakePort();
    const d = await runTraceLeverEvent(f.port, event({ client_id: "c9" }), CONFIGURED);
    expect(d).toEqual({ action: "drop", reason: "unknown_client" });
    expect(f.calls).toEqual([]);
  });

  it("drops a payload with no event_id before any write", async () => {
    const f = fakePort();
    const d = await runTraceLeverEvent(
      f.port,
      { client_id: "c1", integration: "google_ads", state: "failing" },
      CONFIGURED,
    );
    expect(d.action).toBe("drop");
    expect(f.calls).toEqual([]);
  });

  it("records a failing event, makes the one digest task, comments and announces", async () => {
    const f = fakePort();
    const d = await runTraceLeverEvent(f.port, event(), CONFIGURED);
    expect(d.action).toBe("failing");
    expect(f.calls).toEqual(["record", "openDigest", "createDigest", "comment", "announce"]);
    expect(f.comments[0]?.body).toContain("c1/google_ads");
    expect(f.comments[0]?.issueId).toBe("task-1");
    expect(DIGEST_TITLE).toBe("TraceLever failing integrations");
  });

  it("drops a redelivered event_id without touching the task (§2)", async () => {
    const f = fakePort({ seen: ["e1"] });
    const d = await runTraceLeverEvent(f.port, event(), CONFIGURED);
    expect(d).toEqual({ action: "drop", reason: "duplicate" });
    expect(f.calls).toEqual(["record"]);
  });

  it("reuses one task for the same client and integration (§3)", async () => {
    const f = fakePort();
    await runTraceLeverEvent(f.port, event(), CONFIGURED);
    await runTraceLeverEvent(f.port, event({ event_id: "e2" }), CONFIGURED);
    expect(f.calls.filter((c) => c === "createDigest")).toHaveLength(1);
    expect(f.comments).toHaveLength(2);
    expect(new Set(f.comments.map((c) => c.issueId)).size).toBe(1);
  });

  it("comments recovered on the same task and reuses it on the next failure (§4)", async () => {
    const f = fakePort();
    await runTraceLeverEvent(f.port, event(), CONFIGURED);
    const ok = await runTraceLeverEvent(f.port, event({ event_id: "e2", state: "ok" }), CONFIGURED);
    expect(ok.action).toBe("recovered");
    expect(f.comments[1]?.body).toStartWith("recovered ");
    expect(f.comments[1]?.issueId).toBe(f.comments[0]?.issueId);
    const again = await runTraceLeverEvent(f.port, event({ event_id: "e3" }), CONFIGURED);
    expect(again.action).toBe("failing");
    expect(f.comments[2]?.issueId).toBe(f.comments[0]?.issueId);
    expect(f.calls.filter((c) => c === "createDigest")).toHaveLength(1);
  });

  it("ok with no open task creates nothing and comments nothing", async () => {
    const f = fakePort();
    const d = await runTraceLeverEvent(f.port, event({ state: "ok" }), CONFIGURED);
    expect(d.action).toBe("recovered");
    expect(f.calls).toEqual(["record", "openDigest"]);
    expect(f.comments).toEqual([]);
  });

  it("a workspace with no hax seat records the event and stops", async () => {
    const f = fakePort({ seat: false });
    const d = await runTraceLeverEvent(f.port, event(), CONFIGURED);
    expect(d.action).toBe("failing");
    expect(f.comments).toEqual([]);
  });
});
