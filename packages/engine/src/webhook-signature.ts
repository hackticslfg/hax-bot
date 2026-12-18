import { createHmac, timingSafeEqual } from "node:crypto";

/** A signature older than this is a replay (Nifty, TraceLever). */
export const SIGNATURE_WINDOW_S = 300;

/**
 * `t=<unix>,v1=<hex HMAC-SHA256 over "\${t}.\${rawBody}">`: Nifty's wire contract, and TraceLever's (spec §1).
 * One implementation for both receivers.
 */
export function verifyTimestampedSignature(
  secret: string,
  rawBody: Uint8Array,
  header: string | null,
  windowS: number = SIGNATURE_WINDOW_S,
  nowS: number = Math.floor(Date.now() / 1000),
): boolean {
  const match = /^t=(\d+),[ \t]*v1=([0-9a-f]{64})$/i.exec(header ?? "");
  const [, timestamp, signature] = match ?? [];
  if (!secret || match?.[0] !== header || !timestamp || !signature) return false;
  const t = Number(timestamp);
  if (!Number.isSafeInteger(t) || Math.abs(nowS - t) > windowS) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
