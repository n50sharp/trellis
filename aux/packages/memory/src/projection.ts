// Ledger projection into node.db: events, capsules and memory items become chunks (FTS + vectors).
// Specification references:
// - docs/spec/03-architecture.md A5, constitution IV (node.db is a projection, rebuildable from the ledger)
// - docs/spec/05-design.md 3.2 (event kinds user_msg, assistant_msg, tool_call, tool_result, capsule_created,
//   memory_write), 3.4 (node.db tables, projection_cursor)
// - schema/v1/aux-api.json transport.aux_state (deleting node.db and restarting rebuilds the same content)
// - docs/spec/01-prd.md E03-S03 (items carry scope, sensitivity, validity, source event ids)
// - docs/78-v110-design.md section 1 M2 (C4): turn_outcome events -> the derived `outcomes` table (applyOutcome)

import type { LedgerEvent } from "@trellis/aux-sdk";
import { DERIVED_SQL, DERIVED_TABLES, type NodeDb } from "./db.ts";
import { contentText, estimateTokens, flattenFields, normAgent, splitChunks } from "./text.ts";

export type ChunkSource = "event" | "capsule" | "item" | "skill";
export type Origin = "human" | "automation";

/** Ledger read function: events with seq >= fromSeq, at most limit (T033 wraps CoreClient.ledgerRead). */
export type ReadFn = (fromSeq: number, limit: number) => Promise<LedgerEvent[] | { events: LedgerEvent[] }>;

/** Decides a session's origin from one of its events; undefined = no opinion. */
export type OriginFn = (ev: LedgerEvent) => Origin | undefined;

/** Default origin rule: payload.origin if given, automation for cron/job/automation principals, else human. */
export const defaultOriginOf: OriginFn = (ev) => {
  const p = payloadOf(ev);
  if (p.origin === "human" || p.origin === "automation") return p.origin;
  const principal = typeof ev.principal === "string" ? ev.principal : "";
  if (/^(cron|job|automation|rule|hook)[:/]/.test(principal)) return "automation";
  return undefined;
};

const TEXT_KINDS = new Set(["user_msg", "assistant_msg", "tool_call", "tool_result"]);

function payloadOf(ev: LedgerEvent): Record<string, unknown> {
  return ev.payload !== null && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : {};
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

/** Text of an event for its chunk, or "" when the kind carries none. */
export function eventText(ev: LedgerEvent): string {
  const p = payloadOf(ev);
  switch (ev.kind) {
    case "user_msg":
    case "assistant_msg":
      return contentText(p.content);
    case "tool_call": {
      const tool = str(p.tool) ?? "tool";
      return `${tool} ${p.args === undefined ? "" : JSON.stringify(p.args)}`.trim();
    }
    case "tool_result": {
      if (p.content === undefined || p.content === null) return "";
      if (typeof p.content === "string" || Array.isArray(p.content)) return contentText(p.content);
      return JSON.stringify(p.content);
    }
    default:
      return "";
  }
}

interface ChunkMeta {
  agent_id: string | null;
  session_id: string | null;
  seq: number;
  ts: string;
  kind: string;
  sensitivity: string;
  event_id: string;
}

function replaceChunks(db: NodeDb, source: ChunkSource, sourceId: string, text: string, meta: ChunkMeta): void {
  const old = db.stmt("SELECT chunk_id FROM chunks WHERE source = ? AND source_id = ?").all(source, sourceId) as {
    chunk_id: string;
  }[];
  if (old.length > 0) {
    db.embeddings.deleteChunksSync(old.map((o) => o.chunk_id));
    db.stmt("DELETE FROM chunks WHERE source = ? AND source_id = ?").run(source, sourceId);
  }
  const parts = splitChunks(text);
  const prefix = source === "event" ? "ev" : source === "capsule" ? "cap" : source === "item" ? "it" : "sk";
  const ins = db.stmt(
    "INSERT INTO chunks(chunk_id, source, source_id, part, text, tokens, agent_id, session_id, seq, ts, kind, " +
      "sensitivity, event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  parts.forEach((part, i) => {
    ins.run(
      `${prefix}:${sourceId}:${i}`,
      source,
      sourceId,
      i,
      part,
      estimateTokens(part),
      meta.agent_id,
      meta.session_id,
      meta.seq,
      meta.ts,
      meta.kind,
      meta.sensitivity,
      meta.event_id,
    );
  });
}

