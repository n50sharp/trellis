// trellis-aux memory service: state dir, node.db, ledger projection loop, memory / history bus handlers, memory.list.
// Specification references:
// - docs/spec/03-architecture.md A5 (memory service) and ADR-004 (node.db is a rebuildable projection of the ledger)
// - docs/spec/05-design.md 3.4 (node.db tables)
// - schema/v1/aux-api.json transport.aux_state (state dir, memory_config), bus memory.recall, memory.remember,
//   history.search, history.grep, history.expand; methods memory.list
// - docs/spec/01-prd.md E03-S01, E03-S03, E03-S04 (aux side), E08-S04, E10-S06 (scan on memory.remember)
// - specs/004-m1-agent-remembers/plan.md "How the pieces talk" (ledger first, then index; projection by polling)

import fs from "node:fs";
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import type { CoreClient, JsonRpcPeer, LedgerEvent } from "@trellis/aux-sdk";
import {
  BuiltinProvider,
  selectEmbedder,
  historyExpand,
  historyGrep,
  historySearch,
  listItems,
  openNodeDb,
  Projector,
  ProviderRegistry,
  remember,
} from "@trellis/memory";
import type { AppendFn, NodeDb, ReadFn, Scope, ScanFn, Sensitivity, SyncResult } from "@trellis/memory";
import { scanText } from "@trellis/skills";
import { registerProjection, type SchedulerProjection, type SyncResult as SchedulerSyncResult } from "../../scheduler/src/index.ts";

import { validateAgentName, type EmbedderMode } from "./config.ts";

export const DEFAULT_LINUX_AUX_STATE = "/var/lib/trellis/aux/state";
export const DEFAULT_POLL_MS = 1000;
export const NODE_DB = "node.db";

export type MemLog = (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;

/** transport.aux_state: env TRELLIS_AUX_STATE, else the per-OS default. */
export function resolveAuxStateDir(override?: string): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;
  const fromEnv = process.env.TRELLIS_AUX_STATE?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform === "win32") {
    const programData = process.env.ProgramData?.trim() || "C:\\ProgramData";
    return path.join(programData, "Trellis", "aux", "state");
  }
  return DEFAULT_LINUX_AUX_STATE;
}

/**
 * Create the state dir owner-only (0700 on Linux; on Windows the installer sets the DACL to trellis-svc,
 * Administrators and SYSTEM) and prove it is writable. Throws an Error naming the dir when it is not.
 */
export function ensureStateDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      const st = fs.statSync(dir);
      if (typeof process.getuid === "function" && st.uid === process.getuid() && (st.mode & 0o077) !== 0) {
        fs.chmodSync(dir, 0o700);
      }
    }
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, "ok", { mode: 0o600 });
    fs.rmSync(probe, { force: true });
  } catch (err: unknown) {
    const e = new Error(`aux state dir ${dir} is not writable: ${err instanceof Error ? err.message : String(err)}`);
    (e as NodeJS.ErrnoException).code = (err as NodeJS.ErrnoException)?.code;
    throw e;
  }
}

export function coreReadFn(core: CoreClient): ReadFn {
  return async (fromSeq, limit) => (await core.ledgerRead({ from_seq: fromSeq, limit })).events;
}

export function coreAppendFn(core: CoreClient): AppendFn {
  return (events) => core.ledgerAppend(events);
}

export interface MemoryServiceOptions {
  stateDir: string;
  embedder: EmbedderMode;
  read: ReadFn;
  append: AppendFn;
  scan?: ScanFn;
  log?: MemLog;
  /** Poll interval while isActive() is true (default 1 s). */
  pollMs?: number;
  /** Poll only while this returns true (agents running); default always. */
  isActive?: () => boolean;
  /** Clock for validity and recency (tests pin it). */
  now?: () => number;
}

// ---- param validation (E_BAD_REQUEST) ----

const SCOPES = new Set(["node", "project", "fleet"]);
const SENS = new Set(["public", "internal", "secret"]);

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

