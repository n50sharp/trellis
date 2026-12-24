// Overlord wiring of the spec 013 tail (tasks.md 'HTTP shapes'): rules API, traces and metrics fed by the
// missions ledger cursor, OTLP push, backup schedule, update rollout. Reached from missions.ts startMissions next to
// wireTrustOverlord; missions.ts calls feed() for every event of its two ledger cursors and chains http() into its own.
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { createDrafts, handleRules } from "../../mission/src/rules/index.ts";
import { createPusher, createSpans, handleTraces, type LedgerEventLike, type Pusher } from "../../mission/src/traces/index.ts";
import { createRollout, handleUpdates } from "../../mission/src/updates/index.ts";
import { createBackupSchedule, handleBackup, type BackupMachine, type BackupSchedule } from "../../mission/src/backup/index.ts";
import type { TailConfig } from "./config.ts";
import type { FleetCorePort } from "./fleet.ts";
import type { Disposer } from "./wire_trust_minion.ts";

export interface TailOverlordDeps {
  port: FleetCorePort;
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; [k: string]: unknown }>) => Promise<unknown>;
  /** The mission web service (missions.web). */
  router: unknown;
  /** The replicated ledger reader. */
  ledger: unknown;
  /** fleet.status through the core port. */
  fleetStatus: () => Promise<unknown>;
  config: TailConfig;
  onError: (err: unknown) => void;
  /** aux state dir (rules drafts live here); a temp dir without one. */
  stateDir?: string;
  /** test seam for the backup schedule's clock and timers */
  backupClock?: BackupClock;
  /** test seam for the OTLP POST */
  post?: (url: string, body: unknown) => Promise<void>;
}

export interface TailOverlordHandle extends Disposer {
  /** Every event of the ledger cursors (local and imported) goes here. */
  feed(ev: LedgerEventLike): void;
  /** The tail routes; true when one answered. */
  http(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
}

const VERSION_REFRESH_MS = 30_000;

export interface BackupClock {
  now: () => Date;
  setTimer: (fn: () => void, ms: number) => unknown;
}

const realClock: BackupClock = { now: () => new Date(), setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; } };

/**
 * The daily backup schedule of this machine (bk1b): the Overlord and every minion run the same one, so a machine saves itself with
 * its own core's backup.run. aux.toml `[backup]` target and keep go to backup.run; `schedule = "off"` arms no timer.
 */
export function startBackupSchedule(deps: { call: (method: string, params?: unknown) => Promise<unknown>; config: TailConfig["backup"]; onError: (err: unknown) => void; clock?: BackupClock }): BackupSchedule | undefined {
  const { config, onError } = deps;
  const clock = deps.clock ?? realClock;
  try {
    const schedule = createBackupSchedule({ call: deps.call, schedule: config.schedule, target: config.target, keep: config.keep, now: clock.now, setTimer: clock.setTimer });
    schedule.start();
    return schedule;
  } catch (err) {
    if ((err as { code?: string }).code !== "E_UNAVAILABLE") onError(err); // T185 stub answers E_UNAVAILABLE until it lands
    return undefined;
  }
}

