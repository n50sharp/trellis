// /mission/api/backup routes (spec 013 HTTP shapes). Filled by T185.
import type http from "node:http";

export interface BackupDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  [port: string]: unknown;
}

/** Answers its routes and returns true, false for any other path. STUB(T185) */
export async function handleBackup(_deps: BackupDeps, _req: http.IncomingMessage, _res: http.ServerResponse): Promise<boolean> {
  return false;
}