function obj(params: unknown, method: string): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) throw bad(`${method}: params must be a JSON object`);
  return params as Record<string, unknown>;
}

function reqStr(p: Record<string, unknown>, key: string, method: string): string {
  const v = p[key];
  if (typeof v !== "string" || v.trim() === "") throw bad(`${method}: ${key} must be a non-empty string`);
  return v;
}

function optStr(p: Record<string, unknown>, key: string, method: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw bad(`${method}: ${key} must be a string`);
  return v === "" ? undefined : v;
}

function optInt(p: Record<string, unknown>, key: string, method: string, max: number): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max) throw bad(`${method}: ${key} must be an integer in 1..${max}`);
  return v;
}

function optBool(p: Record<string, unknown>, key: string, method: string): boolean | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw bad(`${method}: ${key} must be a boolean`);
  return v;
}

function optStrArray(p: Record<string, unknown>, key: string, method: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw bad(`${method}: ${key} must be an array of strings`);
  return v as string[];
}

function optScope(p: Record<string, unknown>, key: string, method: string): Scope | undefined {
  const v = optStr(p, key, method);
  if (v !== undefined && !SCOPES.has(v)) throw bad(`${method}: ${key} must be node, project or fleet`);
  return v as Scope | undefined;
}

/** Only errors.json codes leave aux: unknown failures become E_INTERNAL. */
function wireError(err: unknown): CoreError {
  if (err instanceof CoreError) return err;
  return new CoreError({ code: "E_INTERNAL", message: err instanceof Error ? err.message : String(err) });
}

export interface RecallWireHit {
  ref: string;
  text: string;
  provider: string;
  score: number;
  scope: Scope;
  sensitivity: Sensitivity;
  valid_from: string;
  valid_to?: string;
  source_event_ids: string[];
}

export class MemoryService {
  readonly db: NodeDb;
  readonly stateDir: string;
  readonly projector: Projector;
  readonly schedulerProjection: SchedulerProjection;
  readonly registry: ProviderRegistry;
  readonly #opts: MemoryServiceOptions;
  readonly #log: MemLog;
  #pageCache: Array<{ fromSeq: number; limit: number; events: LedgerEvent[] }> | null = null;
  #timer: NodeJS.Timeout | null = null;
  #closed = false;
  #kickPending = false;
  #kickAgain = false;
  #inFlight: Promise<unknown> = Promise.resolve();

  private constructor(db: NodeDb, opts: MemoryServiceOptions) {
    this.db = db;
    this.stateDir = opts.stateDir;
    this.#opts = opts;
    this.#log = opts.log ?? (() => {});
    const sharedRead: ReadFn = async (fromSeq, limit) => {
      if (this.#pageCache !== null) {
        const hit = this.#pageCache.find((p) => p.fromSeq === fromSeq && p.limit === limit);
        if (hit) return hit.events;
      }
      const res = await opts.read(fromSeq, limit);
      const events = Array.isArray(res) ? res : (res?.events ?? []);
      if (this.#pageCache !== null && this.#pageCache.length < 16) {
        this.#pageCache.push({ fromSeq, limit, events });
      }
      return events;
    };
    this.projector = new Projector({ db, read: sharedRead });
    this.schedulerProjection = registerProjection(db, { read: sharedRead });
    const builtin = new BuiltinProvider({
      db,
      append: opts.append,
      scan: opts.scan ?? scanText,
      ...(opts.now !== undefined ? { now: opts.now } : {}),
    });
    this.registry = new ProviderRegistry({
      onError: (id: string, err: unknown) =>
        this.#log("warn", "memory provider failed", { provider: id, error: err instanceof Error ? err.message : String(err) }),
    });
    this.registry.register(builtin, { primary: true });
  }