export function wireTailOverlord(deps: TailOverlordDeps): TailOverlordHandle {
  const { port, config, onError } = deps;
  const call = (method: string, params?: unknown): Promise<unknown> => port.call(method, params);
  const stateDir = deps.stateDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "trellis-tail-"));
  const drafts = createDrafts({ dir: path.join(stateDir, "rules"), now: () => new Date() });
  fs.mkdirSync(path.join(stateDir, "rules"), { recursive: true });

  // versionsOf is sync: keep a cache of node -> versions from fleet.status, refreshed on a timer.
  const versions = new Map<string, { core: string; aux: string }>();
  let self = "";
  const refresh = async (): Promise<void> => {
    try {
      const h = (await call("core.hello", {})) as Record<string, any> | undefined;
      if (h && typeof h["node_id"] === "string") {
        self = h["node_id"];
        versions.set(self, { core: String(h["core_version"] ?? ""), aux: String(h["aux_version"] ?? "") });
      }
    } catch { /* no hello */ }
    try {
      const st = ((await deps.fleetStatus()) ?? {}) as Record<string, any>;
      for (const h of st["health"] ?? []) {
        const id = h.node_id ?? h.node;
        if (id) versions.set(id, { core: String(h.info?.core_version ?? ""), aux: String(h.info?.aux_version ?? "") });
      }
      for (const n of st["nodes"] ?? []) {
        if (n.node_id && !versions.has(n.node_id)) versions.set(n.node_id, { core: String(n.core_version ?? ""), aux: String(n.aux_version ?? "") });
      }
    } catch (err) { onError(err); }
  };
  void refresh();
  const refreshTimer = setInterval(() => void refresh(), VERSION_REFRESH_MS);
  refreshTimer.unref?.();
  const versionsOf = (node: string) => versions.get(node) ?? { core: "", aux: "" };

  const spans = createSpans({ versionsOf, keepH: config.telemetry.keep_h });
  let pusher: Pusher | undefined;
  if (config.telemetry.otlp_endpoint) {
    pusher = createPusher({
      endpoint: config.telemetry.otlp_endpoint,
      every_s: 30,
      spans,
      onError,
      post: deps.post ?? (async (url, body) => {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (!r.ok) throw new Error(`otlp push ${r.status}`);
      }),
    });
    pusher.start();
  }

  const rollout = createRollout({
    call,
    append: (kind, payload) => deps.append([{ kind, payload: payload as Record<string, unknown> }]),
    releasesDir: config.updates.dir,
    drainS: config.updates.drain_s,
    now: () => new Date(),
  });

  const schedule = startBackupSchedule({ call, config: config.backup, onError, ...(deps.backupClock ? { clock: deps.backupClock } : {}) });

  // bk1b: the last backup_run of every machine, from the events this Overlord already reads (its own ledger and the minions' replicated ones)
  const lastBackup = new Map<string, NonNullable<BackupMachine["last"]>>();
  const backupMachines = (): BackupMachine[] => {
    const ids = new Set<string>([...versions.keys(), ...lastBackup.keys()]);
    return [...ids].sort().map((node_id) => ({ node_id, last: lastBackup.get(node_id) ?? null }));
  };

  const rulesDeps = { call, drafts, fleetStatus: deps.fleetStatus };
  const tracesDeps = { call, spans, fleetStatus: deps.fleetStatus, versionsOf };
  const updatesDeps = { call, rollout };
  const backupDeps = { call, machines: backupMachines, ...(schedule ? { schedule } : {}) };

  const noteBackup = (ev: LedgerEventLike): void => {
    const p = ev.payload ?? {};
    const node = ev.node_id || self || "local";
    const old = lastBackup.get(node);
    if (old && old.at > ev.ts) return; // an older event read late never replaces a newer backup
    lastBackup.set(node, {
      at: ev.ts, ok: p["ok"] === true, backup_id: String(p["backup_id"] ?? ""), role: String(p["role"] ?? ""), target: String(p["target"] ?? ""),
      files: Number(p["files"] ?? 0), bytes: Number(p["bytes"] ?? 0), integrity: String(p["integrity"] ?? ""),
      ...(typeof p["error"] === "string" && p["error"] ? { error: p["error"] } : {}),
    });
  };

  const dispose: Disposer = async () => {
    clearInterval(refreshTimer);
    pusher?.stop();
    schedule?.stop();
  };
  const out = Object.assign(dispose, {
    feed(ev: LedgerEventLike) {
      try {
        if (ev.kind === "update_result" && ev.payload) rollout.feed(ev.payload as never);
        spans.project({ ...ev, node_id: ev.node_id || self || "local" });
        if (ev.kind === "backup_run" && ev.payload) noteBackup(ev);
      } catch (err) { onError(err); }
    },
    async http(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
      const p = new URL(req.url ?? "/", "http://x").pathname;
      if (!p.startsWith("/mission/api/")) return false;
      if (
        (await handleRules(rulesDeps, req, res)) ||
        (await handleTraces(tracesDeps, req, res)) ||
        (await handleUpdates(updatesDeps, req, res)) ||
        (await handleBackup(backupDeps, req, res))
      ) return true;
      return false;
    },
  });
  return out as TailOverlordHandle;
}
