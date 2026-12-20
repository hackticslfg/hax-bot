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
  const eventId = str(payload.event_id);
  const clientId = str(payload.client_id);
  const integration = str(payload.integration);
  if (
    !eventId ||
    eventId.length > 200 ||
    !clientId ||
    clientId.length > 200 ||
    !integration ||
    integration.length > 100
  )
    return null;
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
  | { action: "drop"; reason: "bad_payload" | "unknown_client" | "duplicate" | "stale" | "missing_agent" }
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

/** The one board task failing integrations are added to; a person closes it. */
export const DIGEST_TITLE = "TraceLever failing integrations";

/** `X-TraceLever-Signature`, the same `t=,v1=` contract as Nifty's, per-environment secret (spec §1). */
export function verifyTraceLeverSignature(
  secret: string,
  rawBody: Uint8Array,
  header: string | null,
  nowS?: number,
): boolean {
  return verifyTimestampedSignature(secret, rawBody, header, undefined, nowS);
}