  /** Open node.db in the state dir and catch up with the ledger once (logs counts). */
  static async open(opts: MemoryServiceOptions): Promise<MemoryService> {
    ensureStateDir(opts.stateDir);
    const db = openNodeDb(path.join(opts.stateDir, NODE_DB), { vectors: opts.embedder !== "off" });
    const svc = new MemoryService(db, opts);
    try {
      if (opts.embedder !== "off") {
        // B2: "minilm" loads the real model and falls back to hash with a warning; setting an embedder starts the
        // one-time background re-index of existing memories (EmbeddingManager generations).
        const sel = await selectEmbedder(opts.embedder, { stateDir: opts.stateDir, log: (level, msg, f) => svc.#log(level, msg, f) });
        if (sel.embedder) db.embeddings.setEmbedder(sel.embedder);
      }
      const t0 = Date.now();
      const before = db.cursor();
      svc.#pageCache = [];
      let res: SyncResult;
      let schedRes: SchedulerSyncResult;
      try {
        res = await svc.projector.sync();
        await db.embeddings.whenIdle();
        schedRes = await svc.schedulerProjection.sync();
      } finally {
        svc.#pageCache = null;
      }
      const st = db.status();
      svc.#log("info", "memory projection caught up", {
        state_dir: opts.stateDir,
        embedder: opts.embedder,
        vectors: st.vectors.enabled,
        ...(st.vectors.reason !== undefined ? { vectors_reason: st.vectors.reason } : {}),
        from_cursor: before,
        applied: res.applied,
        cursor: res.cursor,
        items: svc.#count("memory_items"),
        chunks: svc.#count("chunks"),
        cron_applied: schedRes.applied,
        cron_cursor: schedRes.cursor,
        cron_jobs: svc.#count("cron_jobs"),
        cron_runs: svc.#count("cron_runs"),
        ms: Date.now() - t0,
      });
    } catch (err) {
      await db.close().catch(() => {});
      throw err;
    }
    return svc;
  }

