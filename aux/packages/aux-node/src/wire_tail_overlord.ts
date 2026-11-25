// Overlord wiring of the spec 013 tail (tasks.md 'HTTP shapes'; T182): rules API, traces and metrics fed by the
// missions ledger cursor, OTLP push, backup schedule, update rollout. Reached from missions.ts startMissions next to
// wireTrustOverlord; missions.ts calls feed() for every event of its two ledger cursors and chains http() into its own.
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { createDrafts, handleRules } from "../../mission/src/rules/index.ts";
import { createPusher, createSpans, handleTraces, type LedgerEventLike, type Pusher } from "../../mission/src/traces/index.ts";
import { createRollout, handleUpdates } from "../../mission/src/updates/index.ts";
import { createBackupSchedule, handleBackup, type BackupSchedule } from "../../mission/src/backup/index.ts";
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

  let schedule: BackupSchedule | undefined;
  if (config.backup.schedule) {
    try {
      schedule = createBackupSchedule({ call, schedule: config.backup.schedule, now: () => new Date(), setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; } });
      schedule.start();
    } catch (err) { if ((err as { code?: string }).code !== "E_UNAVAILABLE") onError(err); } // T185 stub answers E_UNAVAILABLE until it lands
  }

  const rulesDeps = { call, drafts, fleetStatus: deps.fleetStatus };
  const tracesDeps = { call, spans, fleetStatus: deps.fleetStatus, versionsOf };
  const updatesDeps = { call, rollout };
  const backupDeps = { call };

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
      if (p.startsWith("/mission/api/backup")) { // backup handler not available (T185 stub): answer, never fall through to a 404
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "E_UNAVAILABLE" }));
        return true;
      }
      return false;
    },
  });
  return out as TailOverlordHandle;
}
