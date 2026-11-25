// /mission/api/updates routes (spec 013 HTTP shapes). Filled by T176.
import type http from "node:http";

export interface UpdatesDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  [port: string]: unknown;
}

/** Answers its routes and returns true, false for any other path. STUB(T176) */
export async function handleUpdates(_deps: UpdatesDeps, _req: http.IncomingMessage, _res: http.ServerResponse): Promise<boolean> {
  return false;
}
