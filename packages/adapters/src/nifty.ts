import { createHmac, timingSafeEqual } from "node:crypto";
import { WEBHOOK_TOLERANCE_SECONDS } from "./standard-webhooks";

/**
 * Nifty's public REST API (v3, https://developers.niftypm.com), with plain fetch: the few calls a bot member needs.
 * The token is the bot member's own (a personal access token, `Authorization: Bearer`), so whatever it posts is
 * authored by the bot, never by the person who connected it.
 */
export const NIFTY_API_URL = "https://openapi.niftypm.com/api/v3";

/** The events the bot's webhook listens to: Nifty models every task comment as a message. */
export const NIFTY_EVENTS = ["message.created"] as const;

export class NiftyApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`Nifty answered ${status} to ${path}`);
  }
}

export interface NiftyMember {
  id: string;
  name: string;
}

export interface NiftyTask {
  id: string;
  name: string;
  description: string | null;
}

export interface NiftyClient {
  /** `GET /members/me`: the member the token belongs to. */
  me(): Promise<NiftyMember>;
  /** `GET /tasks/{id}`. */
  task(id: string): Promise<NiftyTask>;
  /** `POST /messages` with `taskId`: a comment on the task, as the token's member. Returns the message id. */
  comment(taskId: string, text: string, idempotencyKey: string): Promise<string>;
  /** `POST /webhooks`: the signing secret comes back once, here. */
  createWebhook(name: string, url: string): Promise<{ id: string; secret: string }>;
  /** `DELETE /webhooks/{id}`; a 404 (already gone) is fine. */
  deleteWebhook(id: string): Promise<void>;
}

const TIMEOUT_MS = 10_000;

export function createNiftyClient(token: string, fetcher: typeof fetch = fetch, baseUrl = NIFTY_API_URL): NiftyClient {
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetcher(`${baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new NiftyApiError(res.status, path);
    }
    return res.status === 204 ? {} : ((await res.json()) as Record<string, unknown>);
  }
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    async me() {
      const r = await call("GET", "/members/me");
      return { id: str(r.id), name: str(r.name) };
    },
    async task(id) {
      const r = await call("GET", `/tasks/${encodeURIComponent(id)}`);
      return {
        id: str(r.id),
        name: str(r.name),
        description: typeof r.description === "string" ? r.description : null,
      };
    },
    async comment(taskId, text, idempotencyKey) {
      // `Idempotency-Key` is documented for creating webhooks; that messages honor it too is an assumption, and
      // the outbox retries only after a failure, so a duplicate needs a lost answer on top.
      const r = await call("POST", "/messages", { taskId, text }, { "idempotency-key": idempotencyKey });
      return str(r.id);
    },
    async createWebhook(name, url) {
      const r = await call("POST", "/webhooks", { name, url, events: NIFTY_EVENTS });
      return { id: str(r.id), secret: str(r.secret) };
    },
    async deleteWebhook(id) {
      try {
        await call("DELETE", `/webhooks/${encodeURIComponent(id)}`);
      } catch (error) {
        if (!(error instanceof NiftyApiError && error.status === 404)) throw error;
      }
    },
  };
}

/** `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`, within 5 minutes of `nowMs` (Nifty's docs). */
export function signNiftyWebhook(secret: string, rawBody: string, nowMs = Date.now()) {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")}`;
}

/** Whether `X-Webhook-Signature` signs these exact bytes with the webhook's secret. */
export function verifyNiftySignature(secret: string, header: string | null, rawBody: string, nowMs = Date.now()) {
  if (!secret || !header) return false;
  const parts = new Map(
    header.split(",").map((p) => {
      const eq = p.indexOf("=");
      return [p.slice(0, eq).trim(), p.slice(eq + 1).trim()] as const;
    }),
  );
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1") ?? "";
  if (!Number.isInteger(t) || Math.abs(nowMs / 1000 - t) > WEBHOOK_TOLERANCE_SECONDS || !/^[0-9a-f]{64}$/i.test(v1)) {
    return false;
  }
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return timingSafeEqual(expected, Buffer.from(v1, "hex"));
}
