// trellis-aux memory service: state dir, node.db, ledger projection loop, memory / history bus handlers, memory.list.
// Specification references:
// - docs/spec/03-architecture.md A5 (memory service) and ADR-004 (node.db is a rebuildable projection of the ledger)
// - docs/spec/05-design.md 3.4 (node.db tables)
// - schema/v1/aux-api.json transport.aux_state (state dir, memory_config), bus memory.recall, memory.remember,
//   history.search, history.grep, history.expand; methods memory.list
// - docs/spec/01-prd.md E03-S01, E03-S03, E03-S04 (aux side), E08-S04, E10-S06 (scan on memory.remember)
// - specs/004-m1-agent-remembers/plan.md "How the pieces talk" (ledger first, then index; projection by polling)
// - docs/78-v110-design.md 6.2 "Writes for another agent" (C18): the background agent writes memory items, notes, capsules
//   and the late owner_signal FOR the agent they belong to, and reads that agent's turn and capsules, only through these
//   bus methods (core lets an agent read only its own events; the background agent never opens another agent's home).
//   Each takes `agent`; only the background agent may name another agent; every record is appended with agent_id = that
//   agent and payload.by = "background".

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
import { Notes, scanText, type NotesArgs } from "@trellis/skills";
import { registerProjection, type SchedulerProjection, type SyncResult as SchedulerSyncResult } from "../../scheduler/src/index.ts";

import { nodeBackground } from "./background.ts";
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

/** A ledger read that can also filter (core ledger.read filter); coreReadFn's function carries one. */
export type FilteredRead = (fromSeq: number, limit: number, filter: { agent_id?: string; session_id?: string; kinds?: string[] }) => Promise<LedgerEvent[]>;

export function coreReadFn(core: CoreClient): ReadFn {
  const read = (async (fromSeq: number, limit: number) => (await core.ledgerRead({ from_seq: fromSeq, limit })).events) as ReadFn & { filtered?: FilteredRead };
  // C18: aux reads other agents' events with a filter (the background agent's history.turn / capsule.list)
  read.filtered = async (fromSeq, limit, filter) => (await core.ledgerRead({ from_seq: fromSeq, limit, filter })).events;
  return read;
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
  /** C18: an agent's home (its notes live in <home>/notes); default TRELLIS_AGENT_HOMES or the per-OS agents dir. */
  agentHome?: (agent: string) => string | Promise<string>;
}

/** The agent that runs background jobs and the only one that may act for another agent here. */
export const BACKGROUND_WRITER = "background";

/** passthrough.ts defaultAgentDirs layout (no core needed): env TRELLIS_AGENT_HOMES, else the per-OS agents dir. */
export function defaultAgentHome(agent: string): string {
  const env = process.env.TRELLIS_AGENT_HOMES?.trim();
  if (env) return path.join(env, agent);
  if (process.platform === "win32") return path.join(process.env.ProgramData?.trim() || "C:\\ProgramData", "Trellis", "agents", agent);
  return path.join("/var/lib/trellis/agents", agent);
}

/**
 * C18: the agent a call acts for. The connected agent by default; the background agent may name another one with
 * `agent` (writes then carry payload.by = "background"); any other agent naming another one is refused.
 */
export function actingFor(caller: string, params: unknown, method: string): { agent: string; by?: "background" } {
  const named = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>).agent : undefined;
  if (named === undefined || named === null || named === caller) return { agent: caller };
  if (typeof named !== "string" || named.trim() === "") throw bad(`${method}: agent must be a non-empty string`);
  if (caller !== BACKGROUND_WRITER) throw new CoreError({ code: "E_FORBIDDEN", message: `${method}: only the background agent may act for another agent` });
  validateAgentName(named);
  return { agent: named, by: "background" };
}

function backgroundOnly(caller: string, method: string): void {
  if (caller !== BACKGROUND_WRITER) throw new CoreError({ code: "E_FORBIDDEN", message: `${method} is for the background agent only` });
}