  #count(table: string): number {
    try {
      return Number((this.db.stmt(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number | bigint }).n);
    } catch {
      return -1;
    }
  }

  #now(): number {
    return (this.#opts.now ?? Date.now)();
  }

  /** Start the poll timer (1 s by default; it syncs only while isActive() is true). */
  startPolling(): void {
    if (this.#timer !== null || this.#closed) return;
    this.#timer = setInterval(() => {
      if (this.#opts.isActive === undefined || this.#opts.isActive()) this.kick();
    }, this.#opts.pollMs ?? DEFAULT_POLL_MS);
    this.#timer.unref();
  }

  /** Read and index everything after the cursor (serialised across memory and scheduler projections). */
  sync(): Promise<SyncResult> {
    const p = this.#inFlight.then(async () => {
      this.#pageCache = [];
      try {
        const res = await this.projector.sync();
        await this.schedulerProjection.sync();
        return res;
      } finally {
        this.#pageCache = null;
      }
    });
    this.#inFlight = p.catch(() => undefined);
    return p;
  }

  /** Sync only the scheduler projection (serialised with sync()). */
  syncScheduler(): Promise<SchedulerSyncResult> {
    const p = this.#inFlight.then(() => this.schedulerProjection.sync());
    this.#inFlight = p.catch(() => undefined);
    return p;
  }

  /** Sync soon without waiting; errors are logged. Coalesces while one is pending. */
  kick(): void {
    if (this.#closed) return;
    if (this.#kickPending) {
      this.#kickAgain = true;
      return;
    }
    this.#kickPending = true;
    void this.sync()
      .then(
        (r) => {
          if (r.applied > 0) this.#log("info", "memory projection synced", { applied: r.applied, cursor: r.cursor });
        },
        (err: unknown) => {
          if (!this.#closed) this.#log("warn", "memory projection sync failed", { error: err instanceof Error ? err.message : String(err) });
        },
      )
      .finally(() => {
        this.#kickPending = false;
        if (this.#kickAgain && !this.#closed) {
          this.#kickAgain = false;
          this.kick();
        }
      });
  }

  // ---- bus: memory.recall ----
  async recall(agent: string, params: unknown): Promise<{ hits: RecallWireHit[] }> {
    const m = "memory.recall";
    const p = obj(params, m);
    const query = reqStr(p, "query", m);
    const k = optInt(p, "k", m, 200);
    const maxTokens = optInt(p, "max_tokens", m, 1_000_000);
    const sessionId = optStr(p, "session_id", m);
    let scopes: Scope[] | undefined;
    const rawScopes = optStrArray(p, "scopes", m);
    if (rawScopes !== undefined) {
      if (rawScopes.some((s) => !SCOPES.has(s))) throw bad(`${m}: scopes must be node, project or fleet`);
      scopes = rawScopes as Scope[];
    }
    try {
      const q: Record<string, unknown> = { text: query, now: this.#now() };
      if (k !== undefined) q.k = k;
      if (maxTokens !== undefined) q.max_tokens = maxTokens;
      if (scopes !== undefined && scopes.length > 0) q.scopes = scopes;
      const ctx = sessionId !== undefined ? { agent_id: agent, session_id: sessionId } : { agent_id: agent };
      const hits = await this.registry.recall(q as Parameters<ProviderRegistry["recall"]>[0], ctx);
      return {
        hits: hits.map((h) => {
          const out: RecallWireHit = {
            ref: h.ref,
            text: h.text,
            provider: h.provider,
            score: h.score,
            scope: h.scope,
            sensitivity: h.sensitivity,
            valid_from: h.valid_from,
            source_event_ids: [...h.source_event_ids],
          };
          if (h.valid_to !== null && h.valid_to !== undefined) out.valid_to = h.valid_to;
          return out;
        }),
      };
    } catch (err) {
      throw wireError(err);
    }
  }

  // ---- bus: memory.remember (scan, ledger first, then index; the poll is kicked after the append) ----
  async remember(agent: string, params: unknown): Promise<{ item_id: string; event_id: string; closed?: string }> {
    const m = "memory.remember";
    const p = obj(params, m);
    if (typeof p.text !== "string") throw bad(`${m}: text must be a string`);
    const sessionId = reqStr(p, "session_id", m);
    const scope = optScope(p, "scope", m);
    const project = optStr(p, "project", m);
    const sensitivity = optStr(p, "sensitivity", m);
    if (sensitivity !== undefined && !SENS.has(sensitivity)) throw bad(`${m}: sensitivity must be public, internal or secret`);
    const imp = p.importance;
    if (imp !== undefined && imp !== null && (typeof imp !== "number" || !(imp >= 0 && imp <= 1))) {
      throw bad(`${m}: importance must be a number in 0..1`);
    }
    const supersedes = optStr(p, "supersedes", m);
    const sources = optStrArray(p, "source_event_ids", m);
    if (sources === undefined || sources.length === 0) throw bad(`${m}: source_event_ids needs at least one event id`);
    const input: Parameters<typeof remember>[1] = {
      text: p.text,
      agent_id: agent,
      session_id: sessionId,
      source_event_ids: sources,
    };
    if (scope !== undefined) input.scope = scope;
    if (project !== undefined) input.project = project;
    if (sensitivity !== undefined) input.sensitivity = sensitivity as Sensitivity;
    if (typeof imp === "number") input.importance = imp;
    if (supersedes !== undefined) input.supersedes = supersedes;
    try {
      const deps: Parameters<typeof remember>[2] = { append: this.#opts.append, scan: this.#opts.scan ?? scanText };
      if (this.#opts.now !== undefined) deps.now = this.#opts.now;
      const r = await remember(this.db, input, deps);
      this.kick();
      const out: { item_id: string; event_id: string; closed?: string } = { item_id: r.item_id, event_id: r.event_id };
      if (r.closed !== undefined) out.closed = r.closed;
      return out;
    } catch (err) {
      throw wireError(err);
    }
  }

  // ---- bus: history.* (sync first so the agent's own latest events are searchable) ----
  async historySearch(agent: string, params: unknown): Promise<{ groups: unknown[] }> {
    const m = "history.search";
    const p = obj(params, m);
    const q: Parameters<typeof historySearch>[1] = { query: reqStr(p, "query", m), agent_id: agent };
    const sid = optStr(p, "session_id", m);
    if (sid !== undefined) q.session_id = sid;
    const limit = optInt(p, "limit", m, 500);
    if (limit !== undefined) q.limit = limit;
    try {
      await this.sync();
      return historySearch(this.db, q);
    } catch (err) {
      throw wireError(err);
    }
  }

  async historyGrep(agent: string, params: unknown): Promise<{ matches: unknown[] }> {
    const m = "history.grep";
    const p = obj(params, m);
    const q: Parameters<typeof historyGrep>[1] = { pattern: reqStr(p, "pattern", m), agent_id: agent };
    const sid = optStr(p, "session_id", m);
    if (sid !== undefined) q.session_id = sid;
    const kinds = optStrArray(p, "kinds", m);
    if (kinds !== undefined && kinds.length > 0) q.kinds = kinds;
    const limit = optInt(p, "limit", m, 1000);
    if (limit !== undefined) q.limit = limit;
    try {
      await this.sync();
      return { matches: historyGrep(this.db, q).matches };
    } catch (err) {
      throw wireError(err);
    }
  }

  async historyExpand(agent: string, params: unknown): Promise<{ events: LedgerEvent[] }> {
    const m = "history.expand";
    const p = obj(params, m);
    const capsuleId = reqStr(p, "capsule_id", m);
    const limit = optInt(p, "limit", m, 100_000);
    try {
      await this.sync();
      const opts: { agent_id: string; limit?: number } = { agent_id: agent };
      if (limit !== undefined) opts.limit = limit;
      const r = await historyExpand(this.db, capsuleId, this.#opts.read, opts);
      return { events: r.events };
    } catch (err) {
      throw wireError(err);
    }
  }

  // ---- aux.v1: memory.list (admin view) ----
  async list(params: unknown): Promise<{ items: unknown[] }> {
    const m = "memory.list";
    const p = obj(params, m);
    const agent = reqStr(p, "agent", m);
    validateAgentName(agent);
    const q: Parameters<typeof listItems>[1] = { agent_id: agent, now: this.#now() };
    const query = optStr(p, "query", m);
    if (query !== undefined) q.query = query;
    const scope = optScope(p, "scope", m);
    if (scope !== undefined) q.scope = scope;
    const ic = optBool(p, "include_closed", m);
    if (ic !== undefined) q.include_closed = ic;
    const limit = optInt(p, "limit", m, 1000);
    if (limit !== undefined) q.limit = limit;
    try {
      return { items: await listItems(this.db, q) };
    } catch (err) {
      throw wireError(err);
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#kickAgain = false;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#inFlight.catch(() => undefined);
    await this.db.close();
  }
}

const BUS_METHODS = ["memory.recall", "memory.remember", "history.search", "history.grep", "history.expand"] as const;

/**
 * Register the memory and history bus handlers on one agent's peer. agent_id is always the connected agent (never
 * a param). Without a memory service every method answers E_UNAVAILABLE.
 */
export function registerMemoryBusHandlers(peer: JsonRpcPeer, agent: string, svc: MemoryService | null): void {
  if (svc === null) {
    for (const method of BUS_METHODS) {
      peer.handle(method, () => {
        throw new CoreError({ code: "E_UNAVAILABLE", message: `${method}: the memory service is not running`, retryable: true });
      });
    }
    return;
  }
  peer.handle("memory.recall", (params) => svc.recall(agent, params));
  peer.handle("memory.remember", (params) => svc.remember(agent, params));
  peer.handle("history.search", (params) => svc.historySearch(agent, params));
  peer.handle("history.grep", (params) => svc.historyGrep(agent, params));
  peer.handle("history.expand", (params) => svc.historyExpand(agent, params));
}
