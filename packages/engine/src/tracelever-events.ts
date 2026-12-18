import { verifyTimestampedSignature } from "./webhook-signature";

export type TraceLeverState = "failing" | "ok";

/** Spec §1: the emitter's payload. `state` is the verified state, never a raw probe result. */
export interface TraceLeverEvent {
  eventId: string;
  clientId: string;
  clientName: string;
  integration: string;
  state: TraceLeverState;
  firstSeenAt: string | null;
  lastOkAt: string | null;
  error: string | null;
  evidenceRef: string | null;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The payload as an event, or null when it isn't one: the sender is a program, so nothing is thrown at it. */
export function parseTraceLeverEvent(payload: Record<string, unknown>): TraceLeverEvent | null {
  const state = str(payload.state);
  if (state !== "failing" && state !== "ok") return null;
  const eventId = str(payload.event_id).slice(0, 200);
  const clientId = str(payload.client_id).slice(0, 200);
  const integration = str(payload.integration).slice(0, 100);
  if (!eventId || !clientId || !integration) return null;
  return {
    eventId,
    clientId,
    clientName: str(payload.client_name).slice(0, 200),
    integration,
    state,
    firstSeenAt: str(payload.first_seen_at) || null,
    lastOkAt: str(payload.last_ok_at) || null,
    error: str(payload.error).slice(0, 1000) || null,
    evidenceRef: str(payload.evidence_ref) || null,
  };
}

export type TraceLeverDecision =
  | { action: "drop"; reason: "bad_payload" | "unknown_client" | "duplicate" }
  | { action: "failing"; key: string; event: TraceLeverEvent }
  | { action: "recovered"; key: string; event: TraceLeverEvent };

/**
 * What a verified TraceLever event does (spec §2–§3). Pure: the caller persists the `event_id`, ensures the one
 * rolling digest issue and posts.
 * - delivery is at-least-once, so the duplicate is decided by the `event_id` insert, not here.
 * - a client id that isn't configured is dropped, whatever its size.
 * - key = `client_id:integration`: one open item per key, reused while open.
 * - only `failing` and `ok` exist: `not_connected` / `pending` / `unavailable` never reach here (they are not
 *   state changes), so no state gate beyond the parse.
 */
export function decideTraceLeverEvent(input: {
  event: TraceLeverEvent | null;
  configuredClients: readonly string[];
}): TraceLeverDecision {
  const { event, configuredClients } = input;
  if (!event) return { action: "drop", reason: "bad_payload" };
  if (!configuredClients.includes(event.clientId)) return { action: "drop", reason: "unknown_client" };
  const key = `${event.clientId}:${event.integration}`;
  return event.state === "failing" ? { action: "failing", key, event } : { action: "recovered", key, event };
}

/** The one board task failing integrations are added to; a person closes it (POA-42 §3). */
export const DIGEST_TITLE = "TraceLever failing integrations";

/**
 * What the handler needs from the workspace: one method per side effect, so the order of the writes is testable
 * without a database. `record` is the idempotency store (the unique `event_id`), the rest are the digest task.
 */
export interface TraceLeverPort {
  /** Writes the event once; false when this `event_id` was already there (at-least-once delivery, §2). */
  record(event: TraceLeverEvent): Promise<boolean>;
  /** The one open digest task, or null. Never creates one (§3, §4). */
  openDigest(): Promise<string | null>;
  /** Makes the digest task on the first failure and returns it, or null when the workspace has no seat (§3). */
  createDigest(): Promise<string | null>;
  /** One entry on the digest task: the failing integration, or `recovered <time>`. */
  comment(issueId: string, body: string): Promise<void>;
  /** Announces a failure at once in #tracelever-ops (§3). */
  announce(body: string): Promise<void>;
}

/**
 * A verified TraceLever event end to end (POA-42 §3-§5), in the order the spec requires: the client allowlist and
 * the payload are checked before any write, the duplicate is the insert itself, and `ok` only ever comments.
 */
export async function runTraceLeverEvent(
  port: TraceLeverPort,
  payload: Record<string, unknown>,
  configured: readonly string[],
): Promise<TraceLeverDecision> {
  const event = parseTraceLeverEvent(payload);
  const decision = decideTraceLeverEvent({ event, configuredClients: configured });
  if (decision.action === "drop") return decision;
  if (!(await port.record(decision.event))) return { action: "drop", reason: "duplicate" };

  if (decision.action === "recovered") {
    const open = await port.openDigest();
    if (!open) return decision;
    await port.comment(open, "recovered " + (decision.event.lastOkAt ?? new Date().toISOString()));
    return decision;
  }

  const issueId = (await port.openDigest()) ?? (await port.createDigest());
  if (!issueId) return decision;
  const failing = decision.event;
  await port.comment(
    issueId,
    "- `" +
      failing.clientId +
      "/" +
      failing.integration +
      "` failing" +
      (failing.error ? ": " + failing.error : "") +
      " (event " +
      failing.eventId +
      ")",
  );
  await port.announce(
    "TraceLever: " +
      (failing.clientName || failing.clientId) +
      " — " +
      failing.integration +
      ' failing. Added to "' +
      DIGEST_TITLE +
      '".',
  );
  return decision;
}

/** `X-TraceLever-Signature`, the same `t=,v1=` contract as Nifty's, per-environment secret (spec §1). */
export function verifyTraceLeverSignature(
  secret: string,
  rawBody: string,
  header: string | null,
  nowS?: number,
): boolean {
  return verifyTimestampedSignature(secret, rawBody, header, undefined, nowS);
}