/** Adds payload.by to every appended event (a write made by the background agent for another agent). */
function stampBy(append: AppendFn, by: string | undefined): AppendFn {
  if (by === undefined) return append;
  return (events) => append(events.map((e) => ({ ...e, payload: { ...((e.payload ?? {}) as Record<string, unknown>), by } })));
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

/** C6: chunk sources automatic recall may search (skill chunks stay with the skills tools). */
const RECALL_SOURCES = new Set(["item", "capsule", "event"]);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** C6 recall plan params (rules made in agent-runtime recall_query.ts): queries, sources, max_capsules, date_hint. */
function recallPlanParams(p: Record<string, unknown>, method: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const queries = optStrArray(p, "queries", method);
  if (queries !== undefined) {
    if (queries.length > 4 || queries.some((q) => q.length > 4000)) throw bad(`${method}: queries must be at most 4 strings of at most 4000 characters`);
    out.queries = queries;
  }
  const sources = optStrArray(p, "sources", method);
  if (sources !== undefined) {
    if (sources.some((s) => !RECALL_SOURCES.has(s))) throw bad(`${method}: sources must be item, capsule or event`);
    if (sources.length > 0) out.sources = [...new Set(sources)];
  }
  const mc = p.max_capsules;
  if (mc !== undefined && mc !== null) {
    if (typeof mc !== "number" || !Number.isInteger(mc) || mc < 0 || mc > 20) throw bad(`${method}: max_capsules must be an integer in 0..20`);
    out.max_capsules = mc;
  }
  const dh = p.date_hint;
  if (dh !== undefined && dh !== null) {
    const h = dh as { from?: unknown; to?: unknown };
    if (
      typeof dh !== "object" || Array.isArray(dh) ||
      typeof h.from !== "string" || typeof h.to !== "string" ||
      !ISO_DAY.test(h.from) || !ISO_DAY.test(h.to) || h.from > h.to
    ) {
      throw bad(`${method}: date_hint must be {from, to} as YYYY-MM-DD with from <= to`);
    }
    out.date_hint = { from: h.from, to: h.to };
  }
  return out;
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
  /** C6: what the hit is (item, capsule = a past episode, event). */
  source?: string;
  /** C6: the item's importance (0..1). */
  importance?: number;
  /** C6: the item's confidence (0..1), only when the item has one. */
  confidence?: number;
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
  async recall(caller: string, params: unknown): Promise<{ hits: RecallWireHit[] }> {
    const m = "memory.recall";
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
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
    const plan = recallPlanParams(p, m);
    try {
      const q: Record<string, unknown> = { text: query, now: this.#now(), ...plan };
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
          if (typeof h.source === "string") out.source = h.source;
          if (typeof h.importance === "number") out.importance = h.importance;
          if (typeof h.confidence === "number") out.confidence = h.confidence;
          return out;
        }),
      };
    } catch (err) {
      throw wireError(err);
    }
  }

  // ---- bus: memory.remember (scan, ledger first, then index; the poll is kicked after the append) ----
  async remember(caller: string, params: unknown): Promise<{ item_id: string; event_id: string; closed?: string }> {
    const m = "memory.remember";
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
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
      const deps: Parameters<typeof remember>[2] = { append: stampBy(this.#opts.append, by), scan: this.#opts.scan ?? scanText };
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

  // ---- C18: reads and writes of the background agent for another agent ----

  /** Events of one session from fromSeq on (a filtered core read when there is one; else pages of the whole ledger). */
  async #sessionEvents(agent: string, sessionId: string): Promise<LedgerEvent[]> {
    const row = this.db.stmt("SELECT MIN(seq) AS s FROM ledger_events WHERE session_id = ?").get(sessionId) as { s: number | bigint | null } | undefined;
    let from = row?.s !== null && row?.s !== undefined ? Number(row.s) : 1;
    const filtered = (this.#opts.read as ReadFn & { filtered?: FilteredRead }).filtered;
    const out: LedgerEvent[] = [];
    for (let pages = 0; pages < 200; pages++) {
      const res = filtered ? await filtered(from, 500, { agent_id: agent, session_id: sessionId }) : await this.#opts.read(from, 500);
      const events = Array.isArray(res) ? res : ((res as { events?: LedgerEvent[] })?.events ?? []);
      for (const ev of events) if (ev.session_id === sessionId && (ev.agent_id ?? agent) === agent) out.push(ev);
      if (events.length < 500) break;
      from = events[events.length - 1]!.seq + 1;
    }
    return out;
  }

  /**
   * bus history.turn {agent, turn_id, session_id?} (background only): the events of one turn (to rebuild the review
   * digest, design 6.1) and the text of the owner's next message in that session, if any (the late owner_signal). The
   * session comes from the turn's outcome record when not given (a review job knows only the turn).
   */
  async historyTurn(caller: string, params: unknown): Promise<{ events: LedgerEvent[]; next_user_text?: string }> {
    const m = "history.turn";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const turnId = reqStr(p, "turn_id", m);
    try {
      await this.sync().catch(() => undefined);
      const row = this.db.stmt("SELECT session_id FROM outcomes WHERE turn_id = ?").get(turnId) as { session_id: string | null } | undefined;
      const sessionId = optStr(p, "session_id", m) ?? row?.session_id ?? undefined;
      if (sessionId === undefined) return { events: [] };
      const all = await this.#sessionEvents(agent, sessionId);
      const events = all.filter((e) => e.turn_id === turnId);
      const lastSeq = events.length ? events[events.length - 1]!.seq : -1;
      const next = lastSeq < 0 ? undefined : all.find((e) => e.seq > lastSeq && e.kind === "user_msg" && e.turn_id !== turnId);
      const text = next ? userTextOf(next) : undefined;
      return { events, ...(text !== undefined ? { next_user_text: text } : {}) };
    } catch (err) {
      throw wireError(err);
    }
  }

  /** bus capsule.list {agent} (background only): that agent's capsule_created events, oldest first. */
  async capsuleList(caller: string, params: unknown): Promise<{ events: LedgerEvent[] }> {
    const m = "capsule.list";
    backgroundOnly(caller, m);
    const { agent } = actingFor(caller, obj(params, m), m);
    const filtered = (this.#opts.read as ReadFn & { filtered?: FilteredRead }).filtered;
    const out: LedgerEvent[] = [];
    try {
      let from = 1;
      for (let pages = 0; pages < 10_000; pages++) {
        const res = filtered ? await filtered(from, 500, { agent_id: agent, kinds: ["capsule_created"] }) : await this.#opts.read(from, 500);
        const events = Array.isArray(res) ? res : ((res as { events?: LedgerEvent[] })?.events ?? []);
        for (const ev of events) if (ev.kind === "capsule_created" && ev.agent_id === agent) out.push(ev);
        if (events.length < 500) break;
        from = events[events.length - 1]!.seq + 1;
      }
      return { events: out };
    } catch (err) {
      throw wireError(err);
    }
  }

  /**
   * bus capsule.append {agent, events: [{kind: "capsule_created", session_id?, payload, sensitivity?}]} (background only):
   * a handover capsule made by the background agent, appended as that agent's (payload.by = "background").
   */
  async capsuleAppend(caller: string, params: unknown): Promise<{ event_ids: string[] }> {
    const m = "capsule.append";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
    if (!Array.isArray(p.events) || p.events.length === 0 || p.events.length > 20) throw bad(`${m}: events must be 1..20 capsule_created events`);
    const events = p.events.map((raw, i) => {
      const e = obj(raw, `${m} events[${i}]`);
      if (e.kind !== "capsule_created") throw bad(`${m}: only capsule_created events`);
      const sens = optStr(e, "sensitivity", m) ?? "internal";
      if (!SENS.has(sens)) throw bad(`${m}: sensitivity must be public, internal or secret`);
      return {
        kind: "capsule_created",
        agent_id: agent,
        session_id: optStr(e, "session_id", m) ?? null,
        turn_id: null,
        sensitivity: sens as Sensitivity,
        payload: obj(e.payload, `${m} payload`),
      };
    });
    try {
      const receipts = (await stampBy(this.#opts.append, by ?? BACKGROUND_WRITER)(events as never)) as unknown as Array<{ event_id?: string }>;
      this.kick();
      return { event_ids: (Array.isArray(receipts) ? receipts : []).map((r) => r?.event_id ?? "").filter(Boolean) };
    } catch (err) {
      throw wireError(err);
    }
  }

  /**
   * bus outcome.update {agent, payload} (background only): the late owner_signal, the second turn_outcome of a turn with
   * `update: true` (agent-runtime outcome.ts ownerSignalUpdate), appended as that agent's.
   */
  async outcomeUpdate(caller: string, params: unknown): Promise<{ event_id: string }> {
    const m = "outcome.update";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
    const payload = obj(p.payload, `${m} payload`);
    if (payload.update !== true || typeof payload.turn_id !== "string" || payload.review !== undefined) {
      throw bad(`${m}: payload must be a turn_outcome update (update: true, turn_id, no review)`);
    }
    try {
      const receipts = (await stampBy(this.#opts.append, by ?? BACKGROUND_WRITER)([
        {
          kind: "turn_outcome",
          agent_id: agent,
          session_id: typeof payload.session_id === "string" ? payload.session_id : null,
          turn_id: payload.turn_id,
          sensitivity: "internal",
          payload,
        },
      ] as never)) as unknown as Array<{ event_id?: string }>;
      this.kick();
      return { event_id: (Array.isArray(receipts) ? receipts[0]?.event_id : undefined) ?? "" };
    } catch (err) {
      throw wireError(err);
    }
  }

  /**
   * bus notes.write {agent, action, file, text?, old_text?} (background only): one Notes op on that agent's notes file
   * (atomic write, ledgered first as that agent's, payload.by = "background"). The same op as the agent's own notes tool.
   */
  async notesWrite(caller: string, params: unknown): Promise<{ text: string; changed: boolean }> {
    const m = "notes.write";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
    if (by === undefined) throw bad(`${m}: agent must name the agent the notes belong to`);
    // design 6.4: an agent's notes are in use while it has a turn running (the write waits for the next idle window)
    if (nodeBackground().gate.inUse(`agent:${agent}`)) throw new CoreError({ code: "E_CONFLICT", message: `${m}: ${agent} is in a turn; try again later`, retryable: true });
    const action = p.action;
    const file = p.file;
    if (action !== "add" && action !== "replace" && action !== "remove") throw bad(`${m}: action must be add, replace or remove`);
    if (file !== "memory" && file !== "user") throw bad(`${m}: file must be memory or user`);
    const args: NotesArgs = { action, file };
    const text = optStr(p, "text", m);
    const oldText = optStr(p, "old_text", m);
    if (text !== undefined) args.text = text;
    if (oldText !== undefined) args.old_text = oldText;
    try {
      const home = await (this.#opts.agentHome ?? defaultAgentHome)(agent);
      const append = stampBy(this.#opts.append, by);
      const notes = new Notes({
        home,
        append: async (events) => {
          await append(events.map((e) => ({ kind: e.kind, agent_id: agent, session_id: null, turn_id: null, sensitivity: e.sensitivity, payload: e.payload })) as never);
        },
        ...(this.#opts.now !== undefined ? { now: () => new Date(this.#opts.now!()) } : {}),
      });
      const r = await notes.apply(args);
      return { text: r.text, changed: r.changed };
    } catch (err) {
      throw wireError(err);
    }
  }

  /** bus skill.in_use {skill} (background only): whether a risky change to that skill must wait (design 6.4). */
  skillInUse(caller: string, params: unknown): { in_use: boolean } {
    const m = "skill.in_use";
    backgroundOnly(caller, m);
    const skill = reqStr(obj(params, m), "skill", m);
    return { in_use: nodeBackground().gate.inUse(`skill:${skill}`) };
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

/** The owner's text of a user_msg event (content text blocks, else payload.text). */
function userTextOf(ev: LedgerEvent): string {
  const p = (ev.payload ?? {}) as { content?: Array<{ type?: string; text?: string }>; text?: string };
  if (Array.isArray(p.content)) return p.content.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("");
  return typeof p.text === "string" ? p.text : "";
}

const BUS_METHODS = [
  "memory.recall",
  "memory.remember",
  "history.search",
  "history.grep",
  "history.expand",
  // C18: the background agent's reads and writes for another agent
  "history.turn",
  "capsule.list",
  "capsule.append",
  "outcome.update",
  "notes.write",
  "skill.in_use",
] as const;

/**
 * Register the memory and history bus handlers on one agent's peer. agent_id is the connected agent; only the
 * background agent may name another one (`agent`, C18). Without a memory service every method answers E_UNAVAILABLE.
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
  peer.handle("history.turn", (params) => svc.historyTurn(agent, params));
  peer.handle("capsule.list", (params) => svc.capsuleList(agent, params));
  peer.handle("capsule.append", (params) => svc.capsuleAppend(agent, params));
  peer.handle("outcome.update", (params) => svc.outcomeUpdate(agent, params));
  peer.handle("notes.write", (params) => svc.notesWrite(agent, params));
  peer.handle("skill.in_use", async (params) => svc.skillInUse(agent, params));
}
