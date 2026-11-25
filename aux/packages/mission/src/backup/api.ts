// /mission/api/backup routes (spec 013 HTTP shapes): GET status + next_run, POST run (one click).
import type http from "node:http";
import type { BackupSchedule } from "./schedule.ts";

export interface BackupDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  schedule?: BackupSchedule;
  [port: string]: unknown;
}

function send(res: http.ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Answers its routes and returns true, false for any other path. */
export async function handleBackup(deps: BackupDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname;
  if (p !== "/mission/api/backup" && p !== "/mission/api/backup/run") return false;
  if (!deps.call) {
    send(res, 503, { ok: false, error: "E_UNAVAILABLE" });
    return true;
  }
  try {
    if (p === "/mission/api/backup") {
      if (req.method !== "GET") {
        send(res, 405, { ok: false, error: "method not allowed" });
        return true;
      }
      const status = (await deps.call("backup.status", {})) as Record<string, unknown>;
      const next_run = deps.schedule ? deps.schedule.nextRun() : null;
      send(res, 200, { ...status, next_run });
    } else {
      if (req.method !== "POST") {
        send(res, 405, { ok: false, error: "method not allowed" });
        return true;
      }
      const result = deps.schedule
        ? await deps.schedule.runNow()
        : await deps.call("backup.run", {});
      send(res, 200, result);
    }
  } catch (e) {
    send(res, 500, { ok: false, error: String((e as Error).message ?? e) });
  }
  return true;
}