function upsertSession(db: NodeDb, ev: LedgerEvent, agent: string | null, originOf: OriginFn): void {
  const sid = str(ev.session_id);
  if (sid === null) return;
  const origin = originOf(ev);
  const title = ev.kind === "user_msg" ? contentText(payloadOf(ev).content).slice(0, 80) || null : null;
  db.stmt(
    "INSERT INTO sessions(session_id, agent_id, title, origin, started_at, last_event_seq) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(session_id) DO UPDATE SET " +
      "last_event_seq = MAX(last_event_seq, excluded.last_event_seq), " +
      "title = COALESCE(sessions.title, excluded.title), " +
      "agent_id = COALESCE(sessions.agent_id, excluded.agent_id), " +
      "origin = CASE WHEN ? = 'automation' THEN 'automation' ELSE sessions.origin END",
  ).run(sid, agent, title, origin ?? "human", ev.ts, ev.seq, origin ?? "");
}

function resolveSeq(db: NodeDb, ref: unknown): { id: string | null; seq: number | null } {
  if (typeof ref === "number" && Number.isSafeInteger(ref)) return { id: null, seq: ref };
  if (typeof ref === "string" && ref.length > 0) {
    const row = db.stmt("SELECT seq FROM ledger_events WHERE event_id = ?").get(ref) as { seq: number } | undefined;
    return { id: ref, seq: row?.seq ?? null };
  }
  return { id: null, seq: null };
}

function applyCapsule(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const capsuleId = str(p.capsule_id);
  if (capsuleId === null) return;
  const covers = Array.isArray(p.covers) ? p.covers : [];
  const first = resolveSeq(db, covers[0]);
  const last = resolveSeq(db, covers[covers.length - 1]);
  const fields = p.fields !== null && typeof p.fields === "object" ? p.fields : {};
  const text = str(p.text) ?? str(p.summary) ?? flattenFields(fields);
  const secret = ev.sensitivity === "secret";
  db.stmt(
    "INSERT INTO capsules(capsule_id, level, agent_id, session_id, covers_first, covers_last, covers_first_seq, " +
      "covers_last_seq, children, text, fields_json, model, prompt_version, event_id, seq, ts, sensitivity) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(capsule_id) DO UPDATE SET level = excluded.level, covers_first = excluded.covers_first, " +
      "covers_last = excluded.covers_last, covers_first_seq = excluded.covers_first_seq, " +
      "covers_last_seq = excluded.covers_last_seq, children = excluded.children, text = excluded.text, " +
      "fields_json = excluded.fields_json, model = excluded.model, prompt_version = excluded.prompt_version, " +
      "event_id = excluded.event_id, seq = excluded.seq, ts = excluded.ts, sensitivity = excluded.sensitivity",
  ).run(
    capsuleId,
    str(p.level) ?? "segment",
    agent,
    str(ev.session_id) ?? str(p.session_id),
    first.id,
    last.id,
    first.seq,
    last.seq,
    JSON.stringify(strArray(p.children)),
    secret ? "" : text,
    secret ? "{}" : JSON.stringify(fields),
    str(p.model),
    p.prompt_version === undefined || p.prompt_version === null ? null : String(p.prompt_version),
    ev.event_id,
    ev.seq,
    ev.ts,
    ev.sensitivity,
  );
  if (!secret) {
    replaceChunks(db, "capsule", capsuleId, text, {
      agent_id: agent,
      session_id: str(ev.session_id) ?? str(p.session_id),
      seq: ev.seq,
      ts: ev.ts,
      kind: "capsule_created",
      sensitivity: ev.sensitivity,
      event_id: ev.event_id,
    });
  }
}

