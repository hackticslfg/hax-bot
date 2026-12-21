import { createHmac, timingSafeEqual } from "node:crypto";

/** A signature older than this is a replay (Nifty, TraceLever). */
export const SIGNATURE_WINDOW_S = 300;

/**
 * `t=<unix>,v1=<hex HMAC-SHA256 over "\${t}.\${rawBody}">`: Nifty's wire contract, and TraceLever's (spec §1).
 * One implementation for both receivers.
 */
export function verifyTimestampedSignature(
  secret: string,
  rawBody: string,
  header: string | null,
  windowS: number = SIGNATURE_WINDOW_S,
  nowS: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  const parts = new Map<string, string>();
  for (const kv of header.split(",")) {
    const eq = kv.indexOf("=");
    if (eq === -1) continue;
    parts.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
  }
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1");
  if (!Number.isFinite(t) || !v1 || Math.abs(nowS - t) > windowS) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(v1);
  return a.length === b.length && timingSafeEqual(a, b);
}
