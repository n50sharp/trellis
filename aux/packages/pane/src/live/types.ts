// A10 live loop shared types (docs/spec/05-design.md 10.1, 10.4; specs/008-app-control-slice design decision 6).
// The live loop talks to the core only through these small interfaces, so tests run against a fake core and a
// fake CDP, and the controller (T093) / serve wiring (T096) plug in the real core API client.

/** The subset of CdpClient / CdpSession the live loop uses. */
export interface CdpLike {
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>;
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void;
}

/**
 * live.publish header as aux sends it (10.1 without realm, epoch, sender, seq, sig). Extra fields (the 10.2
 * frame fields) ride in the same header next to the common ones.
 */
export interface LivePublishHeader {
  v: 1;
  kind: "live.frame" | "live.overlay" | "live.withheld";
  origin: "aux";
  pane_id: string;
  ts: string;
  corr_id: null;
  body_type: "image/jpeg" | "application/json";
  body_len: number;
  body_sha256: string;
  [extra: string]: unknown;
}

export interface LivePublishResult { dropped: boolean }

/** Core live.publish (HTTP POST). Resolves when the core has taken the message (or dropped it). */
export interface LiveCore {
  publish(header: LivePublishHeader, body: Uint8Array): Promise<LivePublishResult>;
}

/** One core-verified delivery from live.subscribe (core/internal/live Message). */
export interface LiveMessage {
  subject?: string;
  from?: string;
  header: { kind: string; pane_id?: string; origin?: string; seq?: number; corr_id?: string | null; [k: string]: unknown };
  /** Raw body: bytes, base64 (Go []byte in JSON), or an already parsed JSON value. */
  body?: Uint8Array | string | unknown;
}

/** live.subscribe: deliver core-verified messages of the given kinds until the returned function is called. */
export interface LiveSubscriber {
  subscribe(kinds: string[], onMessage: (m: LiveMessage) => void): () => void;
}

/** Injectable time source so tests never sleep. */
export interface Clock {
  now(): number; // wall clock, ms since epoch
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Decodes a live.subscribe body into a JSON value (bytes, base64 string, JSON text or a parsed object). */
export function decodeJsonBody(body: LiveMessage["body"]): unknown {
  if (body instanceof Uint8Array) return JSON.parse(Buffer.from(body).toString("utf8"));
  if (typeof body === "string") {
    const t = body.trim();
    if (t.startsWith("{") || t.startsWith("[")) return JSON.parse(t);
    return JSON.parse(Buffer.from(body, "base64").toString("utf8"));
  }
  return body;
}

/** Parses a timestamp given as epoch ms or an ISO string; NaN when absent or invalid. */
export function parseTime(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : Number.NaN;
  if (typeof v === "string" && v !== "") return Date.parse(v);
  return Number.NaN;
}
