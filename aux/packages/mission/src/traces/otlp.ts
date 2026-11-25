// OTLP/JSON export (spec 013). Filled by T173.
import type { Span } from "./spans.ts";

/** STUB(T173) */
export function toOtlpJson(_spans: Span[]): unknown {
  throw Object.assign(new Error("E_UNAVAILABLE: toOtlpJson (T173)"), { code: "E_UNAVAILABLE" });
}

export interface Pusher {
  start(): void;
  stop(): void;
}

/** STUB(T173) */
export function createPusher(_opts: { endpoint: string; post: (url: string, body: unknown) => Promise<void>; every_s: number }): Pusher {
  throw Object.assign(new Error("E_UNAVAILABLE: createPusher (T173)"), { code: "E_UNAVAILABLE" });
}
