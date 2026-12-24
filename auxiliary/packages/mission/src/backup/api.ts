// /mission/api/backup routes (spec 013 HTTP shapes): GET status + next_run, POST run (one click).
import type http from "node:http";
import type { BackupSchedule } from "./schedule.ts";
import { sendJson } from "../http.ts";

/** The last `backup_run` of one machine, as the Overlord saw it (its own ledger or the minion's replicated one). */
export interface BackupMachineLast {
  at: string;
  ok: boolean;
  backup_id: string;
  role: string;
  target: string;
  files: number;
  bytes: number;
  integrity: string;
  error?: string;
}

/** One row of the per-machine list; `last` is null for a machine that has not backed up yet. */
export interface BackupMachine {
  node_id: string;
  last: BackupMachineLast | null;
}

export interface BackupDeps {
  /** core call port (fleet-wide, injected by the wire file) */
  call?: (method: string, params?: unknown) => Promise<unknown>;
  schedule?: BackupSchedule;
  /** one row per machine (bk1b); the Overlord's wire file reads it from the backup_run events it imports */
  machines?: () => BackupMachine[];
  [port: string]: unknown;
}

/** Answers its routes and returns true, false for any other path. */
export async function handleBackup(deps: BackupDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname;
  if (p !== "/mission/api/backup" && p !== "/mission/api/backup/run") return false;
  if (!deps.call) {
    sendJson(res, 503, { ok: false, error: "E_UNAVAILABLE" });
    return true;
  }
  try {
    if (p === "/mission/api/backup") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return true;
      }
      const status = (await deps.call("backup.status", {})) as Record<string, unknown>;
      const next_run = deps.schedule ? deps.schedule.nextRun() : null;
      sendJson(res, 200, { ...status, next_run, machines: deps.machines ? deps.machines() : [] });
    } else {
      if (req.method !== "POST") {
        sendJson(res, 405, { ok: false, error: "method not allowed" });
        return true;
      }
      const result = deps.schedule
        ? await deps.schedule.runNow()
        : await deps.call("backup.run", {});
      sendJson(res, 200, result);
    }
  } catch (e) {
    sendJson(res, 500, { ok: false, error: String((e as Error).message ?? e) });
  }
  return true;
}
