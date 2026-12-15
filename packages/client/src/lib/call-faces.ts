/**
 * Agents' faces in a call (ADR 0297): the voice service sends small events (topic `face`) and captions (topic
 * `captions`) as data packets from each agent's participant; each device draws the faces itself. This file reads the
 * packets, keeps each agent's face state, and turns "look at that person" into a direction in this device's layout.
 */

export type FaceEvent =
  | { k: "gaze"; to: string | null }
  | { k: "nod"; amp: number }
  | { k: "speak"; p: "pre" | "start" | "end" }
  | { k: "expr"; e: "happy"; ms: number };

export interface Caption {
  id: string;
  /** `u:<userId>` or `a:<agentId>`. */
  speaker: string;
  text: string;
  final: boolean;
  lang: string | null;
}

export const FACE_TOPIC = "face";
export const CAPTIONS_TOPIC = "captions";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function parseFaceEvent(raw: unknown): FaceEvent | null {
  if (!isObj(raw)) return null;
  switch (raw.k) {
    case "gaze":
      return raw.to === null || typeof raw.to === "string" ? { k: "gaze", to: raw.to } : null;
    case "nod":
      return typeof raw.amp === "number" && Number.isFinite(raw.amp) ? { k: "nod", amp: clamp(raw.amp, 0, 0.3) } : null;
    case "speak":
      return raw.p === "pre" || raw.p === "start" || raw.p === "end" ? { k: "speak", p: raw.p } : null;
    case "expr":
      return raw.e === "happy" && typeof raw.ms === "number"
        ? { k: "expr", e: "happy", ms: clamp(raw.ms, 0, 5000) }
        : null;
    default:
      return null;
  }
}

export function parseCaption(raw: unknown): Caption | null {
  if (!isObj(raw)) return null;
  const { id, speaker, text, final, lang } = raw;
  if (typeof id !== "string" || typeof speaker !== "string" || typeof text !== "string") return null;
  return {
    id,
    speaker,
    text: text.slice(0, 2000),
    final: final === true,
    lang: typeof lang === "string" ? lang : null,
  };
}

/** A data packet's bytes as JSON (null when not JSON). */
export function packetJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

export interface FaceState {
  /** Whom it looks at (an identity), null when away. */
  gaze: string | null;
  /** Grows on each nod: a face plays one nod per new value. */
  nodKey: number;
  nodAmp: number;
  /** `pre`: about to speak (inhales, looks at whom it answers). */
  speak: "pre" | "start" | null;
  /** A short happy face until this time (ms). */
  happyUntil: number;
}

export const FACE_IDLE: FaceState = { gaze: null, nodKey: 0, nodAmp: 0, speak: null, happyUntil: 0 };

export function applyFaceEvent(state: FaceState, event: FaceEvent, now: number): FaceState {
  switch (event.k) {
    case "gaze":
      return { ...state, gaze: event.to };
    case "nod":
      return { ...state, nodKey: state.nodKey + 1, nodAmp: event.amp };
    case "speak":
      return { ...state, speak: event.p === "end" ? null : event.p };
    case "expr":
      return { ...state, happyUntil: now + event.ms };
  }
}

/** Where a tile sits on screen (any unit, the same for all). */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The look of a face in `from` toward the tile `to`: a unit-ish `[dx, dy]` in -1..1 (the avatar's `gaze`). The viewer
 * (`"me"`) is looked at straight out (`[0, 0]`); null (nobody, or a tile not on screen) is no gaze.
 */
export function gazeToward(from: Box, to: Box | "me" | null): [number, number] | null {
  if (to === "me") return [0, 0];
  if (!to) return null;
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  const len = Math.hypot(dx, dy);
  if (len < 1) return [0, 0];
  return [Number((dx / len).toFixed(3)), Number((dy / len).toFixed(3))];
}

/** Root mean square of 8-bit time-domain samples (an `AnalyserNode`'s bytes), 0..1. */
export function rmsOfBytes(samples: Uint8Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const b of samples) {
    const v = (b - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 3);
}
