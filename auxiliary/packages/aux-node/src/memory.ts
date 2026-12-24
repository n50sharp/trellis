// trellis-aux memory service: state dir, node.db, ledger projection loop, memory.recall / memory.remember and the
// memory / history bus handlers. The other bus methods are functions of this service in memory_history.ts (bus rules,
// history), memory_manage.ts (owner edits, Memory page), memory_skill_health.ts and memory_sleep.ts (clean-up jobs).
// Specification references:
// - docs/spec/03-architecture.md A5 (memory service) and ADR-004 (node.db is a rebuildable projection of the ledger)
// - docs/spec/05-design.md 3.4 (node.db tables)
// - schema/v1/aux-api.json transport.aux_state (state dir, memory_config), bus memory.recall, memory.remember,
//   history.search, history.grep, history.expand; methods memory.list
// - docs/spec/01-prd.md E03-S01, E03-S03, E03-S04 (aux side), E08-S04, E10-S06 (scan on memory.remember)
// - specs/004-m1-agent-remembers/plan.md "How the pieces talk" (ledger first, then index; projection by polling)
// - research/v1.1-memory-skills/05-v1.1.1-design.md D1 (facts with time): memory.remember subject + kind (a new value
//   closes the open one), memory.recall as_of ("what was true on <date>")
// - docs/78-v110-design.md 6.2 "Writes for another agent": only the background agent may pass `agent` to name another
//   agent; every record it writes is that agent's, with payload.by = "background".

import fs from "node:fs";
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import type { CoreClient, JsonRpcPeer, LedgerEvent } from "@trellis/aux-sdk";
import { BuiltinProvider, openNodeDb, Projector, ProviderRegistry, remember, selectEmbedder } from "@trellis/memory";
import type { AppendFn, NodeDb, ReadFn, Scope, ScanFn, Sensitivity, SyncResult } from "@trellis/memory";
import { scanText } from "@trellis/skills";

import { nodeMemoryView, setNodeMemoryView, type MemoryReadView, type MemoryRow } from "../../mission/src/memory/memory_http.ts";
import { registerProjection, type SchedulerProjection, type SyncResult as SchedulerSyncResult } from "../../scheduler/src/index.ts";

import { nodeBackground } from "./background.ts";
import { holdsFile, type DefaultDirOptions, type EmbedderMode } from "./config.ts";
import { actingFor, appendDeps, bad, obj, optInt, optScope, optStr, optStrArray, reqStr, SCOPES, SENS, wireError, type FilteredRead } from "./memory_history.ts";
import * as history from "./memory_history.ts";
import * as manage from "./memory_manage.ts";
import * as health from "./memory_skill_health.ts";
import * as sleep from "./memory_sleep.ts";

export { actingFor, BACKGROUND_WRITER } from "./memory_history.ts";

const DEFAULT_LINUX_AUX_STATE = "/var/lib/trellis/auxiliary/state";
const OLD_LINUX_AUX_STATE = "/var/lib/trellis/aux/state";
export const DEFAULT_POLL_MS = 1000;
/** Poll interval while isActive() is false (no chat turn, no background job): the ledger is read this rarely. */
export const DEFAULT_IDLE_POLL_MS = 15_000;
export const NODE_DB = "node.db";

