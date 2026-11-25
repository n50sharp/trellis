// /mission/api/rules routes (spec 013 HTTP shapes). Filled by T172.
import type http from "node:http";

export interface RulesDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  [port: string]: unknown;
}

/** Answers its routes and returns true, false for any other path. STUB(T172) */
export async function handleRules(_deps: RulesDeps, _req: http.IncomingMessage, _res: http.ServerResponse): Promise<boolean> {
  return false;
}