interface ItemRow {
  item_id: string;
  agent_id: string | null;
  scope: string;
  project: string | null;
  sensitivity: string;
  text: string;
  confidence: number | null;
  importance: number;
  valid_from: string;
  valid_to: string | null;
  supersedes: string | null;
  source_event_ids: string;
  event_ids: string;
}

const SCOPES = new Set(["node", "project", "fleet"]);
const SENS = new Set(["public", "internal", "secret"]);

function applyMemoryWrite(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const itemId = str(p.item_id);
  const op = str(p.op);
  if (itemId === null || op === null) return;
  const old = db.stmt("SELECT * FROM memory_items WHERE item_id = ?").get(itemId) as ItemRow | undefined;
  const eventIds = old === undefined ? [] : (JSON.parse(old.event_ids) as string[]);
  eventIds.push(ev.event_id);

  if (op === "close" || op === "forget") {
    if (old === undefined) return;
    db.stmt("UPDATE memory_items SET valid_to = ?, close_reason = ?, event_ids = ? WHERE item_id = ?").run(
      str(p.valid_to) ?? ev.ts,
      str(p.reason) ?? op,
      JSON.stringify(eventIds),
      itemId,
    );
    return;
  }
  if (op !== "add" && op !== "update") return;
  if (op === "update" && old === undefined) return;

  const scopeIn = str(p.scope);
  const sensIn = str(p.sensitivity);
  const row = {
    agent_id: old?.agent_id ?? agent,
    scope: scopeIn !== null && SCOPES.has(scopeIn) ? scopeIn : (old?.scope ?? "node"),
    project: str(p.project) ?? old?.project ?? null,
    sensitivity: sensIn !== null && SENS.has(sensIn) ? sensIn : (old?.sensitivity ?? ev.sensitivity ?? "internal"),
    text: typeof p.text === "string" ? p.text : (old?.text ?? ""),
    confidence: num(p.confidence) ?? old?.confidence ?? null,
    importance: num(p.importance) ?? old?.importance ?? 0.5,
    valid_from: str(p.valid_from) ?? old?.valid_from ?? ev.ts,
    valid_to: str(p.valid_to) ?? (op === "update" ? (old?.valid_to ?? null) : null),
    supersedes: str(p.supersedes) ?? old?.supersedes ?? null,
    source_event_ids: (() => {
      const s = strArray(p.source_event_ids);
      return JSON.stringify(s.length > 0 ? s : old === undefined ? [] : (JSON.parse(old.source_event_ids) as string[]));
    })(),
  };
  db.stmt(
    "INSERT INTO memory_items(item_id, agent_id, scope, project, sensitivity, text, confidence, importance, " +
      "valid_from, valid_to, supersedes, source_event_ids, event_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(item_id) DO UPDATE SET scope = excluded.scope, project = excluded.project, " +
      "sensitivity = excluded.sensitivity, text = excluded.text, confidence = excluded.confidence, " +
      "importance = excluded.importance, valid_from = excluded.valid_from, valid_to = excluded.valid_to, " +
      "supersedes = excluded.supersedes, source_event_ids = excluded.source_event_ids, event_ids = excluded.event_ids",
  ).run(
    itemId,
    row.agent_id,
    row.scope,
    row.project,
    row.sensitivity,
    row.text,
    row.confidence,
    row.importance,
    row.valid_from,
    row.valid_to,
    row.supersedes,
    row.source_event_ids,
    JSON.stringify(eventIds),
  );
  if (old === undefined || old.text !== row.text || old.sensitivity !== row.sensitivity) {
    replaceChunks(db, "item", itemId, row.text, {
      agent_id: row.agent_id,
      session_id: str(ev.session_id),
      seq: ev.seq,
      ts: ev.ts,
      kind: "memory_write",
      sensitivity: row.sensitivity,
      event_id: ev.event_id,
    });
  }
}