export type MemLog = (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;

/**
 * transport.aux_state: the argument, env TRELLIS_AUX_STATE, else the new folder when it holds a file, else the old one when it exists, else the new one
 * (docs/v1.5.0/ax13-linux-folders.md 5.2).
 */
export function resolveAuxStateDir(override?: string, o: DefaultDirOptions = {}): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;
  const env = o.env ?? process.env;
  const fromEnv = env.TRELLIS_AUX_STATE?.trim();
  if (fromEnv) return fromEnv;
  const programData = env.ProgramData?.trim() || "C:\\ProgramData";
  const [now, old] =
    (o.platform ?? process.platform) === "win32"
      ? [path.join(programData, "Trellis", "auxstate"), path.join(programData, "Trellis", "aux", "state")]
      : [DEFAULT_LINUX_AUX_STATE, OLD_LINUX_AUX_STATE];
  return !(o.holdsFile ?? holdsFile)(now) && (o.exists ?? fs.existsSync)(old) ? old : now;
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
  const read = (async (fromSeq: number, limit: number) => (await core.ledgerRead({ from_seq: fromSeq, limit })).events) as ReadFn & { filtered?: FilteredRead };
  // Aux reads other agents' events with a filter (the background agent's history.turn / capsule.list)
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
  /** Poll every pollMs while this returns true (a chat turn or a background job runs), else every idlePollMs; default always. */
  isActive?: () => boolean;
  /** Poll interval while isActive() is false (default 15 s). */
  idlePollMs?: number;
  /** Clock for validity and recency (tests pin it). */
  now?: () => number;
  /** An agent's home (its notes live in <home>/notes); default TRELLIS_AGENT_HOMES or the per-OS agents dir. */
  agentHome?: (agent: string) => string | Promise<string>;
}

/** passthrough.ts defaultAgentDirs layout (no core needed): env TRELLIS_AGENT_HOMES, else the per-OS agents dir. */
export function defaultAgentHome(agent: string): string {
  const env = process.env.TRELLIS_AGENT_HOMES?.trim();
  if (env) return path.join(env, agent);
  if (process.platform === "win32") return path.join(process.env.ProgramData?.trim() || "C:\\ProgramData", "Trellis", "agents", agent);
  return path.join("/var/lib/trellis/agents", agent);
}

/** Chunk sources automatic recall may search (skill chunks stay with the skills tools). */
const RECALL_SOURCES = new Set(["item", "capsule", "event"]);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Recall plan params (rules made in agent-runtime recall_query.ts): queries, sources, max_capsules, date_hint. */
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
  const asOf = p.as_of;
  if (asOf !== undefined && asOf !== null) {
    // "what was true on <date>"; memory/src/recall.ts asOfInstant reads it (a day = the end of that UTC day)
    if (typeof asOf !== "string" || !(ISO_DAY.test(asOf) || (/^\d{4}-\d{2}-\d{2}T/.test(asOf) && Number.isFinite(Date.parse(asOf))))) {
      throw bad(`${method}: as_of must be a date (YYYY-MM-DD) or an ISO time`);
    }
    out.as_of = asOf;
  }
  return out;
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
  /** What the hit is (item, capsule = a past episode, event). */
  source?: string;
  /** The item's importance (0..1). */
  importance?: number;
  /** The item's confidence (0..1), only when the item has one. */
  confidence?: number;
}

export class MemoryService {
  readonly db: NodeDb;
  readonly stateDir: string;
  readonly projector: Projector;
  readonly schedulerProjection: SchedulerProjection;
  readonly registry: ProviderRegistry;
  readonly opts: MemoryServiceOptions;
  readonly #log: MemLog;
  #pageCache: Array<{ fromSeq: number; limit: number; events: LedgerEvent[] }> | null = null;
  #timer: NodeJS.Timeout | null = null;
  #closed = false;
  #kickPending = false;
  #kickAgain = false;
  #lastKickAt = 0;
  #inFlight: Promise<unknown> = Promise.resolve();
  #view: MemoryReadView | null = null;

  private constructor(db: NodeDb, opts: MemoryServiceOptions) {
    this.db = db;
    this.stateDir = opts.stateDir;
    this.opts = opts;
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
      now: opts.now,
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
        // "minilm" loads the real model and falls back to hash with a warning; setting an embedder starts the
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
    // This node's Memory page reads through this service (mission/src/memory/memory_http.ts nodeMemoryHttp)
    setNodeMemoryView(svc.readView());
    return svc;
  }

