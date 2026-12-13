// trellis-aux memory service: state dir, node.db, ledger projection loop, memory / history bus handlers, memory.list.
// Specification references:
// - docs/spec/03-architecture.md A5 (memory service) and ADR-004 (node.db is a rebuildable projection of the ledger)
// - docs/spec/05-design.md 3.4 (node.db tables)
// - schema/v1/aux-api.json transport.aux_state (state dir, memory_config), bus memory.recall, memory.remember,
//   history.search, history.grep, history.expand; methods memory.list
// - docs/spec/01-prd.md E03-S01, E03-S03, E03-S04 (aux side), E08-S04, E10-S06 (scan on memory.remember)
// - specs/004-m1-agent-remembers/plan.md "How the pieces talk" (ledger first, then index; projection by polling)
// - research/v1.1-memory-skills/05-v1.1.1-design.md D1 (facts with time): memory.remember subject + kind (a new value
//   closes the open one), memory.recall as_of ("what was true on <date>"), memory.manage history {subject, kind?}
// - docs/78-v110-design.md 6.2 "Writes for another agent": the background agent writes memory items, notes, capsules
//   and the late owner_signal FOR the agent they belong to, and reads that agent's turn and capsules, only through these
//   bus methods (core lets an agent read only its own events; the background agent never opens another agent's home).
//   Each takes `agent`; only the background agent may name another agent; every record is appended with agent_id = that
//   agent and payload.by = "background".
// - docs/78-v110-design.md 1 M1 and 6.5: memory.forget / memory.edit (one supersede event, reusing
//   memory/src/remember.ts closeItem / remember), memory.manage (the chat tool memory_manage: refs from the list or the page
//   only), skill.health (the chat tool skill_health), memory.owner_change (the background agent applies a queued owner change
//   when the skill is not in use, design 6.4) and readView (the Memory page's GET rows, mission/src/memory/memory_http.ts).
// - research/v1.1-memory-skills/05-v1.1.1-design.md D2 (save check, decisions 1-2): background-only
//   memory.save_check_facts (the new item, its exact older twin, the older open items recall finds), memory.flag_conflict
//   (one memory_conflict event; both items stay open; VAOS librarian rule "flag both sides, never delete a side") and
//   memory.set_fact (D1's subject + kind on an item, one memory_write op update); memory.manage conflicts / keep <ref> (the
//   owner settles a pair in chat: the other side is closed, never deleted); item rows carry conflict_with.
// - research/v1.1-memory-skills/05-v1.1.1-design.md D3 (sleep pass, decision 4): background-only
//   memory.sleep_input (one agent's owner turns since its last sleep pass, each with its reply, and the open items not
//   recalled or written for 30 days) and memory.set_importance (one memory_write op update {importance}; never closes);
//   change rows carry `from` (the source event id of each "from <event id>" in a change line and up to 200 characters of
//   the owner's exact words, masked).

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { CoreError } from "@trellis/aux-sdk";
import type { CoreClient, JsonRpcPeer, LedgerEvent } from "@trellis/aux-sdk";
import {
  appendAndIndex,
  BuiltinProvider,
  closeItem,
  normaliseText,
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
import { ARCHIVE_DIR, isCandidateSkill, loadSkillDir, loadSkills, Notes, readUsage, scanText, SkillStore, usageFile, type NotesArgs, type Skill } from "@trellis/skills";
import { changeRef, itemRef, locateNote, noteRef, notesEntries, parseRef, skillRef, type MemoryRef, type NotesFileName } from "../../mission/src/memory/refs.ts";
import { nodeMemoryView, setNodeMemoryView, type MemoryListQuery, type MemoryReadView, type MemoryRow } from "../../mission/src/memory/memory_http.ts";
import { registerProjection, type SchedulerProjection, type SyncResult as SchedulerSyncResult } from "../../scheduler/src/index.ts";

import { redactSensitiveText } from "../../aux-sdk/src/redact.ts";
import type { SkillHealthReviewPayload } from "../../aux-sdk/src/types.ts";
import { bgLastDoneFor, conflictWith, fleetShareOf, listLessons, MEMORY_CONFLICT_KIND, memoryConflicts } from "../../memory/src/projection.ts";
import { sourceHeadOf } from "../../memory/src/recall.ts";
import { skillFailures, skillRun, skillRuns, whatChanged, type SkillHealthRow, type SkillRunRow, type SkillWrite } from "../../memory/src/skill_runs.ts";
import { MAX_REVIEWS_PER_PASS, WORKFLOW_KEEP_RUNS, WORKFLOW_RETIRE_FAILS, type SkillReviewFacts } from "../../skills/src/health_review.ts";

import { nodeBackground } from "./background.ts";
import { validateAgentName, type EmbedderMode } from "./config.ts";
import { sharedSkillsDir } from "./skills_home.ts";

export const DEFAULT_LINUX_AUX_STATE = "/var/lib/trellis/aux/state";
export const DEFAULT_POLL_MS = 1000;
/** Poll interval while isActive() is false (no chat turn, no background job): the ledger is read this rarely. */
export const DEFAULT_IDLE_POLL_MS = 15_000;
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

/** One memory item as the save check sees it (memory.save_check_facts). */
export interface SaveCheckItem {
  item_id: string;
  text: string;
  open: boolean;
  sensitivity: string;
  subject?: string;
  kind?: string;
}

/** The agent that runs background jobs and the only one that may act for another agent here. */
export const BACKGROUND_WRITER = "background";

/** One owner turn as the sleep pass reads it (the user_msg and the last reply after it in that session). */
export interface SleepTurn {
  event_id: string;
  session_id: string | null;
  ts: string;
  text: string;
  /** The turn's last reply that is not a progress line ("" when none): the job skips a silent scheduled run by it. */
  reply: string;
  sensitivity: string;
  /** user_msg payload.trigger (fleet: another agent's delivery, not the owner). */
  trigger?: string;
}

/** An open item nobody recalled or wrote for SLEEP_STALE_DAYS. */
export interface SleepStaleItem {
  item_id: string;
  text: string;
  importance: number;
  /** When it was last written or recalled (ISO). */
  last_used: string;
}

/** An item not recalled or written for this many days gets lower importance (never closed). */
export const SLEEP_STALE_DAYS = 30;
/** The sleep pass reads at most this many days back (a machine that was off catches up this far). */
export const SLEEP_MAX_DAYS = 7;
/** Importance is never lowered below this (an item is never closed for being old). */
export const SLEEP_IMPORTANCE_FLOOR = 0.1;
const SLEEP_MAX_TURNS = 2000;
const SLEEP_MAX_STALE = 200;
const DAY = 24 * 3_600_000;
const EVENT_ID_RE = /\bfrom ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;

/** passthrough.ts defaultAgentDirs layout (no core needed): env TRELLIS_AGENT_HOMES, else the per-OS agents dir. */
export function defaultAgentHome(agent: string): string {
  const env = process.env.TRELLIS_AGENT_HOMES?.trim();
  if (env) return path.join(env, agent);
  if (process.platform === "win32") return path.join(process.env.ProgramData?.trim() || "C:\\ProgramData", "Trellis", "agents", agent);
  return path.join("/var/lib/trellis/agents", agent);
}

/**
 * The agent a call acts for. The connected agent by default; the background agent may name another one with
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
/** skill_health_review actions (aux-sdk types.ts SkillHealthAction). */
const HEALTH_ACTIONS: ReadonlySet<string> = new Set(["repair", "rollback", "relearn", "retire", "wait", "needs_attention"]);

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

/** Chunk sources automatic recall may search (skill chunks stay with the skills tools). */
const RECALL_SOURCES = new Set(["item", "capsule", "event"]);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** D1 fact key as memory/src/projection.ts factKey writes it (trimmed, lowercase, single spaces); null when not one. */
function factKeyOf(v: string | undefined): string | null {
  if (v === undefined) return null;
  const k = v.trim().toLowerCase().replace(/\s+/g, " ");
  return /^[a-z0-9][a-z0-9 _.:-]{0,63}$/.test(k) ? k : null;
}

/** One value of a fact over time (memory.manage history). */
export interface FactHistoryRow {
  ref: string;
  item_id: string;
  subject: string;
  kind: string;
  valid_from: string;
  valid_to: string | null;
  text: string;
  close_reason: string | null;
}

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
  readonly #opts: MemoryServiceOptions;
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
    try {
      return Number((this.db.stmt(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number | bigint }).n);
    } catch {
      return -1;
    }
  }

  #now(): number {
    return (this.#opts.now ?? Date.now)();
  }

  /** Start the poll timer: a sync every pollMs (1 s) while isActive() is true, else one per idlePollMs (15 s) since the last sync was kicked. */
  startPolling(): void {
    if (this.#timer !== null || this.#closed) return;
    this.#lastKickAt = this.#now();
    const idleMs = this.#opts.idlePollMs ?? DEFAULT_IDLE_POLL_MS;
    this.#timer = setInterval(() => {
      if (this.#opts.isActive === undefined || this.#opts.isActive() || this.#now() - this.#lastKickAt >= idleMs) this.kick();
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
    this.#lastKickAt = this.#now();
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

  // ---- reads and writes of the background agent for another agent ----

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

  // ---- owner edits through the agent in chat (design 1 M1 Hooks, 6.5) ----

  #home(agent: string): Promise<string> {
    return Promise.resolve((this.#opts.agentHome ?? defaultAgentHome)(agent));
  }

  /** The fact (subject + kind) an item holds a value of, as {subject, kind} params for remember; {} when none. */
  #factOf(itemId: string): { subject?: string; kind?: string } {
    const f = this.db.stmt("SELECT subject, kind FROM memory_facts WHERE item_id = ?").get(itemId) as { subject: string; kind: string } | undefined;
    return f === undefined ? {} : { subject: f.subject, kind: f.kind };
  }

  /**
   * D1 history: the values of a fact over time, oldest first (Mnemosyne TripleStore.query without as_of, shape only). The
   * agent's own facts; kind left out = every kind of the subject.
   */
  #factHistory(agent: string, subject: string, kind: string | undefined): FactHistoryRow[] {
    const sql =
      "SELECT f.item_id AS item_id, f.subject AS subject, f.kind AS kind, f.valid_from AS valid_from, f.valid_to AS valid_to, " +
      "m.text AS text, m.close_reason AS close_reason FROM memory_facts f JOIN memory_items m ON m.item_id = f.item_id " +
      `WHERE f.agent_id = ? AND f.subject = ?${kind !== undefined ? " AND f.kind = ?" : ""} ORDER BY f.kind ASC, f.valid_from ASC, f.item_id ASC LIMIT 200`;
    const rows = this.db.stmt(sql).all(...(kind !== undefined ? [agent, subject, kind] : [agent, subject])) as unknown as FactHistoryRow[];
    return rows.map((r) => ({ ...r, ref: itemRef(r.item_id) }));
  }

  #item(itemId: string): { item_id: string; agent_id: string | null; text: string; valid_to: string | null; source_event_ids: string; sensitivity: string; scope: string } | undefined {
    return this.db.stmt("SELECT item_id, agent_id, text, valid_to, source_event_ids, sensitivity, scope FROM memory_items WHERE item_id = ?").get(itemId) as never;
  }

  /** bus memory.forget {agent?, item_id, reason?, session_id?}: closes the item (one memory_write close event; the ledger keeps its source). */
  async forget(caller: string, params: unknown): Promise<{ item_id: string; event_id: string }> {
    const m = "memory.forget";
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
    const itemId = reqStr(p, "item_id", m);
    const reason = optStr(p, "reason", m) ?? "forgotten by the owner";
    const sessionId = optStr(p, "session_id", m);
    try {
      const r = await closeItem(this.db, itemId, reason.slice(0, 300), sessionId !== undefined ? { agent_id: agent, session_id: sessionId } : { agent_id: agent }, {
        append: stampBy(this.#opts.append, by),
        ...(this.#opts.now !== undefined ? { now: this.#opts.now } : {}),
      });
      this.kick();
      return { item_id: itemId, event_id: r.event_id };
    } catch (err) {
      throw wireError(err);
    }
  }

  /**
   * bus memory.edit {agent?, item_id, text, session_id?, source_event_ids?}: `remember` the new text with supersedes = the old
   * item, which closes it (one supersede write). The new item keeps the old item's sources (and any new ones given).
   */
  async edit(caller: string, params: unknown): Promise<{ item_id: string; event_id: string; closed?: string }> {
    const m = "memory.edit";
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const itemId = reqStr(p, "item_id", m);
    const text = reqStr(p, "text", m);
    const old = this.#item(itemId);
    if (!old || (old.agent_id !== null && old.agent_id !== agent && old.sensitivity === "secret")) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${itemId} not found` });
    if (old.valid_to !== null && old.valid_to <= new Date(this.#now()).toISOString()) throw new CoreError({ code: "E_CONFLICT", message: `${m}: item ${itemId} is already closed; restore it first or remember the new text` });
    const sources = [...new Set([...(JSON.parse(old.source_event_ids) as string[]), ...(optStrArray(p, "source_event_ids", m) ?? [])])];
    return this.remember(caller, {
      ...(p.agent !== undefined ? { agent: p.agent } : {}),
      text,
      session_id: optStr(p, "session_id", m) ?? "owner-edit",
      source_event_ids: sources,
      supersedes: itemId,
      scope: old.scope,
      sensitivity: old.sensitivity,
      ...this.#factOf(itemId), // D1: the new wording stays a value of the same fact
    });
  }

  /** A queued owner change (design 6.5: risky ones wait until the thing is not in use). */
  async #queue(agent: string, ref: string, what: string): Promise<{ text: string; job_id: string; queued: true }> {
    const svc = nodeBackground().service;
    if (!svc) throw new CoreError({ code: "E_UNAVAILABLE", message: "Background work is not running on this machine, so nothing was changed. Try again later.", retryable: true });
    const jobId = await svc.enqueueOwnerChange({ for_agent: agent, ref });
    this.kick();
    return { text: `I will do it as soon as ${what} is not in use; you will see it under Changes made in the background (${changeRef(jobId)}).`, job_id: jobId, queued: true };
  }

  async #notes(agent: string, by?: string): Promise<Notes> {
    const home = await this.#home(agent);
    const append = stampBy(this.#opts.append, by);
    return new Notes({
      home,
      append: async (events) => {
        await append(events.map((e) => ({ kind: e.kind, agent_id: agent, session_id: null, turn_id: null, sensitivity: e.sensitivity, payload: e.payload })) as never);
      },
      ...(this.#opts.now !== undefined ? { now: () => new Date(this.#opts.now!()) } : {}),
    });
  }

  async #skills(agent: string, by?: string): Promise<SkillStore> {
    const home = await this.#home(agent);
    const append = stampBy(this.#opts.append, by);
    return new SkillStore({
      home,
      append: async (events) => {
        await append(events.map((e) => ({ kind: e.kind, agent_id: agent, session_id: null, turn_id: null, sensitivity: e.sensitivity ?? "internal", payload: e.payload })) as never);
      },
    });
  }

  /** One notes op on the entry a note ref names (Hermes learning_mutations _mutate_memory: resolved again at write time). */
  async #noteOp(agent: string, ref: Extract<MemoryRef, { kind: "note" }>, text: string | undefined): Promise<{ text: string }> {
    if (ref.agent !== agent) throw new CoreError({ code: "E_FORBIDDEN", message: `That note belongs to ${ref.agent}; only ${ref.agent} can change it.` });
    if (ref.file === "user") throw new CoreError({ code: "E_BAD_REQUEST", message: "Your profile (file user) is shared by every agent on this machine: change it with the notes tool, file user." });
    const notes = await this.#notes(agent);
    const entries = notesEntries(await notes.read(ref.file));
    const at = locateNote(entries, ref);
    if (at < 0) throw new CoreError({ code: "E_NOT_FOUND", message: "That note is not there any more (it was changed or removed). List the notes again for the current refs." });
    const r = await notes.apply(text === undefined ? { action: "remove", file: ref.file, old_text: entries[at]! } : { action: "replace", file: ref.file, old_text: entries[at]!, text });
    return { text: text === undefined ? `Removed the note: ${r.text}` : `Changed the note: ${r.text}` };
  }

  /**
   * bus memory.manage {action: list|lessons|history|conflicts|keep|forget|edit|restore|undo, ref?, text?, query?, subject?,
   * kind?, days?, session_id?}: the chat tool memory_manage.
   */
  async manage(caller: string, params: unknown): Promise<{ text: string; rows?: MemoryRow[]; [k: string]: unknown }> {
    const m = "memory.manage";
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const action = p.action;
    if (action === "list") {
      const q: MemoryListQuery = { agent };
      const query = optStr(p, "query", m);
      if (query !== undefined) q.query = query;
      const rows = [...(await this.#itemRows(q)), ...(await this.#noteRows(q)), ...(await this.#skillRows(q))];
      const text = rows.length ? rows.map((r) => `${r.ref}${r.state && r.state !== "open" && r.state !== "active" ? ` (${r.state})` : ""}: ${r.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n") : "(nothing remembered yet)";
      return { text, rows };
    }
    if (action === "lessons") {
      // "what did you learn this week?" lists open lessons in the window with used/helped/hurt counts
      const days = optInt(p, "days", m, 365) ?? 7;
      const lessons = listLessons(this.db, { agent_id: agent, days, now: this.#now() }).map((l) => ({
        ...l,
        ref: itemRef(l.item_id),
      }));
      const text = lessons.length
        ? lessons
            .map(
              (l) =>
                `${l.ref} (used ${l.used}, helped ${l.helped}, hurt ${l.hurt}): ${l.text.replace(/\s+/g, " ").slice(0, 160)}`,
            )
            .join("\n")
        : `No lessons learned in the last ${days} ${days === 1 ? "day" : "days"}.`;
      return { text, lessons };
    }
    if (action === "history") {
      // "what was the owner's timezone over time": every value of the fact, with when it was true
      const subject = factKeyOf(optStr(p, "subject", m));
      const kindRaw = optStr(p, "kind", m);
      const kind = kindRaw === undefined || kindRaw.trim() === "" ? undefined : factKeyOf(kindRaw);
      if (subject === null || kind === null) throw bad(`${m}: history needs a subject (and maybe a kind), a few lowercase words such as owner and timezone`);
      const facts = this.#factHistory(agent, subject, kind);
      const day = (t: string) => t.slice(0, 10);
      const text = facts.length
        ? facts.map((f) => `${f.ref} ${f.subject} ${f.kind}, ${day(f.valid_from)} to ${f.valid_to === null ? "now" : day(f.valid_to)}: ${f.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")
        : `Nothing remembered about ${subject}${kind !== undefined ? ` ${kind}` : ""} over time.`;
      return { text, facts };
    }
    if (action === "conflicts") return this.#conflictsText(agent);
    if (action === "keep") return this.#keep(caller, agent, p);
    if (action !== "forget" && action !== "edit" && action !== "restore" && action !== "undo") throw bad(`${m}: action must be list, lessons, history, conflicts, keep, forget, edit, restore or undo`);
    const ref = parseRef(p.ref);
    if (!ref) throw bad(`${m}: ref must be one from the list or the Memory page (item:..., note:..., skill:..., change:...)`);
    const text = optStr(p, "text", m);
    const sessionId = optStr(p, "session_id", m);
    if (action === "edit" && (text === undefined || text.trim() === "")) throw bad(`${m}: edit needs the new text`);
    switch (ref.kind) {
      case "item": {
        if (action === "forget") {
          const r = await this.forget(caller, { item_id: ref.item_id, reason: optStr(p, "reason", m) ?? "forgotten by the owner", ...(sessionId ? { session_id: sessionId } : {}) });
          return { text: `Forgotten: ${itemRef(ref.item_id)} is no longer used. The record of the chat it came from is kept.`, ...r };
        }
        if (action === "edit") {
          const r = await this.edit(caller, { item_id: ref.item_id, text, ...(sessionId ? { session_id: sessionId } : {}) });
          return { text: `Changed: ${itemRef(ref.item_id)} is now ${itemRef(r.item_id)}.`, ...r };
        }
        if (action === "restore" || action === "undo") {
          const old = this.#item(ref.item_id);
          if (!old || (old.agent_id !== null && old.agent_id !== agent)) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${ref.item_id} not found` });
          if (old.valid_to === null || old.valid_to > new Date(this.#now()).toISOString()) return { text: `${itemRef(ref.item_id)} is in use already; nothing to restore.` };
          // The background agent restores for the agent named (the sleep / failure-note undo), never as its own item
          const r = await this.remember(caller, { ...(p.agent !== undefined ? { agent: p.agent } : {}), text: old.text, session_id: sessionId ?? "owner-restore", source_event_ids: JSON.parse(old.source_event_ids) as string[], scope: old.scope, sensitivity: old.sensitivity, ...this.#factOf(ref.item_id) });
          return { text: `Restored as ${itemRef(r.item_id)}.`, ...r };
        }
        break;
      }
      case "note": {
        if (action === "forget") return this.#noteOp(agent, ref, undefined);
        if (action === "edit") return this.#noteOp(agent, ref, text);
        throw bad(`${m}: a removed note cannot be restored from here; say the text and it is added again`);
      }
      case "skill": {
        if (action === "forget") return this.#queue(agent, `${skillRef(ref.name)} retire`, ref.name);
        if (action === "restore" || action === "undo") return this.#queue(agent, `${skillRef(ref.name)} restore`, ref.name);
        throw bad(`${m}: a skill's text is changed with the skills tool, not here`);
      }
      case "change": {
        if (action !== "undo") throw bad(`${m}: a change made in the background can only be undone`);
        const row = this.db.stmt("SELECT job_id, ref FROM bg_jobs WHERE job_id = ?").get(ref.job_id) as { job_id: string; ref: string } | undefined;
        if (!row) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: no background change ${ref.job_id}` });
        return this.#queue(agent, `undo ${ref.job_id}`, row.ref.split(" ")[0]?.replace(/^skill:/, "") || "it");
      }
    }
    throw bad(`${m}: ${String(action)} does not apply to that ref`);
  }

  /** The skill_health row of a skill (skill_health projection), or undefined. */
  #health(skill: string): Record<string, unknown> | undefined {
    try {
      return this.db.stmt("SELECT * FROM skill_health WHERE skill = ?").get(skill) as Record<string, unknown> | undefined;
    } catch {
      return undefined;
    }
  }

  /** bus skill.health {action: status|try_again|rollback|repair|relearn|retire, skill}: the chat tool skill_health. */
  async skillHealth(caller: string, params: unknown): Promise<{ text: string; [k: string]: unknown }> {
    const m = "skill.health";
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
    const raw = reqStr(p, "skill", m);
    const skill = raw.startsWith("skill:") ? raw.slice(6) : raw;
    const ref = parseRef(skillRef(skill));
    if (!ref || ref.kind !== "skill") throw bad(`${m}: skill must be a skill name from the list or the Memory page`);
    const action = p.action;
    const h = this.#health(skill);
    if (action === "status") {
      if (!h) return { text: `${skill}: no runs recorded yet.`, skill };
      const held = typeof h.held_since === "string" && h.held_since !== "";
      const parts = [`${skill}: ${String(h.state)}`, `${Number(h.good_runs ?? 0)} of ${Number(h.runs ?? 0)} runs worked`];
      if (h.last_run_at) parts.push(`last run ${String(h.last_run_at)}`);
      if (held) parts.push(`on hold since ${String(h.held_since)} (it failed the same way twice); say "try again" to lift the hold`);
      if (Number(h.retired ?? 0) === 1) parts.push("retired");
      if (h.cause) parts.push(`cause: ${String(h.cause)}`);
      return { text: parts.join(", "), skill, health: h };
    }
    if (action === "try_again") {
      if (!h || !(typeof h.held_since === "string" && h.held_since !== "")) return { text: `${skill} is not on hold; it runs as usual.`, skill };
      const payload: Record<string, unknown> = { skill, reason: "owner_try_again", ...(typeof h.hold_fp === "string" ? { fp: h.hold_fp } : {}), by: by ?? "owner" };
      const [rec] = await this.#opts.append([{ kind: "skill_hold_lifted", agent_id: agent, session_id: optStr(p, "session_id", m) ?? null, sensitivity: "internal", payload } as never]);
      this.kick();
      return { text: `The hold on ${skill} is lifted: it will be tried once more.`, skill, event_id: (rec as { event_id?: string } | undefined)?.event_id };
    }
    if (action === "rollback" || action === "repair" || action === "relearn" || action === "retire") return this.#queue(agent, `${skillRef(skill)} ${action}`, skill);
    throw bad(`${m}: action must be status, try_again, rollback, repair, relearn or retire`);
  }

  /**
   * bus memory.owner_change {agent, ref, job_id} (background only): applies one queued owner change when the skill is not in
   * use (design 6.4: re-check in use right before the write; a skill in use answers `waiting` and nothing is written).
   * restore = back from `.archive` (one skill_write create), retire = SkillStore archive (one skill_write archive),
   * undo <job> = the opposite of an earlier restore / retire. Rollback runs in the background agent through learn.health_rollback
   * ; repair and re-learn need the owner (they are listed, never guessed).
   */
  async ownerChange(caller: string, params: unknown): Promise<{ status: "applied" | "waiting" | "needs_attention" | "skipped"; line: string }> {
    const m = "memory.owner_change";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
    let ref = reqStr(p, "ref", m).trim();
    const undo = /^undo (\S+)$/.exec(ref);
    if (undo) {
      const row = this.db.stmt("SELECT ref FROM bg_jobs WHERE job_id = ?").get(undo[1]!) as { ref: string } | undefined;
      const was = row ? /^skill:(\S+) (restore|retire)$/.exec(row.ref) : null;
      if (!was) return { status: "needs_attention", line: `cannot undo ${undo[1]} by itself (${row?.ref ?? "unknown change"}): tell me what to put back` };
      ref = `skill:${was[1]} ${was[2] === "restore" ? "retire" : "restore"}`;
    }
    const sm = /^skill:(\S+) (restore|retire|repair|relearn|rollback)$/.exec(ref);
    if (!sm) return { status: "skipped", line: `unknown owner change: ${ref}` };
    const name = sm[1]!;
    const act = sm[2]!;
    if (nodeBackground().gate.inUse(`skill:${name}`)) return { status: "waiting", line: `${name} is in use` };
    if (act === "repair" || act === "relearn") return { status: "needs_attention", line: `${name}: to ${act === "repair" ? "repair" : "re-learn"} it, show it again on the Learned skills page (Watch me)` };
    if (act === "rollback") return { status: "skipped", line: `${name}: rollback runs as health_rollback` };
    const store = await this.#skills(agent, by);
    if (act === "retire") {
      const rows = await store.rows();
      if (!rows.some((r) => r.name === name && r.state === "active")) return { status: "skipped", line: `${name} is not active; nothing to retire` };
      await store.manage({ action: "archive", name } as never);
      this.kick();
      return { status: "applied", line: `retired skill ${name} (moved to the archive; files kept)` };
    }
    const archived = (await store.rows()).filter((r) => r.name === name && r.state === "archived").sort((a, b) => a.path.localeCompare(b.path));
    const last = archived[archived.length - 1];
    if (!last) return { status: "skipped", line: `${name} is not in the archive` };
    const root = path.dirname(path.dirname(last.path));
    const dest = path.join(root, name);
    if (fs.existsSync(dest)) return { status: "needs_attention", line: `${name}: a skill with that name is already there; nothing was moved` };
    // one ledgered write before the files change (SkillStore's rule), then one atomic rename back out of .archive
    await stampBy(this.#opts.append, by)([{ kind: "skill_write", agent_id: agent, session_id: null, sensitivity: "internal", payload: { skill: name, op: "create", why: "restored from the archive by the owner", from: path.relative(root, last.path).split(path.sep).join("/") } } as never]);
    fs.renameSync(last.path, dest);
    this.kick();
    return { status: "applied", line: `restored skill ${name} from the archive` };
  }

  // ---- the background skill-health review (design 5.3, 6.2, 6.9) ----

  /** skill_write events of one skill with seq > fromSeq (one filtered core read; none when node.db saw no skill_write since). */
  async #skillWrites(skill: string, fromSeq: number): Promise<Array<SkillWrite & { seq: number }>> {
    const any = this.db.stmt("SELECT seq FROM ledger_events WHERE kind = 'skill_write' AND seq > ? ORDER BY seq LIMIT 1").get(fromSeq) as { seq: number | bigint } | undefined;
    if (any === undefined) return [];
    const from = Number(any.seq);
    const filtered = (this.#opts.read as ReadFn & { filtered?: FilteredRead }).filtered;
    const res = filtered ? await filtered(from, 500, { kinds: ["skill_write"] }) : await this.#opts.read(from, 1000);
    const events = Array.isArray(res) ? res : ((res as { events?: LedgerEvent[] })?.events ?? []);
    const out: Array<SkillWrite & { seq: number }> = [];
    for (const ev of events) {
      const pl = (ev.payload ?? {}) as Record<string, unknown>;
      if (ev.kind !== "skill_write" || pl.skill !== skill || typeof pl.op !== "string") continue;
      const by = typeof pl.by === "string" && pl.by !== "" ? pl.by : ev.agent_id ?? undefined;
      out.push({ seq: ev.seq, op: pl.op, at: ev.ts, ...(by ? { by } : {}), ...(typeof pl.version === "number" ? { version: pl.version } : {}) });
    }
    return out;
  }

  /** The head of the skill's SKILL.md in the home of the agent that ran it, and its learned step count; nothing when not found. */
  async #skillText(agent: string | null, skill: string): Promise<{ head?: string; steps?: number }> {
    if (!agent || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(skill)) return {};
    try {
      const text = await fs.promises.readFile(path.join(await this.#home(agent), "skills", skill, "SKILL.md"), "utf8");
      const out: { head?: string; steps?: number } = { head: redactSensitiveText(text.slice(0, 400)) };
      const block = /```json trellis-learned\s*\n([\s\S]*?)```/.exec(text)?.[1];
      if (block) {
        const steps = (JSON.parse(block) as { steps?: unknown }).steps;
        if (Array.isArray(steps)) out.steps = steps.length;
      }
      return out;
    } catch {
      return {};
    }
  }

  /** One skill's review facts from the skill_health projection (skill_runs.ts skillHealth / whatChanged / skillFailures). */
  async #reviewFacts(h: SkillHealthRow): Promise<SkillReviewFacts> {
    const skill = h.skill;
    const B = skillRun(this.db, h.first_bad_run!) as (SkillRunRow & { agent_id?: string | null }) | undefined;
    const G = h.last_good_run ? skillRun(this.db, h.last_good_run) : undefined;
    const runs = skillRuns(this.db, skill);
    const since = B ? runs.filter((r) => Number(r.seq) >= Number(B.seq)) : [];
    const uniq = (xs: Array<string | null | undefined>): string[] => [...new Set(xs.filter((x): x is string => typeof x === "string" && x !== ""))];
    const writes = await this.#skillWrites(skill, Number(G?.seq ?? B?.seq ?? 0));
    const between = G && B ? writes.filter((w) => w.seq > Number(G.seq) && w.seq <= Number(B.seq)) : [];
    const after = B ? writes.filter((w) => w.seq > Number(B.seq)) : [];
    const edits = between.filter((w) => w.op !== "archive" && w.op !== "create");
    const edit = edits[edits.length - 1];
    const firstJudged = runs.find((r) => r.judged !== "");
    const text = await this.#skillText(B?.agent_id ?? null, skill);
    const missing = new Set(since.filter((r) => r.judged === "bad" && Number(r.missing_target) === 1 && r.failed_step !== null && r.failed_step !== undefined).map((r) => r.failed_step));
    return {
      skill,
      state: h.state,
      first_bad_run: h.first_bad_run!,
      first_bad_at: B?.at ?? null,
      last_good_at: G?.at ?? null,
      first_run_at: firstJudged?.at ?? null,
      changes: G && B ? whatChanged(G, B, between) : [],
      edit: edit ? { at: edit.at, by: edit.by ?? null } : null,
      // every skill write keeps the replaced version first (skills versions.ts keepBefore, repair.ts keptStepsPath)
      older_version: !!G && !!B && (edits.length > 0 || (G.steps_version != null && B.steps_version != null && G.steps_version !== B.steps_version)),
      steps_total: text.steps ?? null,
      steps_missing: missing.size,
      machines_failing: uniq(since.filter((r) => r.judged === "bad").map((r) => r.machine)),
      machines_working: uniq(since.filter((r) => r.judged === "good").map((r) => r.machine)),
      repaired: after.some((w) => w.op !== "archive" && w.op !== "create" && w.op !== "rollback"),
      failures: skillFailures(this.db, skill).map((f) => ({ count: f.count, error_text: f.error_text, failed_step: f.failed_step, failed_step_text: f.failed_step_text, first_at: f.first_at, last_at: f.last_at })),
      good_error: null,
      bad_error: B?.error_text ?? null,
      skill_head: text.head ?? null,
    };
  }

  /**
   * bus skill.health_facts {skill?, limit?} (background only): the review facts of the skills whose first bad run has no review
   * yet (broken_after_working, then never_worked; retired skills never), at most `limit` (default MAX_REVIEWS_PER_PASS).
   */
  async healthFacts(caller: string, params: unknown): Promise<{ facts: SkillReviewFacts[] }> {
    const m = "skill.health_facts";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const raw = optStr(p, "skill", m);
    const one = raw?.startsWith("skill:") ? raw.slice(6) : raw;
    const limit = optInt(p, "limit", m, 50) ?? MAX_REVIEWS_PER_PASS;
    const rows = this.db
      .stmt(
        "SELECT * FROM skill_health WHERE state IN ('broken_after_working', 'never_worked') AND retired = 0 AND first_bad_run IS NOT NULL " +
          "AND (review_for IS NULL OR review_for <> first_bad_run)" +
          (one !== undefined ? " AND skill = ?" : "") +
          " ORDER BY CASE state WHEN 'broken_after_working' THEN 0 ELSE 1 END, updated_at, skill LIMIT ?",
      )
      .all(...(one !== undefined ? [one] : []), BigInt(limit)) as unknown as SkillHealthRow[];
    const facts: SkillReviewFacts[] = [];
    for (const h of rows) facts.push(await this.#reviewFacts(h));
    return { facts };
  }

  /**
   * bus skill.health_review {skill, first_bad_run, cause, action, why?, by} (background only): one skill_health_review event (the
   * projection copies it into skill_health.cause / action). A review of a streak that is over is not written ({stale: true}).
   */
  async healthReview(caller: string, params: unknown): Promise<{ event_id?: string; stale?: true }> {
    const m = "skill.health_review";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const skill = reqStr(p, "skill", m);
    const firstBad = reqStr(p, "first_bad_run", m);
    const action = reqStr(p, "action", m);
    if (!HEALTH_ACTIONS.has(action)) throw bad(`${m}: action must be one of ${[...HEALTH_ACTIONS].join(", ")}`);
    const by = reqStr(p, "by", m);
    if (by !== "rules" && by !== "model") throw bad(`${m}: by must be rules or model`);
    const h = this.#health(skill);
    if (!h || h.first_bad_run !== firstBad) return { stale: true };
    const why = optStr(p, "why", m);
    // The cause and why may quote error text or a model answer; they show on the owner's pages
    const payload: SkillHealthReviewPayload = {
      skill,
      first_bad_run: firstBad,
      cause: redactSensitiveText(reqStr(p, "cause", m)).slice(0, 200),
      action: action as SkillHealthReviewPayload["action"],
      ...(why ? { why: redactSensitiveText(why).slice(0, 300) } : {}),
      by,
    };
    const [rec] = await this.#opts.append([{ kind: "skill_health_review", agent_id: BACKGROUND_WRITER, session_id: null, sensitivity: "internal", payload } as never]);
    this.kick();
    return { event_id: (rec as { event_id?: string } | undefined)?.event_id };
  }

  /** bus memory.agents {} (background only): every agent with memory, notes or runs on this machine (never background). */
  async agents(caller: string, _params?: unknown): Promise<{ agents: string[] }> {
    backgroundOnly(caller, "memory.agents");
    const rows = this.db
      .stmt(
        "SELECT agent_id FROM memory_items WHERE agent_id IS NOT NULL UNION SELECT agent_id FROM ledger_events WHERE agent_id IS NOT NULL " +
          "AND kind IN ('user_msg', 'assistant_msg', 'memory_write', 'skill_run', 'skill_write') ORDER BY agent_id",
      )
      .all() as Array<{ agent_id: string }>;
    const agents: string[] = [];
    for (const { agent_id } of rows) {
      if (agent_id === BACKGROUND_WRITER) continue;
      try {
        validateAgentName(agent_id);
        agents.push(agent_id);
      } catch {
        /* not an agent name (a system writer): no memory to clean */
      }
    }
    return { agents };
  }

  // ---- D2: the save check's reads and writes, and the owner's answer to a conflict ----

  #nowIso(): string {
    return new Date(this.#now()).toISOString();
  }

  /** An item of `agent` as the save check sees it (null: none, or another agent's). */
  #checkItem(itemId: string, agent: string, nowIso: string): (SaveCheckItem & { rid: number }) | null {
    const r = this.db.stmt("SELECT rowid AS rid, item_id, agent_id, text, valid_to, sensitivity FROM memory_items WHERE item_id = ?").get(itemId) as
      | { rid: number | bigint; item_id: string; agent_id: string | null; text: string; valid_to: string | null; sensitivity: string }
      | undefined;
    if (!r || r.agent_id !== agent) return null;
    return { rid: Number(r.rid), item_id: r.item_id, text: r.text, open: r.valid_to === null || r.valid_to > nowIso, sensitivity: r.sensitivity, ...this.#factOf(r.item_id) };
  }

  /**
   * bus memory.save_check_facts {agent, item_id} (background only, D2): what the save check of one new item needs. `item`: the
   * item (absent when it is not this agent's); `duplicate_of`: an OLDER open item of the same agent with the same normalised
   * text (memory/src/text.ts normaliseText; exact duplicate, no model needed); `similar`: up to 10 older open items that
   * memory.recall finds for the item's text, best first, with recall's score. Only older items: a check judges the new item
   * against what was known before it, so two checks of a pair never close both sides.
   */
  async saveCheckFacts(caller: string, params: unknown): Promise<{ item?: SaveCheckItem; duplicate_of?: SaveCheckItem; similar: Array<SaveCheckItem & { score: number }> }> {
    const m = "memory.save_check_facts";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const nowIso = this.#nowIso();
    const it = this.#checkItem(reqStr(p, "item_id", m), agent, nowIso);
    if (!it) return { similar: [] };
    const { rid, ...item } = it;
    if (!item.open) return { item, similar: [] };
    const norm = normaliseText(item.text);
    const older = this.db
      .stmt("SELECT item_id, text FROM memory_items WHERE agent_id = ? AND rowid < ? AND (valid_to IS NULL OR valid_to > ?) ORDER BY rowid")
      .all(agent, rid, nowIso) as Array<{ item_id: string; text: string }>;
    const twin = older.find((o) => normaliseText(o.text) === norm);
    if (twin) {
      const d = this.#checkItem(twin.item_id, agent, nowIso)!;
      const { rid: _r, ...dup } = d;
      return { item, duplicate_of: dup, similar: [] };
    }
    const similar: Array<SaveCheckItem & { score: number }> = [];
    try {
      // abstain:false: a candidate search, not an answer; D4's answer-time floor would hide the older value an update replaces
      const hits = await this.registry.recall({ text: item.text, k: 30, now: this.#now(), abstain: false } as Parameters<ProviderRegistry["recall"]>[0], { agent_id: agent });
      for (const h of hits) {
        if (similar.length >= 10) break;
        if (h.source !== "item" || h.ref === item.item_id || similar.some((s) => s.item_id === h.ref)) continue;
        const c = this.#checkItem(h.ref, agent, nowIso);
        if (!c || !c.open || c.rid >= rid) continue;
        const { rid: _r, ...cand } = c;
        similar.push({ ...cand, score: h.score });
      }
    } catch (err) {
      throw wireError(err);
    }
    return { item, similar };
  }

  /** Both items of a pair, this agent's and open, or the error the save check gets. */
  #openPair(m: string, agent: string, ids: readonly string[], nowIso: string): SaveCheckItem[] {
    return ids.map((id) => {
      const it = this.#checkItem(id, agent, nowIso);
      if (!it) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${id} not found` });
      if (!it.open) throw new CoreError({ code: "E_CONFLICT", message: `${m}: item ${id} is not in use any more` });
      const { rid: _r, ...item } = it;
      return item;
    });
  }

  /**
   * bus memory.flag_conflict {agent, a, b, why} (background only, D2 decision 2): one ledger event memory_conflict {a, b, why,
   * by: background} as that agent's; the projection adds one memory_conflicts row. Both items stay open (VAOS librarian
   * rule: flag both sides, never delete a side); the owner settles it in chat (memory_manage keep). A pair already flagged
   * is not written again ({flagged: false}).
   */
  async flagConflict(caller: string, params: unknown): Promise<{ flagged: boolean; event_id?: string }> {
    const m = "memory.flag_conflict";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const a = reqStr(p, "a", m);
    const b = reqStr(p, "b", m);
    if (a === b) throw bad(`${m}: a and b must be two different items`);
    const nowIso = this.#nowIso();
    const pair = this.#openPair(m, agent, [a, b], nowIso);
    if (memoryConflicts(this.db, { nowIso, open_only: false, item: a }).some((c) => c.a === b || c.b === b)) return { flagged: false };
    // Why may quote the items or a model answer; it shows on the owner's pages
    const why = redactSensitiveText(optStr(p, "why", m) ?? "").slice(0, 200);
    const sensitivity: Sensitivity = pair.some((x) => x.sensitivity === "secret") ? "secret" : "internal";
    try {
      const [rec] = await appendAndIndex(
        this.db,
        [{ kind: MEMORY_CONFLICT_KIND, agent_id: agent, session_id: null, sensitivity, payload: { a, b, why, by: BACKGROUND_WRITER } } as never],
        { append: this.#opts.append, ...(this.#opts.now !== undefined ? { now: this.#opts.now } : {}) },
      );
      this.kick();
      return { flagged: true, event_id: rec!.event_id };
    } catch (err) {
      throw wireError(err);
    }
  }

  /**
   * bus memory.set_fact {agent, item_id, subject, kind} (background only, D2): puts D1's subject + kind on an open item (one
   * memory_write op update; the projection fills memory_facts). Not written when the item already holds that fact, or when
   * another open item of the agent holds it ({set: false}): D1 allows one open value per fact, and the save check settles
   * the old value first (update closes it; a conflict keeps both, so neither gets the fact).
   */
  async setFact(caller: string, params: unknown): Promise<{ set: boolean; event_id?: string }> {
    const m = "memory.set_fact";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const itemId = reqStr(p, "item_id", m);
    const subject = factKeyOf(reqStr(p, "subject", m));
    const kind = factKeyOf(reqStr(p, "kind", m));
    if (subject === null || kind === null) throw bad(`${m}: subject and kind are a few lowercase words, for example owner and timezone`);
    const nowIso = this.#nowIso();
    const [item] = this.#openPair(m, agent, [itemId], nowIso);
    if (item!.subject === subject && item!.kind === kind) return { set: false };
    const other = this.db
      .stmt("SELECT item_id FROM memory_facts WHERE agent_id = ? AND subject = ? AND kind = ? AND item_id <> ? AND (valid_to IS NULL OR valid_to > ?) LIMIT 1")
      .get(agent, subject, kind, itemId, nowIso);
    if (other !== undefined) return { set: false };
    try {
      const [rec] = await appendAndIndex(
        this.db,
        [{ kind: "memory_write", agent_id: agent, session_id: null, sensitivity: item!.sensitivity as Sensitivity, payload: { item_id: itemId, op: "update", subject, kind, by: BACKGROUND_WRITER } } as never],
        { append: this.#opts.append, ...(this.#opts.now !== undefined ? { now: this.#opts.now } : {}) },
      );
      this.kick();
      return { set: true, event_id: rec!.event_id };
    } catch (err) {
      throw wireError(err);
    }
  }

  // ---- D3: the nightly sleep pass's reads and its one new write ----

  /**
   * bus memory.sleep_input {agent, since?, until?} (background only, D3): what one agent's sleep pass reads. `turns`: the
   * owner turns in [since, until) (default: since this agent's last done sleep job, at most SLEEP_MAX_DAYS back, else the
   * last 24 h; until now), each with its reply; never the background agent's. `stale`: open items with importance above the
   * floor that no turn recalled (outcomes.recall_ids) and nothing wrote for SLEEP_STALE_DAYS.
   */
  async sleepInput(caller: string, params: unknown): Promise<{ since: string; until: string; turns: SleepTurn[]; stale: SleepStaleItem[] }> {
    const m = "memory.sleep_input";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const now = this.#now();
    const iso = (t: number) => new Date(t).toISOString();
    const until = optStr(p, "until", m) ?? iso(now);
    const since =
      optStr(p, "since", m) ??
      (() => {
        const last = bgLastDoneFor(this.db, "sleep", agent);
        const t = last !== null && Number.isFinite(Date.parse(last)) ? Math.max(Date.parse(last), now - SLEEP_MAX_DAYS * DAY) : now - DAY;
        return iso(Math.min(t, now - 60_000));
      })();
    if (agent === BACKGROUND_WRITER) return { since, until, turns: [], stale: [] };
    try {
      await this.sync().catch(() => undefined);
      return { since, until, turns: await this.#sleepTurns(agent, since, until), stale: this.#staleItems(agent, now) };
    } catch (err) {
      throw wireError(err);
    }
  }

  async #sleepTurns(agent: string, since: string, until: string): Promise<SleepTurn[]> {
    const first = this.db.stmt("SELECT MIN(seq) AS s FROM ledger_events WHERE agent_id = ? AND kind = 'user_msg' AND ts >= ? AND ts < ?").get(agent, since, until) as
      | { s: number | bigint | null }
      | undefined;
    if (first?.s === null || first?.s === undefined) return [];
    const filtered = (this.#opts.read as ReadFn & { filtered?: FilteredRead }).filtered;
    const turns: SleepTurn[] = [];
    const open = new Map<string, SleepTurn>();
    let from = Number(first.s);
    for (let pages = 0; pages < 200 && turns.length < SLEEP_MAX_TURNS; pages++) {
      const res = filtered ? await filtered(from, 500, { agent_id: agent, kinds: ["user_msg", "assistant_msg"] }) : await this.#opts.read(from, 500);
      const events = Array.isArray(res) ? res : ((res as { events?: LedgerEvent[] })?.events ?? []);
      let past = false;
      for (const ev of events) {
        if (ev.agent_id !== agent || (ev.kind !== "user_msg" && ev.kind !== "assistant_msg")) continue;
        const key = ev.session_id ?? "";
        if (ev.kind === "user_msg") {
          if (ev.ts >= until) {
            past = true;
            break;
          }
          if (ev.ts < since) {
            open.delete(key);
            continue;
          }
          const pl = (ev.payload ?? {}) as { trigger?: unknown };
          const t: SleepTurn = { event_id: ev.event_id, session_id: ev.session_id ?? null, ts: ev.ts, text: userTextOf(ev), reply: "", sensitivity: ev.sensitivity ?? "internal", ...(typeof pl.trigger === "string" ? { trigger: pl.trigger } : {}) };
          turns.push(t);
          open.set(key, t);
          if (turns.length >= SLEEP_MAX_TURNS) break;
        } else {
          if ((ev.payload as { progress?: unknown } | undefined)?.progress === true) continue;
          const cur = open.get(key);
          const text = userTextOf(ev);
          if (cur && text) cur.reply = text;
        }
      }
      if (past || events.length < 500) break;
      from = events[events.length - 1]!.seq + 1;
    }
    return turns;
  }

  #staleItems(agent: string, now: number): SleepStaleItem[] {
    const cutoff = new Date(now - SLEEP_STALE_DAYS * DAY).toISOString();
    const nowIso = new Date(now).toISOString();
    const recalled = new Set<string>();
    for (const r of this.db.stmt("SELECT recall_ids FROM outcomes WHERE agent_id = ? AND ts >= ?").all(agent, cutoff) as Array<{ recall_ids: string }>) {
      try {
        for (const id of JSON.parse(r.recall_ids) as unknown[]) if (typeof id === "string") recalled.add(id.replace(/^item:/, ""));
      } catch {
        /* a bad row recalls nothing */
      }
    }
    const rows = this.db
      .stmt(
        "SELECT i.item_id, i.text, i.importance, i.valid_from, " +
          "(SELECT MAX(le.ts) FROM json_each(i.event_ids) j JOIN ledger_events le ON le.event_id = j.value) AS last_write " +
          "FROM memory_items i WHERE i.agent_id = ? AND (i.valid_to IS NULL OR i.valid_to > ?) AND i.importance > ? ORDER BY i.rowid",
      )
      .all(agent, nowIso, SLEEP_IMPORTANCE_FLOOR) as Array<{ item_id: string; text: string; importance: number; valid_from: string; last_write: string | null }>;
    const out: SleepStaleItem[] = [];
    for (const r of rows) {
      const used = r.last_write ?? r.valid_from;
      if (recalled.has(r.item_id) || used >= cutoff) continue;
      out.push({ item_id: r.item_id, text: redactSensitiveText(r.text).slice(0, 200), importance: Number(r.importance), last_used: used });
      if (out.length >= SLEEP_MAX_STALE) break;
    }
    return out;
  }

  /**
   * bus memory.set_importance {agent, item_id, importance} (background only, D3): one memory_write op update {importance}
   * on an open item of the agent (the projection keeps everything else). Never closes an item. {set: false} when it already
   * has that importance; `from` is the importance before (the sleep pass's undo puts it back).
   */
  async setImportance(caller: string, params: unknown): Promise<{ set: boolean; from: number; event_id?: string }> {
    const m = "memory.set_importance";
    backgroundOnly(caller, m);
    const p = obj(params, m);
    const { agent } = actingFor(caller, p, m);
    const itemId = reqStr(p, "item_id", m);
    const imp = p.importance;
    if (typeof imp !== "number" || !(imp >= 0 && imp <= 1)) throw bad(`${m}: importance must be a number in 0..1`);
    const [item] = this.#openPair(m, agent, [itemId], this.#nowIso());
    const cur = Number((this.db.stmt("SELECT importance FROM memory_items WHERE item_id = ?").get(itemId) as { importance: number }).importance);
    if (Math.abs(cur - imp) < 1e-9) return { set: false, from: cur };
    try {
      const [rec] = await appendAndIndex(
        this.db,
        [{ kind: "memory_write", agent_id: agent, session_id: null, sensitivity: item!.sensitivity as Sensitivity, payload: { item_id: itemId, op: "update", importance: imp, by: BACKGROUND_WRITER } } as never],
        { append: this.#opts.append, ...(this.#opts.now !== undefined ? { now: this.#opts.now } : {}) },
      );
      this.kick();
      return { set: true, from: cur, event_id: rec!.event_id };
    } catch (err) {
      throw wireError(err);
    }
  }

  async #readLedgerEvent(eventId: string): Promise<LedgerEvent | undefined> {
    const row = this.db.stmt("SELECT seq FROM ledger_events WHERE event_id = ?").get(eventId) as { seq: number | bigint } | undefined;
    if (!row) return undefined;
    const res = await this.#opts.read(Number(row.seq), 1).catch(() => null);
    const events = Array.isArray(res) ? res : ((res as { events?: LedgerEvent[] } | null)?.events ?? []);
    return events.find((e) => e.event_id === eventId);
  }

  /** The owner's words of each "from <event id>" in change lines (up to 200 characters, masked); unknown ids are left out. */
  async #fromWords(lines: readonly string[], cache: Map<string, string | null>): Promise<Array<{ event_id: string; words: string }>> {
    const out: Array<{ event_id: string; words: string }> = [];
    for (const l of lines) {
      for (const mt of l.matchAll(EVENT_ID_RE)) {
        const id = mt[1]!.toLowerCase();
        if (out.some((o) => o.event_id === id)) continue;
        if (!cache.has(id)) {
          if (cache.size >= 200) continue;
          const ev = await this.#readLedgerEvent(id);
          const words = ev ? redactSensitiveText(userTextOf(ev).replace(/\s+/g, " ").trim()).slice(0, 200) : null;
          cache.set(id, words);
        }
        const words = cache.get(id);
        if (words) out.push({ event_id: id, words });
      }
    }
    return out;
  }

  /** memory_manage conflicts: the open pairs of this agent, in plain words, with what to say to settle one. */
  #conflictsText(agent: string): { text: string; conflicts: Array<{ a: string; b: string; why: string; flagged_at: string }> } {
    const rows = memoryConflicts(this.db, { agent, nowIso: this.#nowIso() });
    const one = (t: string) => t.replace(/\s+/g, " ").slice(0, 160);
    const text = rows.length
      ? rows.map((c) => `${itemRef(c.a)} and ${itemRef(c.b)} disagree${c.why ? ` (${c.why})` : ""}:\n  ${itemRef(c.a)}: ${one(c.a_text)}\n  ${itemRef(c.b)}: ${one(c.b_text)}`).join("\n") +
        `\nBoth are still used. To settle one, say which to keep, for example: keep ${itemRef(rows[0]!.b)}.`
      : "No conflicts: nothing remembered disagrees.";
    return { text, conflicts: rows.map((c) => ({ a: itemRef(c.a), b: itemRef(c.b), why: c.why, flagged_at: c.flagged_at })) };
  }

  /** memory_manage keep <item ref>: the owner settles every open conflict of that item; the other side is closed (kept in the ledger). */
  async #keep(caller: string, agent: string, p: Record<string, unknown>): Promise<{ text: string; kept?: string; closed?: string[] }> {
    const m = "memory.manage";
    const ref = parseRef(p.ref);
    if (!ref || ref.kind !== "item") throw bad(`${m}: keep needs the item ref to keep, from the conflicts list (item:...)`);
    const nowIso = this.#nowIso();
    const kept = this.#checkItem(ref.item_id, agent, nowIso);
    if (!kept) throw new CoreError({ code: "E_NOT_FOUND", message: `${m}: item ${ref.item_id} not found` });
    if (!kept.open) throw new CoreError({ code: "E_CONFLICT", message: `${itemRef(ref.item_id)} is not in use any more; list the conflicts again.` });
    const rows = memoryConflicts(this.db, { agent, nowIso, item: ref.item_id });
    if (rows.length === 0) return { text: `${itemRef(ref.item_id)} has no open conflict; nothing changed.` };
    const sessionId = optStr(p, "session_id", m);
    const closed: string[] = [];
    for (const c of rows) {
      const other = c.a === ref.item_id ? c.b : c.a;
      if (closed.includes(other)) continue;
      await this.forget(caller, { ...(p.agent !== undefined ? { agent: p.agent } : {}), item_id: other, reason: `the owner kept ${itemRef(ref.item_id)} instead`, ...(sessionId ? { session_id: sessionId } : {}) });
      closed.push(other);
    }
    return {
      text: `Kept ${itemRef(ref.item_id)}. No longer used: ${closed.map(itemRef).join(", ")}. The record of the chat it came from is kept.`,
      kept: itemRef(ref.item_id),
      closed: closed.map(itemRef),
    };
  }

  // ---- the Memory page's rows (read-only; text is masked by memory_http.ts) ----

  #agentsOf(q: MemoryListQuery): string[] {
    if (q.agent) {
      validateAgentName(q.agent);
      return [q.agent];
    }
    return (this.db.stmt("SELECT DISTINCT agent_id FROM memory_items WHERE agent_id IS NOT NULL ORDER BY agent_id").all() as Array<{ agent_id: string }>).map((r) => r.agent_id);
  }

  async #itemRows(q: MemoryListQuery): Promise<MemoryRow[]> {
    const seen = new Set<string>();
    const out: MemoryRow[] = [];
    const nowIso = new Date(this.#now()).toISOString();
    const conflicts = conflictWith(this.db, nowIso); // D2: open conflicts, shown per item (read-only)
    for (const agent of this.#agentsOf(q)) {
      const lq: Parameters<typeof listItems>[1] = { agent_id: agent, now: this.#now(), include_source: true, limit: q.limit ?? 200 };
      if (q.query) lq.query = q.query;
      if (q.include_closed) lq.include_closed = true;
      for (const it of await listItems(this.db, lq)) {
        if (seen.has(it.item_id)) continue;
        seen.add(it.item_id);
        const closed = it.valid_to !== undefined && it.valid_to <= nowIso;
        const src = it.source;
        const who = src?.kind === "user_msg" ? "you said" : src?.kind ? `from ${src.kind.replace(/_/g, " ")}` : "source";
        const source = src ? `${it.agent_id ?? agent} · ${who}${src.ts ? ` on ${src.ts.slice(0, 10)}` : ""}: "${src.head}"` : `${it.agent_id ?? agent} · source event ${it.source_event_ids[0] ?? "unknown"} (not on this machine)`;
        out.push({ ref: itemRef(it.item_id), text: it.text, source, agent: it.agent_id ?? agent, state: closed ? "closed" : "open", since: it.valid_from, scope: it.scope, ...(it.close_reason ? { close_reason: it.close_reason } : {}), ...(it.supersedes ? { supersedes: itemRef(it.supersedes) } : {}), ...(conflicts.has(it.item_id) ? { conflict_with: conflicts.get(it.item_id)!.map(itemRef) } : {}) });
      }
    }
    return out;
  }

  async #noteRows(q: MemoryListQuery): Promise<MemoryRow[]> {
    const out: MemoryRow[] = [];
    for (const agent of this.#agentsOf(q)) {
      const notes = await this.#notes(agent);
      for (const file of ["memory", "user"] as NotesFileName[]) {
        const entries = notesEntries(await notes.read(file).catch(() => ""));
        entries.forEach((e, i) => {
          if (q.query && !e.toLowerCase().includes(q.query.toLowerCase())) return;
          out.push({ ref: noteRef(agent, file, i, e), text: e, source: `${agent} · ${file === "user" ? "your profile" : "notes"}, entry ${i + 1}`, agent, file, state: "open" });
        });
      }
    }
    return out;
  }

  async #skillRows(q: MemoryListQuery): Promise<MemoryRow[]> {
    const out: MemoryRow[] = [];
    for (const agent of this.#agentsOf(q)) {
      const store = await this.#skills(agent);
      for (const r of await store.rows().catch(() => [])) {
        if (q.query && !`${r.name} ${r.description}`.toLowerCase().includes(q.query.toLowerCase())) continue;
        const h = this.#health(r.name);
        const health = h ? `${String(h.state)}${h.held_since ? ", on hold" : ""}` : undefined;
        out.push({
          ref: skillRef(r.name),
          text: r.description || r.name,
          source: `${agent} · ${r.state === "archived" ? "archived skill" : "skill"}${r.version ? ` version ${r.version}` : ""}${h?.last_run_at ? `, last run ${String(h.last_run_at).slice(0, 10)}` : ""}`,
          agent,
          state: r.state,
          name: r.name,
          ...(health ? { health } : {}),
        });
      }
    }
    return out;
  }

  /** Changes made in the background (bg_job_run with changes) and owner changes still waiting. */
  async #changeRows(q: MemoryListQuery): Promise<MemoryRow[]> {
    const limit = q.limit ?? 50;
    const out: MemoryRow[] = [];
    const waiting = this.db.stmt("SELECT job_id, kind, for_agent, ref, state, created_at FROM bg_jobs WHERE kind = 'owner_change' AND state = 'waiting' ORDER BY created_seq DESC LIMIT ?").all(BigInt(limit)) as Array<{ job_id: string; kind: string; for_agent: string | null; ref: string; state: string; created_at: string }>;
    for (const w of waiting) out.push({ ref: changeRef(w.job_id), text: `waiting: ${w.ref}`, source: `asked in chat${w.for_agent ? ` by ${w.for_agent}` : ""} on ${w.created_at.slice(0, 10)}`, state: "waiting", since: w.created_at, ...(w.for_agent ? { agent: w.for_agent } : {}) });
    const seqs = this.db.stmt("SELECT seq FROM ledger_events WHERE kind = 'bg_job_run' ORDER BY seq DESC LIMIT ?").all(BigInt(limit * 3)) as Array<{ seq: number | bigint }>;
    if (seqs.length === 0) return out;
    const from = Number(seqs[seqs.length - 1]!.seq);
    const filtered = (this.#opts.read as ReadFn & { filtered?: FilteredRead }).filtered;
    const res = filtered ? await filtered(from, limit * 3, { kinds: ["bg_job_run"] }) : await this.#opts.read(from, 1000);
    const events = (Array.isArray(res) ? res : ((res as { events?: LedgerEvent[] })?.events ?? [])).filter((e) => e.kind === "bg_job_run");
    const words = new Map<string, string | null>(); // D3: one ledger read per source event
    for (const ev of events.reverse()) {
      const pl = (ev.payload ?? {}) as { job_id?: string; status?: string; changes?: unknown; error?: string };
      const changes = Array.isArray(pl.changes) ? pl.changes.filter((c): c is string => typeof c === "string") : [];
      if (changes.length === 0 || typeof pl.job_id !== "string") continue;
      const job = this.db.stmt("SELECT kind, for_agent FROM bg_jobs WHERE job_id = ?").get(pl.job_id) as { kind: string; for_agent: string | null } | undefined;
      const from = await this.#fromWords(changes, words);
      out.push({ ref: changeRef(pl.job_id), text: changes.join("; "), source: `background work · ${job?.kind ?? "job"} · ${pl.status ?? "done"} on ${ev.ts.slice(0, 10)}`, state: pl.status ?? "done", since: ev.ts, ...(job?.for_agent ? { agent: job.for_agent } : {}), ...(from.length ? { from } : {}) });
      if (out.length >= limit) break;
    }
    return out;
  }

  async #lessonFromNode(itemId: string): Promise<string | undefined> {
    const item = this.db.stmt("SELECT fleet_version, event_ids FROM memory_items WHERE item_id = ?").get(itemId) as
      | { fleet_version: number | null; event_ids: string }
      | undefined;
    if (!item || item.fleet_version === null || item.fleet_version === undefined) return undefined;
    const share = fleetShareOf(this.db, itemId);
    if (typeof share?.from_node === "string" && share.from_node.trim()) return share.from_node.trim();
    let evIds: string[] = [];
    try {
      const parsed = JSON.parse(item.event_ids) as unknown;
      if (Array.isArray(parsed)) evIds = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      evIds = [];
    }
    for (const id of [...evIds].reverse()) {
      const ev = await this.#readLedgerEvent(id);
      const p = (ev?.payload ?? {}) as { from_node?: unknown; source_node?: unknown };
      const node = typeof p.from_node === "string" ? p.from_node.trim() : typeof p.source_node === "string" ? p.source_node.trim() : "";
      if (node) return node;
    }
    return undefined;
  }

  #lessonTaskOutcome(sourceEventIds: readonly string[]): { task: string; result: "ok" | "failed" } | undefined {
    for (const id of sourceEventIds) {
      const direct = this.db.stmt("SELECT goal, result FROM outcomes WHERE event_id = ? LIMIT 1").get(id) as
        | { goal: string; result: string }
        | undefined;
      if (direct) {
        return { task: direct.goal.replace(/\s+/g, " ").trim(), result: direct.result === "done" ? "ok" : "failed" };
      }
      const ev = this.db.stmt("SELECT seq, session_id FROM ledger_events WHERE event_id = ?").get(id) as
        | { seq: number | bigint; session_id: string | null }
        | undefined;
      if (ev?.session_id) {
        const row =
          (this.db
            .stmt("SELECT goal, result FROM outcomes WHERE session_id = ? AND seq >= ? ORDER BY seq ASC LIMIT 1")
            .get(ev.session_id, ev.seq) as { goal: string; result: string } | undefined) ??
          (this.db
            .stmt("SELECT goal, result FROM outcomes WHERE session_id = ? ORDER BY seq DESC LIMIT 1")
            .get(ev.session_id) as { goal: string; result: string } | undefined);
        if (row) {
          return { task: row.goal.replace(/\s+/g, " ").trim(), result: row.result === "done" ? "ok" : "failed" };
        }
      }
    }
    return undefined;
  }

  /** Open lessons ranked by helped - hurt, with source task + result, counts, and shared source machine. */
  async #lessonRows(q: MemoryListQuery): Promise<MemoryRow[]> {
    if (q.agent) validateAgentName(q.agent);
    const limit = q.limit ?? 200;
    const lessons = listLessons(this.db, {
      ...(q.agent ? { agent_id: q.agent } : {}),
      days: 3650,
      now: this.#now(),
      limit: q.query ? 1000 : limit,
    });
    const out: MemoryRow[] = [];
    const needle = q.query?.toLowerCase() ?? "";
    for (const l of lessons) {
      const fromNode = await this.#lessonFromNode(l.item_id);
      const outcome = this.#lessonTaskOutcome(l.source_event_ids);
      const src = outcome ? undefined : sourceHeadOf(this.db, l.source_event_ids);
      const who = l.agent_id ?? "overlord";
      let source: string;
      if (outcome?.task) {
        source = `${who} · task "${outcome.task}" (${outcome.result})${fromNode ? ` · from ${fromNode}` : ""}`;
      } else if (src) {
        const label = src.kind === "user_msg" ? "you said" : src.kind ? `from ${src.kind.replace(/_/g, " ")}` : "source";
        source = `${who} · ${label}${src.ts ? ` on ${src.ts.slice(0, 10)}` : ""}: "${src.head}"${fromNode ? ` · from ${fromNode}` : ""}`;
      } else if (fromNode) {
        source = `from ${fromNode}`;
      } else {
        source = `${who} · lesson`;
      }
      if (needle) {
        const hay = `${l.text} ${source} ${outcome?.task ?? ""} ${fromNode ?? ""} ${itemRef(l.item_id)}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      out.push({
        ref: itemRef(l.item_id),
        text: l.text,
        source,
        ...(l.agent_id ? { agent: l.agent_id } : {}),
        state: "open",
        since: l.valid_from,
        scope: l.scope,
        used: l.used,
        helped: l.helped,
        hurt: l.hurt,
        ...(outcome?.task ? { task: outcome.task, result: outcome.result } : {}),
        ...(fromNode ? { from_node: fromNode } : {}),
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Workflow skills (candidate / kept / retired), with matching-runs provenance and run counts. */
  async #workflowRows(q: MemoryListQuery): Promise<MemoryRow[]> {
    const limit = q.limit ?? 200;
    const needle = q.query?.toLowerCase() ?? "";
    let agents: string[];
    if (q.agent) {
      validateAgentName(q.agent);
      agents = [q.agent];
    } else {
      const set = new Set<string>(this.#agentsOf(q));
      set.add(BACKGROUND_WRITER);
      const evAgents = this.db
        .stmt("SELECT DISTINCT agent_id FROM ledger_events WHERE agent_id IS NOT NULL AND kind IN ('skill_write', 'skill_run') ORDER BY agent_id")
        .all() as Array<{ agent_id: string }>;
      for (const r of evAgents) {
        try {
          validateAgentName(r.agent_id);
          set.add(r.agent_id);
        } catch {
          // ignore non-agent ids
        }
      }
      agents = [...set];
    }

    const roots: Array<{ dir: string; agent: string }> = [];
    const seenDirs = new Set<string>();
    const pushRoot = (dir: string, agent: string) => {
      const abs = path.resolve(dir);
      if (seenDirs.has(abs)) return;
      seenDirs.add(abs);
      roots.push({ dir, agent });
    };
    for (const agent of agents) {
      const store = await this.#skills(agent);
      for (const r of store.roots()) pushRoot(r, agent);
    }
    if (!q.agent) pushRoot(sharedSkillsDir(this.#opts.stateDir), BACKGROUND_WRITER);

    const out: MemoryRow[] = [];
    const seenSkills = new Set<string>();
    for (const { dir, agent } of roots) {
      const usage = await readUsage(usageFile(dir)).catch(() => ({}));
      const active = (await loadSkills(dir).catch(() => ({ skills: [] as Skill[] }))).skills.map((s) => ({ skill: s, archived: false }));
      const archiveRoot = path.join(dir, ARCHIVE_DIR);
      const archived: Array<{ skill: Skill; archived: boolean }> = [];
      let entries: string[] = [];
      try {
        entries = (await fsp.readdir(archiveRoot, { withFileTypes: true }))
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort();
      } catch {
        entries = [];
      }
      for (const e of entries) {
        try {
          const s = await loadSkillDir(path.join(archiveRoot, e));
          archived.push({ skill: s, archived: true });
        } catch {
          // ignore broken archived skill
        }
      }

      for (const { skill: s, archived: isArchived } of [...active, ...archived]) {
        const key = `${isArchived ? "archived" : "active"}:${s.name}`;
        if (seenSkills.has(key)) continue;
        const u = usage[s.name];
        const fm = (s.frontmatter ?? {}) as Record<string, unknown>;
        const meta = fm.metadata && typeof fm.metadata === "object" && !Array.isArray(fm.metadata) ? (fm.metadata as Record<string, unknown>) : {};
        const createdBy = u?.created_by ?? (typeof meta.created_by === "string" ? meta.created_by : typeof fm.created_by === "string" ? fm.created_by : undefined);
        const rawFp = meta.workflow_fingerprint ?? fm.workflow_fingerprint;
        const fp = typeof rawFp === "string" ? rawFp : typeof rawFp === "number" ? String(rawFp) : undefined;
        const isCand = u !== undefined ? u.state === "candidate" : isCandidateSkill(s);
        if (createdBy !== "workflow" && !fp && !isCand) continue;
        seenSkills.add(key);

        const h = this.#health(s.name);
        const goodRuns = Number(h?.good_runs ?? 0);
        const badRuns = Number(h?.bad_runs ?? 0);
        const isRetired = isArchived || u?.state === "archived" || Number(h?.retired ?? 0) === 1 || h?.state === "retired";
        const workflowStatus = isRetired ? "retired" : isCand ? "candidate" : "kept";
        const retiredReason = isRetired && badRuns >= WORKFLOW_RETIRE_FAILS ? "failed twice" : undefined;

        let source = `${agent} · ${isRetired ? "retired workflow skill" : "workflow skill"}`;
        if (fp) {
          const seenRow = this.db
            .stmt("SELECT first_turn, second_turn, first_agent FROM workflow_seen WHERE fingerprint = ?")
            .get(fp) as { first_turn: string; second_turn: string | null; first_agent: string | null } | undefined;
          if (seenRow) {
            const turns = [seenRow.first_turn, seenRow.second_turn].filter((t): t is string => typeof t === "string" && t.length > 0);
            const goals: string[] = [];
            for (const tId of turns) {
              const o = this.db.stmt("SELECT goal FROM outcomes WHERE turn_id = ? LIMIT 1").get(tId) as { goal: string } | undefined;
              if (o?.goal?.trim()) goals.push(o.goal.replace(/\s+/g, " ").trim().slice(0, 100));
            }
            source = goals.length
              ? `${seenRow.first_agent ?? agent} · 2 matching runs ("${goals[0]}")`
              : `${seenRow.first_agent ?? agent} · 2 matching runs`;
          } else {
            source = `${agent} · 2 matching runs`;
          }
        }
        if (s.version) source += ` · version ${s.version}`;
        if (h?.last_run_at) source += `, last run ${String(h.last_run_at).slice(0, 10)}`;

        if (needle) {
          const hay = `${s.name} ${s.description} ${source} ${workflowStatus} ${retiredReason ?? ""}`.toLowerCase();
          if (!hay.includes(needle)) continue;
        }
        out.push({
          ref: skillRef(s.name),
          name: s.name,
          text: s.description || s.name,
          source,
          agent,
          state: isRetired ? "archived" : isCand ? "candidate" : (u?.state ?? "active"),
          workflow_status: workflowStatus,
          used_ok: goodRuns,
          keep_target: WORKFLOW_KEEP_RUNS,
          failed_runs: badRuns,
          ...(retiredReason ? { retired_reason: retiredReason } : {}),
          ...(h?.last_run_at ? { last_run_at: String(h.last_run_at) } : {}),
        });
        if (out.length >= limit) break;
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  /** The Memory page's rows (mission/src/memory/memory_http.ts MemoryReadView); refs from mission/src/memory/refs.ts. */
  readView(): MemoryReadView {
    if (!this.#view) {
      this.#view = {
        items: (q) => this.#itemRows(q),
        notes: (q) => this.#noteRows(q),
        skills: (q) => this.#skillRows(q),
        changes: (q) => this.#changeRows(q),
        lessons: (q) => this.#lessonRows(q),
        workflows: (q) => this.#workflowRows(q),
      };
    }
    return this.#view;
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
    // The head of each item's first source event, its agent and close reason
    const is = optBool(p, "include_source", m);
    if (is !== undefined) q.include_source = is;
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
    if (nodeMemoryView() === this.#view) setNodeMemoryView(null);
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

/** Agent bus methods served by the memory service (agents.ts registers them through registerMemoryBusHandlers). */
export const MEMORY_BUS_METHODS = [
  "memory.recall",
  "memory.remember",
  "history.search",
  "history.grep",
  "history.expand",
  // The background agent's reads and writes for another agent
  "history.turn",
  "capsule.list",
  "capsule.append",
  "outcome.update",
  "notes.write",
  "skill.in_use",
  // The chat tools memory_manage / skill_health and the background agent's owner_change job
  "memory.forget",
  "memory.edit",
  "memory.manage",
  "skill.health",
  "memory.owner_change",
] as const;

/**
 * The background agent's skill-health and clean-up reads and writes. They are listed in agents.ts
 * BUS_EXTENSION_METHODS (background-only extensions), served there from the memory service when no node service
 * offers them (memoryExtensionHandler); every one refuses any caller but the background agent (backgroundOnly).
 */
export const MEMORY_BACKGROUND_METHODS = [
  "skill.health_facts",
  "skill.health_review",
  "memory.agents",
  // The save check (agent-runtime background/save_check.ts)
  "memory.save_check_facts",
  "memory.flag_conflict",
  "memory.set_fact",
  // The nightly sleep pass (agent-runtime background/jobs/sleep.ts)
  "memory.sleep_input",
  "memory.set_importance",
] as const;

/** The memory service's handler of one background extension method, or undefined (not one of them, or no memory service). */
export function memoryExtensionHandler(svc: MemoryService | null, method: string): ((agent: string, params: unknown) => Promise<unknown>) | undefined {
  if (svc === null) return undefined;
  switch (method) {
    case "skill.health_facts":
      return (agent, params) => svc.healthFacts(agent, params);
    case "skill.health_review":
      return (agent, params) => svc.healthReview(agent, params);
    case "memory.agents":
      return (agent, params) => svc.agents(agent, params);
    case "memory.save_check_facts":
      return (agent, params) => svc.saveCheckFacts(agent, params);
    case "memory.flag_conflict":
      return (agent, params) => svc.flagConflict(agent, params);
    case "memory.set_fact":
      return (agent, params) => svc.setFact(agent, params);
    case "memory.sleep_input":
      return (agent, params) => svc.sleepInput(agent, params);
    case "memory.set_importance":
      return (agent, params) => svc.setImportance(agent, params);
    default:
      return undefined;
  }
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
  peer.handle("memory.forget", (params) => svc.forget(agent, params));
  peer.handle("memory.edit", (params) => svc.edit(agent, params));
  peer.handle("memory.manage", (params) => svc.manage(agent, params));
  peer.handle("skill.health", (params) => svc.skillHealth(agent, params));
  peer.handle("memory.owner_change", (params) => svc.ownerChange(agent, params));
}