const OWNER_SIGNALS = new Set(["none", "correction", "thanks"]);

function count(v: unknown): number {
  const n = num(v);
  return n === null || n < 0 ? 0 : Math.round(n);
}

/**
 * C4: one `outcomes` row per turn_id. The first record writes every field; an `update: true` record (the late
 * owner_signal, card C18) changes owner_signal only, or makes the row from its own fields when no first record exists.
 */
function applyOutcome(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const turnId = str(p.turn_id);
  if (turnId === null) return;
  const signalIn = str(p.owner_signal);
  const signal = signalIn !== null && OWNER_SIGNALS.has(signalIn) ? signalIn : "none";
  if (p.update === true) {
    const r = db.stmt("UPDATE outcomes SET owner_signal = ? WHERE turn_id = ?").run(signal, turnId);
    if (Number(r.changes) > 0) return;
  }
  db.stmt(
    "INSERT INTO outcomes(turn_id, session_id, agent_id, mission_id, task_id, goal, result, steps, tools_failed, tokens_in, " +
      "tokens_out, cache_read, cache_write, cost_usd, cache_hit, recall_ids, skills_used, owner_signal, review, ms, event_id, seq, ts) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(turn_id) DO UPDATE SET session_id = excluded.session_id, agent_id = excluded.agent_id, " +
      "mission_id = excluded.mission_id, task_id = excluded.task_id, goal = excluded.goal, result = excluded.result, " +
      "steps = excluded.steps, tools_failed = excluded.tools_failed, tokens_in = excluded.tokens_in, " +
      "tokens_out = excluded.tokens_out, cache_read = excluded.cache_read, cache_write = excluded.cache_write, " +
      "cost_usd = excluded.cost_usd, cache_hit = excluded.cache_hit, recall_ids = excluded.recall_ids, " +
      "skills_used = excluded.skills_used, review = excluded.review, ms = excluded.ms, " +
      "owner_signal = CASE WHEN outcomes.owner_signal = 'none' THEN excluded.owner_signal ELSE outcomes.owner_signal END",
  ).run(
    turnId,
    str(p.session_id) ?? str(ev.session_id),
    normAgent(str(p.agent_id)) ?? agent,
    str(p.mission_id),
    str(p.task_id),
    typeof p.goal === "string" ? p.goal : "",
    str(p.result) ?? "unknown",
    count(p.steps),
    count(p.tools_failed),
    count(p.tokens_in),
    count(p.tokens_out),
    count(p.cache_read),
    count(p.cache_write),
    num(p.cost_usd) ?? 0,
    num(p.cache_hit) ?? 0,
    JSON.stringify(strArray(p.recall_ids)),
    JSON.stringify(strArray(p.skills_used)),
    signal,
    str(p.review),
    count(p.ms),
    ev.event_id,
    ev.seq,
    ev.ts,
  );
}