  #count(table: string): number {
    return Number((this.db.stmt(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number | bigint }).n);
  }

  now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** An agent's home directory. */
  async home(agent: string): Promise<string> {
    return (this.opts.agentHome ?? defaultAgentHome)(agent);
  }

  // inUse and ownerQueue read the background hub at call time: it is attached after the service opens

  /** A turn holds this agent or skill ("agent:<name>", "skill:<name>"), so a change to it must wait. */
  inUse(resource: string): boolean {
    return nodeBackground().gate.inUse(resource);
  }

  /** This machine's background queue; null when background work is not running. */
  ownerQueue() {
    return nodeBackground().service;
  }

  /** Start the poll timer: a sync every pollMs (1 s) while isActive() is true, else one per idlePollMs (15 s) since the last sync was kicked. */
  startPolling(): void {
    if (this.#timer !== null || this.#closed) return;
    this.#lastKickAt = this.now();
    const idleMs = this.opts.idlePollMs ?? DEFAULT_IDLE_POLL_MS;
    this.#timer = setInterval(() => {
      if (this.opts.isActive === undefined || this.opts.isActive() || this.now() - this.#lastKickAt >= idleMs) this.kick();
    }, this.opts.pollMs ?? DEFAULT_POLL_MS);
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
    this.#lastKickAt = this.now();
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
      const q: Record<string, unknown> = { text: query, now: this.now(), ...plan };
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
    const subject = optStr(p, "subject", m);
    const kind = optStr(p, "kind", m);
    if ((subject === undefined) !== (kind === undefined)) throw bad(`${m}: subject and kind go together (for example owner and timezone)`);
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
    if (subject !== undefined && kind !== undefined) {
      input.subject = subject;
      input.kind = kind;
    }
    try {
      const r = await remember(this.db, input, { ...appendDeps(this, by), scan: this.opts.scan ?? scanText });
      this.kick();
      const out: { item_id: string; event_id: string; closed?: string } = { item_id: r.item_id, event_id: r.event_id };
      if (r.closed !== undefined) out.closed = r.closed;
      return out;
    } catch (err) {
      throw wireError(err);
    }
  }

  // ---- bus: history.* and the background agent's history writes (memory_history.ts) ----
  historySearch(agent: string, params: unknown) { return history.searchHistory(this, agent, params); }
  historyGrep(agent: string, params: unknown) { return history.grepHistory(this, agent, params); }
  historyExpand(agent: string, params: unknown) { return history.expandHistory(this, agent, params); }
  historyTurn(caller: string, params: unknown) { return history.turnHistory(this, caller, params); }
  capsuleList(caller: string, params: unknown) { return history.listCapsules(this, caller, params); }
  capsuleAppend(caller: string, params: unknown) { return history.appendCapsules(this, caller, params); }
  outcomeUpdate(caller: string, params: unknown) { return history.updateOutcome(this, caller, params); }

  // ---- owner edits and the Memory page (memory_manage.ts) ----
  notesWrite(caller: string, params: unknown) { return manage.writeNotes(this, caller, params); }
  forget(caller: string, params: unknown) { return manage.forgetItem(this, caller, params); }
  edit(caller: string, params: unknown) { return manage.editItem(this, caller, params); }
  manage(caller: string, params: unknown) { return manage.manageMemory(this, caller, params); }
  list(params: unknown) { return manage.listMemory(this, params); }
  /** The Memory page's rows. */
  readView(): MemoryReadView { return (this.#view ??= manage.memoryReadView(this)); }

  // ---- skill health (memory_skill_health.ts) ----
  skillInUse(caller: string, params: unknown) { return health.skillInUse(this, caller, params); }
  skillHealth(caller: string, params: unknown) { return health.skillHealth(this, caller, params); }
  ownerChange(caller: string, params: unknown) { return health.applyOwnerChange(this, caller, params); }
  healthFacts(caller: string, params: unknown) { return health.healthFacts(this, caller, params); }
  healthReview(caller: string, params: unknown) { return health.healthReview(this, caller, params); }

  // ---- the background clean-up jobs (memory_sleep.ts) ----
  agents(caller: string, _params?: unknown) { return sleep.memoryAgents(this, caller); }
  saveCheckFacts(caller: string, params: unknown) { return sleep.saveCheckFacts(this, caller, params); }
  flagConflict(caller: string, params: unknown) { return sleep.flagConflict(this, caller, params); }
  setFact(caller: string, params: unknown) { return sleep.setFact(this, caller, params); }
  sleepInput(caller: string, params: unknown) { return sleep.sleepInput(this, caller, params); }
  setImportance(caller: string, params: unknown) { return sleep.setImportance(this, caller, params); }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (nodeMemoryView() === this.#view) setNodeMemoryView(null);
    this.#kickAgain = false;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#inFlight.catch(() => undefined);
    await this.db.close();
  }
}

/** Agent bus methods (agents.ts registers them through registerMemoryBusHandlers), each with the method serving it. */
const AGENT_BUS = {
  "memory.recall": "recall",
  "memory.remember": "remember",
  "history.search": "historySearch",
  "history.grep": "historyGrep",
  "history.expand": "historyExpand",
  // The background agent's reads and writes for another agent
  "history.turn": "historyTurn",
  "capsule.list": "capsuleList",
  "capsule.append": "capsuleAppend",
  "outcome.update": "outcomeUpdate",
  "notes.write": "notesWrite",
  "skill.in_use": "skillInUse",
  // The chat tools memory_manage / skill_health and the background agent's owner_change job
  "memory.forget": "forget",
  "memory.edit": "edit",
  "memory.manage": "manage",
  "skill.health": "skillHealth",
  "memory.owner_change": "ownerChange",
} as const;

/**
 * The background agent's skill-health and clean-up reads and writes. They are listed in agents.ts
 * BUS_EXTENSION_METHODS (background-only extensions), served there from the memory service when no node service
 * offers them (memoryExtensionHandler); every one refuses any caller but the background agent (backgroundOnly).
 */
const BACKGROUND_BUS = {
  "skill.health_facts": "healthFacts",
  "skill.health_review": "healthReview",
  "memory.agents": "agents",
  // The save check (agent-runtime background/save_check.ts)
  "memory.save_check_facts": "saveCheckFacts",
  "memory.flag_conflict": "flagConflict",
  "memory.set_fact": "setFact",
  // The nightly sleep pass (agent-runtime background/jobs/sleep.ts)
  "memory.sleep_input": "sleepInput",
  "memory.set_importance": "setImportance",
} as const;

export const MEMORY_BUS_METHODS = Object.keys(AGENT_BUS) as ReadonlyArray<keyof typeof AGENT_BUS>;
export const MEMORY_BACKGROUND_METHODS = Object.keys(BACKGROUND_BUS) as ReadonlyArray<keyof typeof BACKGROUND_BUS>;

/** The memory service's handler of one background extension method, or undefined (not one of them, or no memory service). */
export function memoryExtensionHandler(svc: MemoryService | null, method: string): ((agent: string, params: unknown) => Promise<unknown>) | undefined {
  if (svc === null || !Object.hasOwn(BACKGROUND_BUS, method)) return undefined;
  const serve = BACKGROUND_BUS[method as keyof typeof BACKGROUND_BUS];
  return (agent, params) => svc[serve](agent, params);
}

/**
 * Register the memory and history bus handlers on one agent's peer. agent_id is the connected agent; only the
 * background agent may name another one (`agent`). Without a memory service every method answers E_UNAVAILABLE.
 */
export function registerMemoryBusHandlers(peer: JsonRpcPeer, agent: string, svc: MemoryService | null): void {
  if (svc === null) {
    for (const method of MEMORY_BUS_METHODS) {
      peer.handle(method, () => {
        throw new CoreError({ code: "E_UNAVAILABLE", message: `${method}: the memory service is not running`, retryable: true });
      });
    }
    return;
  }
  for (const [method, serve] of Object.entries(AGENT_BUS)) peer.handle(method, async (params) => svc[serve](agent, params));
}
