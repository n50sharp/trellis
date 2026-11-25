// /mission/api/traces, /traces/otlp and /metrics routes (spec 013 HTTP shapes). Filled by T173.
import type http from "node:http";

export interface TracesDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  [port: string]: unknown;
}

/** Answers its routes and returns true, false for any other path. STUB(T173) */
export async function handleTraces(_deps: TracesDeps, _req: http.IncomingMessage, _res: http.ServerResponse): Promise<boolean> {
  return false;
}