/** Apply one event; false if this event id was already projected (idempotent). Call inside a transaction. */
export function applyEvent(db: NodeDb, ev: LedgerEvent, originOf: OriginFn = defaultOriginOf): boolean {
  if (typeof ev.event_id !== "string" || ev.event_id === "" || !Number.isSafeInteger(ev.seq)) return false;
  const seen = db.stmt("SELECT 1 AS x FROM ledger_events WHERE event_id = ?").get(ev.event_id);
  if (seen !== undefined) return false;
  const agent = normAgent(ev.agent_id);
  db.stmt(
    "INSERT INTO ledger_events(event_id, seq, kind, agent_id, session_id, ts, sensitivity) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(ev.event_id, ev.seq, ev.kind, agent, str(ev.session_id), ev.ts, ev.sensitivity ?? "internal");
  upsertSession(db, ev, agent, originOf);

  if (TEXT_KINDS.has(ev.kind)) {
    // Secret payloads never become chunk text (only memory items of the same agent may hold secrets).
    if (ev.sensitivity !== "secret") {
      const text = eventText(ev);
      if (text.trim().length > 0) {
        replaceChunks(db, "event", ev.event_id, text, {
          agent_id: agent,
          session_id: str(ev.session_id),
          seq: ev.seq,
          ts: ev.ts,
          kind: ev.kind,
          sensitivity: ev.sensitivity,
          event_id: ev.event_id,
        });
      }
    }
  } else if (ev.kind === "capsule_created") {
    applyCapsule(db, ev, agent);
  } else if (ev.kind === "memory_write") {
    applyMemoryWrite(db, ev, agent);
  } else if (ev.kind === "turn_outcome") {
    applyOutcome(db, ev, agent);
  }
  return true;
}

/** Apply events in seq order in one transaction; returns how many were new. Does not move the cursor. */
export function applyEvents(db: NodeDb, events: LedgerEvent[], originOf: OriginFn = defaultOriginOf): number {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  return db.tx(() => sorted.reduce((n, ev) => n + (applyEvent(db, ev, originOf) ? 1 : 0), 0));
}

export interface ProjectorOptions {
  db: NodeDb;
  read: ReadFn;
  /** Events per ledger.read call (core caps reads at 500). */
  batch?: number;
  originOf?: OriginFn;
}

export interface SyncResult {
  applied: number;
  cursor: number;
}

/**
 * Indexes ledger events from the stored cursor. Each batch (rows + cursor) commits in one transaction, so a
 * crash replays at most the batch in flight, and replays are idempotent per event id.
 */
export class Projector {
  readonly db: NodeDb;
  readonly #read: ReadFn;
  readonly #batch: number;
  readonly originOf: OriginFn;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(opts: ProjectorOptions) {
    this.db = opts.db;
    this.#read = opts.read;
    this.#batch = Math.max(1, Math.min(500, opts.batch ?? 500));
    this.originOf = opts.originOf ?? defaultOriginOf;
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#chain.then(fn, fn);
    this.#chain = next.catch(() => undefined);
    return next;
  }

  /** Apply already-read events now (remember's synchronous indexing). Idempotent; cursor untouched. */
  apply(events: LedgerEvent[]): number {
    return applyEvents(this.db, events, this.originOf);
  }

  async #syncLocked(): Promise<SyncResult> {
    let applied = 0;
    for (;;) {
      const cursor = this.db.cursor();
      const res = await this.#read(cursor + 1, this.#batch);
      const events = (Array.isArray(res) ? res : (res?.events ?? [])).filter((e) => e.seq > cursor);
      if (events.length === 0) break;
      const maxSeq = events.reduce((m, e) => Math.max(m, e.seq), cursor);
      applied += this.db.tx(() => {
        const n = applyEvents(this.db, events, this.originOf);
        this.db.setCursor(maxSeq);
        return n;
      });
      await this.db.embeddings.catchUp();
    }
    return { applied, cursor: this.db.cursor() };
  }

  /** Read and index everything after the cursor. */
  sync(): Promise<SyncResult> {
    return this.#serial(() => this.#syncLocked());
  }

  /** Drop every derived table, rewind the cursor to 0 and replay the whole ledger (vectors re-embedded too). */
  rebuild(): Promise<SyncResult> {
    return this.#serial(async () => {
      await this.db.embeddings.reset(() => {
        for (const t of DERIVED_TABLES) this.db.db.exec(`DROP TABLE IF EXISTS ${t}`);
        this.db.db.exec(DERIVED_SQL);
        this.db.setCursor(0);
      });
      const out = await this.#syncLocked();
      await this.db.embeddings.catchUp();
      return out;
    });
  }
}
