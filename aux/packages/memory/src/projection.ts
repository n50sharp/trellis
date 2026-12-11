// Ledger projection into node.db: events, capsules and memory items become chunks (FTS + vectors).
// Specification references:
// - docs/spec/03-architecture.md A5, constitution IV (node.db is a projection, rebuildable from the ledger)
// - docs/spec/05-design.md 3.2 (event kinds user_msg, assistant_msg, tool_call, tool_result, capsule_created,
//   memory_write), 3.4 (node.db tables, projection_cursor)
// - schema/v1/aux-api.json transport.aux_state (deleting node.db and restarting rebuilds the same content)
// - docs/spec/01-prd.md E03-S03 (items carry scope, sensitivity, validity, source event ids)
// - docs/78-v110-design.md section 1 M2 (C4): turn_outcome events -> the derived `outcomes` table (applyOutcome)
// - docs/78-v110-design.md 6.2 (C17): the background job queue `bg_jobs` (applyBg): bg_job, turn_outcome with review,
//   cron_run of the system handover / background jobs, bg_job_run (Hermes agent/review_idle_queue.py: one slot per
//   session, newest wins, the original enqueue time kept)
// - docs/78-v110-design.md 5.1-5.4 (C12, M13): skill_run / skill_health_review / skill_hold_lifted / skill_write ->
//   skill_runs, skill_failures, skill_health (skill_runs.ts applySkillEvent)
// - docs/78-v110-design.md 5.3, 6.2 and 6.9 'C15' (v1.1.0 C15b): a skill_run that leaves a skill worked-then-failed
//   (skill_health state broken_after_working) queues one `skill_health` job for that skill (queueSkillHealth; dedupe_key
//   per skill, Hermes review_idle_queue.py "one slot per key, newest wins"); the background agent reviews it (CHANGELOG R186).
// - research/v1.1-memory-skills/05-v1.1.1-design.md D2 (v1.1.1 M7 save check, decisions 1-2): a memory_write op add not
//   written by the background agent queues one `save_check` job for that item (queueSaveCheck, job_id per item: once ever);
//   the ledger event memory_conflict {a, b, why} -> the derived table memory_conflicts (applyConflict); both items stay open.
// - research/v1.1-memory-skills/05-v1.1.1-design.md D3 (v1.1.1 M9 sleep pass, decision 4): the daily run queues one `sleep`
//   job per agent that spoke in the 24 h before it (DAILY_KINDS / DAILY_AGENT_KINDS, the handover's activeAgents); sleep is
//   handed out after every other kind (BG_KIND_LAST). No new table: bg_jobs only.
// - research/v1.1-memory-skills/06-v1.1.2-design.md decisions 1 and 6 (v1.1.2 M10 strategy lessons): every finished task
//   (a turn_outcome with steps >= 2, or a mission task end), ok AND failed, queues one `lesson` job (queueLesson, job_id per
//   turn: once ever; lessonAgent is the one rule, the job re-checks its turn with it). No new table: bg_jobs only.
// - research/v1.1-memory-skills/06-v1.1.2-design.md decision 2 (v1.1.2 M10 lesson ranking): `lesson_use` derived table
//   filled in applyOutcome from turn_outcome.recall_ids x (result, owner_signal) for lesson items.
// - research/v1.1-memory-skills/06-v1.1.2-design.md decisions 3 and 6 (v1.1.2 M11 workflow skills): each tool_call of an
//   agent turn adds its normalised step to `workflow_steps` (workflowStep: the tool name + its key args, never raw values);
//   the turn's first turn_outcome folds an ok run (result done) with >= 3 steps into `workflow_seen` by step fingerprint
//   (foldWorkflow); the daily run queues one machine-wide `workflow` job per run, handed out after sleep (BG_KIND_LAST), and
//   workflowCandidates gives it the fingerprints whose second ok run came since the workflow job before it. Sources: Hermes
//   Agent v1.0 (MIT) agent/tool_guardrails.py ToolCallSignature.from_call / canonical_tool_args (a tool call's identity is
//   its name plus its sorted args) -> workflowStep keeps the sorted arg names and only the key values; Kheira aux-sdk
//   fingerprint.ts hash12 / normaliseErrorText (masked, ids / numbers / quotes -> #) for the values and the fingerprint.

// - research/v1.1-memory-skills/06-v1.1.2-design.md decision 5 (v1.1.2 M12 fleet sharing): the daily machine-wide `share`
//   job (DAILY_KINDS, handed out last: BG_KIND_LAST) gets shareInput (the lessons not yet shared at their revision, and the
//   private terms of the node-scope facts). `fleet_share` (one row per lesson: shared at a revision / kept on this machine
//   by the check / kept here by the owner) is filled from memory_proposed, memory_share_checked and a memory_write with
//   keep_here; it is made with CREATE TABLE IF NOT EXISTS here (ensureFleetShare), no schema_version bump. A minion's
//   adopted fleet lesson is a memory_write add with fleet_version: one fleet version is adopted once (applyMemoryWrite).
import type { LedgerEvent } from "@trellis/aux-sdk";
import { hash12, normaliseErrorText } from "@trellis/aux-sdk";
import { DERIVED_SQL, DERIVED_TABLES, type NodeDb } from "./db.ts";
import { contentText, estimateTokens, flattenFields, normAgent, splitChunks } from "./text.ts";
import { applySkillEvent, SKILL_HEALTH_KINDS } from "./skill_runs.ts";
import { FLEET_BY, privateTerms, SHARE_CHECKED_KIND, SHARE_JOB, type PrivateFact } from "./propose.ts";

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

/** D1 subject / kind of a fact: short lowercase words (owner, timezone); anything else is not a fact key. */
export const FACT_KEY_RE = /^[a-z0-9][a-z0-9 _.:-]{0,63}$/;

/** The fact key of a value as remember writes it (trimmed, lowercase, single spaces); null when it is not a valid key. */
export function factKey(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const k = v.trim().toLowerCase().replace(/\s+/g, " ");
  return FACT_KEY_RE.test(k) ? k : null;
}

/**
 * D1: memory_facts row of an item remembered with subject + kind (the memory_write payload carries both). An update
 * without them keeps the item's fact and moves its validity with the item.
 */
function applyFact(
  db: NodeDb,
  p: Record<string, unknown>,
  itemId: string,
  row: { agent_id: string | null; valid_from: string; valid_to: string | null },
): void {
  const subject = factKey(p.subject);
  const kind = factKey(p.kind);
  if (subject !== null && kind !== null) {
    db.stmt(
      "INSERT INTO memory_facts(item_id, agent_id, subject, kind, valid_from, valid_to) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(item_id) DO UPDATE SET agent_id = excluded.agent_id, subject = excluded.subject, kind = excluded.kind, " +
        "valid_from = excluded.valid_from, valid_to = excluded.valid_to",
    ).run(itemId, row.agent_id, subject, kind, row.valid_from, row.valid_to);
    return;
  }
  db.stmt("UPDATE memory_facts SET valid_from = ?, valid_to = ? WHERE item_id = ?").run(row.valid_from, row.valid_to, itemId);
}

function applyMemoryWrite(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const itemId = str(p.item_id);
  const op = str(p.op);
  if (itemId === null || op === null) return;
  const old = db.stmt("SELECT * FROM memory_items WHERE item_id = ?").get(itemId) as ItemRow | undefined;
  // v1.1.2 M12: a fleet lesson a minion adopts (by fleet, fleet_version): one fleet version is adopted once
  const fleetVersion = str(p.by) === FLEET_BY ? num(p.fleet_version) : null;
  if (fleetVersion !== null && old !== undefined && ((old as { fleet_version?: number | null }).fleet_version ?? -1) >= fleetVersion) return;
  const eventIds = old === undefined ? [] : (JSON.parse(old.event_ids) as string[]);
  eventIds.push(ev.event_id);

  if (op === "close" || op === "forget") {
    if (old === undefined) return;
    const closedAt = str(p.valid_to) ?? ev.ts;
    db.stmt("UPDATE memory_items SET valid_to = ?, close_reason = ?, event_ids = ? WHERE item_id = ?").run(
      closedAt,
      str(p.reason) ?? op,
      JSON.stringify(eventIds),
      itemId,
    );
    db.stmt("UPDATE memory_facts SET valid_to = ? WHERE item_id = ?").run(closedAt, itemId); // D1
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
  applyFact(db, p, itemId, row);
  if (fleetVersion !== null) db.stmt("UPDATE memory_items SET fleet_version = ? WHERE item_id = ?").run(fleetVersion, itemId);
  if (p.keep_here === true) markFleetShare(db, itemId, "kept_here", 0, ev, {}); // M12: "keep this lesson on this machine"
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

/** SQL condition identifying a lesson item in memory_items (M10 subject 'lesson', or D3/M10 'Lesson:' mark). */
export const LESSON_ITEM_SQL =
  "(EXISTS (SELECT 1 FROM memory_facts f WHERE f.item_id = m.item_id AND f.subject = 'lesson') OR lower(ltrim(m.text)) LIKE 'lesson:%')";

/** M10 decision 2: helped when turn is ok (done) and not corrected; hurt when failed/capped or corrected. */
function lessonOutcomeDelta(result: string, signal: string): { helped: number; hurt: number } {
  if (signal === "correction") return { helped: 0, hurt: 1 };
  if (result === "done") return { helped: 1, hurt: 0 };
  if (result === "failed" || result === "capped") return { helped: 0, hurt: 1 };
  return { helped: 0, hurt: 0 };
}

/** Deduplicated lesson item ids from a turn's recall_ids (accepts bare item_id or `item:<id>`). */
function recalledLessonIds(db: NodeDb, recallIds: readonly string[]): string[] {
  if (recallIds.length === 0) return [];
  const check = db.stmt(`SELECT 1 AS x FROM memory_items m WHERE m.item_id = ? AND ${LESSON_ITEM_SQL} LIMIT 1`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of recallIds) {
    const id = raw.replace(/^item:/, "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (check.get(id) !== undefined) out.push(id);
  }
  return out;
}

/** M10: increment lesson_use counters for a turn_outcome's recalled lesson items. */
function recordLessonUse(db: NodeDb, recallIds: readonly string[], result: string, signal: string, ts: string): void {
  const ids = recalledLessonIds(db, recallIds);
  if (ids.length === 0) return;
  const { helped, hurt } = lessonOutcomeDelta(result, signal);
  const upsert = db.stmt(
    "INSERT INTO lesson_use(item_id, used, helped, hurt, last_used) VALUES (?, 1, ?, ?, ?) " +
      "ON CONFLICT(item_id) DO UPDATE SET " +
      "used = lesson_use.used + 1, " +
      "helped = lesson_use.helped + excluded.helped, " +
      "hurt = lesson_use.hurt + excluded.hurt, " +
      "last_used = CASE WHEN excluded.last_used > lesson_use.last_used THEN excluded.last_used ELSE lesson_use.last_used END",
  );
  for (const id of ids) upsert.run(id, helped, hurt, ts);
}

/** M10: adjust helped/hurt on an existing turn when a late owner_signal update arrives. */
function adjustLessonUse(db: NodeDb, recallIds: readonly string[], dHelped: number, dHurt: number): void {
  if (dHelped === 0 && dHurt === 0) return;
  const ids = recalledLessonIds(db, recallIds);
  if (ids.length === 0) return;
  const upd = db.stmt("UPDATE lesson_use SET helped = MAX(0, helped + ?), hurt = MAX(0, hurt + ?) WHERE item_id = ?");
  for (const id of ids) upd.run(dHelped, dHurt, id);
}

/** One open lesson with its lesson_use counts. */
export interface ListedLesson {
  item_id: string;
  agent_id: string | null;
  scope: string;
  text: string;
  valid_from: string;
  used: number;
  helped: number;
  hurt: number;
  last_used: string | null;
  source_event_ids: string[];
}

/** M10: open lessons within the last `days` days (default 7), ordered by helped - hurt DESC, newest first. */
export function listLessons(
  db: NodeDb,
  o: { agent_id?: string; days?: number; now?: number; limit?: number } = {},
): ListedLesson[] {
  const days = Math.max(1, Math.min(3650, Math.floor(o.days ?? 7)));
  const now = o.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const cutoff = new Date(now - days * DAY_MS).toISOString();
  const limit = Math.max(1, Math.min(1000, Math.floor(o.limit ?? 100)));
  const agent = o.agent_id !== undefined ? normAgent(o.agent_id) : null;
  const parts = [
    LESSON_ITEM_SQL,
    "(m.valid_to IS NULL OR m.valid_to > ?)",
    "m.valid_from >= ?",
  ];
  const params: (string | bigint)[] = [nowIso, cutoff];
  if (agent !== null) {
    parts.push("(m.agent_id = ? OR m.sensitivity <> 'secret')");
    params.push(agent);
  }
  const rows = db
    .stmt(
      "SELECT m.item_id, m.agent_id, m.scope, m.text, m.valid_from, m.source_event_ids, " +
        "COALESCE(u.used, 0) AS used, COALESCE(u.helped, 0) AS helped, COALESCE(u.hurt, 0) AS hurt, u.last_used " +
        `FROM memory_items m LEFT JOIN lesson_use u ON u.item_id = m.item_id WHERE ${parts.join(" AND ")} ` +
        "ORDER BY (COALESCE(u.helped, 0) - COALESCE(u.hurt, 0)) DESC, m.valid_from DESC, m.item_id ASC LIMIT ?",
    )
    .all(...params, BigInt(limit)) as Array<{
    item_id: string;
    agent_id: string | null;
    scope: string;
    text: string;
    valid_from: string;
    source_event_ids: string;
    used: number | bigint;
    helped: number | bigint;
    hurt: number | bigint;
    last_used: string | null;
  }>;
  return rows.map((r) => ({
    item_id: r.item_id,
    agent_id: r.agent_id,
    scope: r.scope,
    text: r.text,
    valid_from: r.valid_from,
    used: Number(r.used),
    helped: Number(r.helped),
    hurt: Number(r.hurt),
    last_used: r.last_used,
    source_event_ids: JSON.parse(r.source_event_ids) as string[],
  }));
}

/**
 * C4: one `outcomes` row per turn_id. The first record writes every field; an `update: true` record (the late
 * owner_signal, card C18) changes owner_signal only, or makes the row from its own fields when no first record exists.
 * M10: updates `lesson_use` from turn_outcome.recall_ids x (result, owner_signal).
 */
function applyOutcome(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const turnId = str(p.turn_id);
  if (turnId === null) return;
  const signalIn = str(p.owner_signal);
  const signal = signalIn !== null && OWNER_SIGNALS.has(signalIn) ? signalIn : "none";
  const prev = db.stmt("SELECT result, owner_signal, recall_ids FROM outcomes WHERE turn_id = ?").get(turnId) as
    | { result: string; owner_signal: string; recall_ids: string }
    | undefined;
  if (p.update === true && prev !== undefined) {
    const r = db.stmt("UPDATE outcomes SET owner_signal = ? WHERE turn_id = ?").run(signal, turnId);
    if (Number(r.changes) > 0) {
      const before = lessonOutcomeDelta(prev.result, prev.owner_signal);
      const after = lessonOutcomeDelta(prev.result, signal);
      const dh = after.helped - before.helped;
      const dr = after.hurt - before.hurt;
      if (dh !== 0 || dr !== 0) {
        let ids: string[] = [];
        try {
          ids = strArray(JSON.parse(prev.recall_ids));
        } catch {
          ids = [];
        }
        adjustLessonUse(db, ids, dh, dr);
      }
      return;
    }
  }
  const result = str(p.result) ?? "unknown";
  const recallIds = strArray(p.recall_ids);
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
    result,
    count(p.steps),
    count(p.tools_failed),
    count(p.tokens_in),
    count(p.tokens_out),
    count(p.cache_read),
    count(p.cache_write),
    num(p.cost_usd) ?? 0,
    num(p.cache_hit) ?? 0,
    JSON.stringify(recallIds),
    JSON.stringify(strArray(p.skills_used)),
    signal,
    str(p.review),
    count(p.ms),
    ev.event_id,
    ev.seq,
    ev.ts,
  );
  if (prev === undefined) {
    recordLessonUse(db, recallIds, result, signal, ev.ts);
  }
}

// --- C17 (v1.1.0, docs/78-v110-design.md 6.2): the background job queue ---

/** The agent that runs background jobs; its own turns never make jobs. */
export const BG_AGENT = "background";
/** Scheduler system job whose runs make the daily curator, health_sweep, failure_notes and sleep jobs (aux-node handover.ts). */
export const BG_DAILY_JOB_ID = "system:background:daily";
const HANDOVER_JOBS: Record<string, { level: "day" | "week"; windowMs: number }> = {
  "system:handover:day": { level: "day", windowMs: 24 * 3_600_000 },
  "system:handover:week": { level: "week", windowMs: 7 * 24 * 3_600_000 },
};
/**
 * v1.1.1 D3: `sleep` (the nightly memory pass) is queued per agent that spoke in the 24 h before the run (DAILY_AGENT_KINDS).
 * v1.1.2 M11: `workflow` (candidate skills from two ok runs with the same steps) once per machine and run.
 * v1.1.2 M12: `share` (lessons and kept workflow skills to the fleet, after the privacy check) once per machine and day.
 */
export const DAILY_KINDS = ["curator", "health_sweep", "failure_notes", "sleep", "workflow", "share"] as const;
/** Daily kinds made once per agent that spoke (the handover's activeAgents), not once per machine. */
const DAILY_AGENT_KINDS: ReadonlySet<string> = new Set(["sleep"]);
/**
 * M11: daily kinds whose job covers its own run's window (workflowCandidates: since the job before it), so a newer run never
 * replaces a waiting one (dedupe_key = job_id) and nothing between two runs is lost.
 */
const DAILY_RUN_KINDS: ReadonlySet<string> = new Set(["workflow"]);
const DAY_MS = 24 * 3_600_000;
const INSTALL_KINDS = ["migrate_profile", "migrate_skill_format"] as const;
/** A failed job is tried again after these waits; the third failure is final (gave_up). */
export const BG_RETRY_DELAYS_MS: readonly number[] = Object.freeze([3_600_000, 6 * 3_600_000]);
export const BG_MAX_FAILURES = 3;
/** Order of hand-out: owner requests first, then reviews, outcome signals, skill health, then the rest (oldest first inside a kind). */
export const BG_KIND_ORDER: readonly string[] = Object.freeze(["owner_change", "review", "outcome_signal", "skill_health"]);
/**
 * v1.1.1 D3: kinds handed out after all the rest: the sleep pass reads the whole day, so it waits for the day's reviews, save
 * checks, the 03:00 handover and the curator.
 */
export const BG_KIND_LAST: readonly string[] = Object.freeze(["sleep", "workflow", SHARE_JOB]);

export type BgJobState = "waiting" | "running" | "done" | "gave_up" | "skipped";

export interface BgJobRow {
  job_id: string;
  kind: string;
  for_agent: string | null;
  ref: string;
  dedupe_key: string;
  state: BgJobState;
  attempts: number;
  next_try_at: string | null;
  last_error: string | null;
  last_status: string | null;
  last_run_at: string | null;
  created_at: string;
  created_seq: number;
  updated_at: string;
}

interface NewBgJob {
  job_id: string;
  kind: string;
  for_agent: string | null;
  ref: string;
  dedupe_key: string;
  not_before: string | null;
}

/** Adds a waiting job. A waiting job with the same dedupe_key is replaced by the newer one but keeps its place (created_seq). */
function enqueueBg(db: NodeDb, ev: LedgerEvent, j: NewBgJob): void {
  if (db.stmt("SELECT 1 AS x FROM bg_jobs WHERE job_id = ?").get(j.job_id) !== undefined) return;
  const old = db.stmt("SELECT job_id, created_at, created_seq FROM bg_jobs WHERE dedupe_key = ? AND state = 'waiting'").get(j.dedupe_key) as
    | { job_id: string; created_at: string; created_seq: number }
    | undefined;
  if (old !== undefined) db.stmt("DELETE FROM bg_jobs WHERE job_id = ?").run(old.job_id);
  db.stmt(
    "INSERT INTO bg_jobs(job_id, kind, for_agent, ref, dedupe_key, state, attempts, next_try_at, created_at, created_seq, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, 'waiting', 0, ?, ?, ?, ?)",
  ).run(j.job_id, j.kind, j.for_agent, j.ref, j.dedupe_key, j.not_before, old?.created_at ?? ev.ts, old?.created_seq ?? ev.seq, ev.ts);
}

/** Agents (not background) with a message in (fromTs, toTs]: the ones a handover is for. */
function activeAgents(db: NodeDb, fromTs: string, toTs: string): string[] {
  const rows = db
    .stmt(
      "SELECT DISTINCT agent_id FROM ledger_events WHERE kind IN ('user_msg', 'assistant_msg') AND agent_id IS NOT NULL " +
        "AND agent_id <> ? AND ts > ? AND ts <= ? ORDER BY agent_id",
    )
    .all(BG_AGENT, fromTs, toTs) as { agent_id: string }[];
  return rows.map((r) => r.agent_id);
}

function addMs(iso: string, ms: number): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + ms).toISOString() : iso;
}

/** One bg_job_run record changes the state of its job (stopped is not a failure; a newer waiting job wins over a retry). */
function applyBgRun(db: NodeDb, ev: LedgerEvent, p: Record<string, unknown>): void {
  const jobId = str(p.job_id);
  const status = str(p.status);
  if (jobId === null || status === null) return;
  const row = db.stmt("SELECT dedupe_key, attempts FROM bg_jobs WHERE job_id = ?").get(jobId) as
    | { dedupe_key: string; attempts: number }
    | undefined;
  if (row === undefined) return;
  const error = typeof p.error === "string" ? p.error.slice(0, 300) : null;
  const newerWaiting = (): boolean =>
    db.stmt("SELECT 1 AS x FROM bg_jobs WHERE dedupe_key = ? AND state = 'waiting' AND job_id <> ?").get(row.dedupe_key, jobId) !== undefined;
  let state: BgJobState;
  let attempts = row.attempts;
  let nextTry: string | null = null;
  switch (status) {
    case "started":
      state = "running";
      break;
    case "stopped":
      state = newerWaiting() ? "skipped" : "waiting";
      break;
    case "done":
      state = "done";
      break;
    case "failed":
      attempts += 1;
      if (attempts >= BG_MAX_FAILURES) state = "gave_up";
      else {
        state = newerWaiting() ? "skipped" : "waiting";
        nextTry = addMs(ev.ts, BG_RETRY_DELAYS_MS[Math.min(attempts, BG_RETRY_DELAYS_MS.length) - 1]!);
      }
      break;
    case "gave_up":
      attempts += 1;
      state = "gave_up";
      break;
    case "skipped":
      state = "skipped";
      break;
    default:
      return;
  }
  db.stmt(
    "UPDATE bg_jobs SET state = ?, attempts = ?, next_try_at = ?, last_status = ?, last_error = COALESCE(?, last_error), " +
      "last_run_at = CASE WHEN ? = 'started' THEN ? ELSE last_run_at END, updated_at = ? WHERE job_id = ?",
  ).run(state, attempts, nextTry, status, error, status, ev.ts, ev.ts, jobId);
}

/**
 * C17: the bg_jobs rows an event makes or changes. Jobs come from records written anyway: a turn_outcome with review set
 * (one review job per session, the newest turn wins), a cron_run of the handover jobs (one handover job per agent that
 * spoke in the period), a cron_run of system:background:daily (curator, health_sweep, failure_notes; D3: one sleep job per
 * agent that spoke in the 24 h before it), the first cron_job
 * of system:background:daily (the one-time install jobs). Only an owner_change asked for in chat writes a bg_job record.
 */
function applyBg(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  if (ev.kind === "bg_job") {
    const jobId = str(p.job_id);
    const kind = str(p.kind);
    if (jobId === null || kind === null) return;
    enqueueBg(db, ev, {
      job_id: jobId,
      kind,
      for_agent: normAgent(str(p.for_agent)),
      ref: str(p.ref) ?? "",
      dedupe_key: str(p.dedupe_key) ?? jobId,
      not_before: str(p.not_before),
    });
  } else if (ev.kind === "bg_job_run") {
    applyBgRun(db, ev, p);
  } else if (ev.kind === "turn_outcome") {
    const turnId = str(p.turn_id);
    const review = str(p.review);
    const who = normAgent(str(p.agent_id)) ?? agent;
    const session = str(p.session_id) ?? str(ev.session_id);
    if (p.update === true || turnId === null || review === null || who === BG_AGENT) return;
    enqueueBg(db, ev, { job_id: `review:${turnId}`, kind: "review", for_agent: who, ref: turnId, dedupe_key: `review:${session ?? turnId}`, not_before: null });
  } else if (ev.kind === "cron_run") {
    const job = str(p.job_id);
    const runId = str(p.run_id) ?? ev.event_id;
    if (job === null || p.outcome === "skipped") return;
    const handover = HANDOVER_JOBS[job];
    if (handover) {
      for (const who of activeAgents(db, addMs(ev.ts, -handover.windowMs), ev.ts)) {
        enqueueBg(db, ev, {
          job_id: `handover:${handover.level}:${runId}:${who}`,
          kind: "handover",
          for_agent: who,
          ref: handover.level,
          dedupe_key: `handover:${handover.level}:${who}`,
          not_before: null,
        });
      }
    } else if (job === BG_DAILY_JOB_ID) {
      for (const kind of DAILY_KINDS) {
        if (DAILY_AGENT_KINDS.has(kind)) {
          for (const who of activeAgents(db, addMs(ev.ts, -DAY_MS), ev.ts)) {
            enqueueBg(db, ev, { job_id: `${kind}:${runId}:${who}`, kind, for_agent: who, ref: runId, dedupe_key: `${kind}:${who}`, not_before: null });
          }
          continue;
        }
        const jobId = `${kind}:${runId}`;
        enqueueBg(db, ev, { job_id: jobId, kind, for_agent: null, ref: runId, dedupe_key: DAILY_RUN_KINDS.has(kind) ? jobId : kind, not_before: null });
      }
    }
  } else if (ev.kind === "cron_job" && str(p.job_id) === BG_DAILY_JOB_ID) {
    // install: the first time this version registers its daily job, the one-time migrations are queued (job_id = kind: once ever)
    for (const kind of INSTALL_KINDS) {
      enqueueBg(db, ev, { job_id: kind, kind, for_agent: null, ref: "install", dedupe_key: kind, not_before: null });
    }
  }
}

/** The background review of one skill (agent-runtime background/jobs/skill_health.ts reads ref `skill:<name>`). */
export const SKILL_HEALTH_JOB = "skill_health";

/**
 * C15b: after a skill_run, a skill that worked and now fails (C12 state broken_after_working) and whose first bad run has no
 * review yet gets one waiting `skill_health` job. job_id names the first bad run, so later failures of the same streak add
 * nothing (enqueueBg keeps the first, whatever its state); dedupe_key is per skill, so a new streak replaces a waiting job of
 * an older one. never_worked skills are left to the daily health_sweep (nothing worked, nothing broke).
 */
function queueSkillHealth(db: NodeDb, ev: LedgerEvent): void {
  const skill = str(payloadOf(ev).skill);
  if (skill === null) return;
  const h = db.stmt("SELECT state, first_bad_run, review_for, retired FROM skill_health WHERE skill = ?").get(skill) as
    | { state: string; first_bad_run: string | null; review_for: string | null; retired: number }
    | undefined;
  if (h === undefined || h.state !== "broken_after_working" || h.retired === 1 || h.first_bad_run === null) return;
  if (h.review_for === h.first_bad_run) return;
  enqueueBg(db, ev, {
    job_id: `${SKILL_HEALTH_JOB}:${skill}:${h.first_bad_run}`,
    kind: SKILL_HEALTH_JOB,
    for_agent: null,
    ref: `skill:${skill}`,
    dedupe_key: `${SKILL_HEALTH_JOB}:${skill}`,
    not_before: null,
  });
}

// --- D2 (v1.1.1 M7): the save check of a new memory item, and the conflicts it flags ---

/** The background check of one new memory item (agent-runtime background/save_check.ts reads ref = the item id). */
export const SAVE_CHECK_JOB = "save_check";
/** Ledger event of a flagged conflict between two open items of one agent: payload {a, b, why, by}. */
export const MEMORY_CONFLICT_KIND = "memory_conflict";

/**
 * D2 decision 1: after a memory_write op add (a turn's `remember`, an owner edit or restore), one waiting `save_check` job
 * decides add / update / delete / no change in the background, never in the turn. Writes of the background agent (agent
 * background, or payload.by = background: the review job, which checks its own saves in place) make no job, so the check
 * never feeds itself. job_id names the item, so one item is checked once (enqueueBg keeps the first, whatever its state).
 */
function queueSaveCheck(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const itemId = str(p.item_id);
  if (str(p.op) !== "add" || itemId === null || agent === null || agent === BG_AGENT || str(p.by) === BG_AGENT) return;
  enqueueBg(db, ev, {
    job_id: `${SAVE_CHECK_JOB}:${itemId}`,
    kind: SAVE_CHECK_JOB,
    for_agent: agent,
    ref: itemId,
    dedupe_key: `${SAVE_CHECK_JOB}:${itemId}`,
    not_before: null,
  });
}

// --- v1.1.2 M10 (06-v1.1.2-design.md decision 1): one strategy-lesson job per finished task ---

/** The background lesson job of one finished task (agent-runtime background/jobs/lessons.ts reads ref = the turn id). */
export const LESSON_JOB = "lesson";
/** A turn with fewer tool calls is trivial (no lesson), unless it ends a mission task. */
export const LESSON_MIN_STEPS = 2;
/** Results of a finished task: ok (done) and failed (failed, capped: ran out of steps). stopped / asked did not finish. */
export const LESSON_RESULTS: ReadonlySet<string> = new Set(["done", "failed", "capped"]);

/**
 * M10: the agent a turn_outcome payload asks a lesson for, or null. A finished task is a first record (not the late
 * owner_signal update) of a turn that ended ok or failed, with steps >= LESSON_MIN_STEPS or a mission task id; never the
 * background agent's own turn (K5). The silent scheduled run and the secret turn are caught by the job, which sees the reply.
 */
export function lessonAgent(p: Record<string, unknown>, agent: string | null): string | null {
  if (p.update === true || str(p.turn_id) === null) return null;
  const who = normAgent(str(p.agent_id)) ?? agent;
  if (who === null || who === BG_AGENT) return null;
  if (!LESSON_RESULTS.has(str(p.result) ?? "")) return null;
  if (count(p.steps) < LESSON_MIN_STEPS && str(p.task_id) === null) return null;
  return who;
}

/** M10: one waiting `lesson` job per finished task; job_id and dedupe_key name the turn, so a newer task never replaces it. */
function queueLesson(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const who = lessonAgent(p, agent);
  if (who === null) return;
  const turnId = str(p.turn_id)!;
  enqueueBg(db, ev, { job_id: `${LESSON_JOB}:${turnId}`, kind: LESSON_JOB, for_agent: who, ref: turnId, dedupe_key: `${LESSON_JOB}:${turnId}`, not_before: null });
}

// --- v1.1.2 M12 (06-v1.1.2-design.md decision 5): what the share job gets, and what was shared ---

/** Most lessons one share job looks at (the rest wait for the next day). */
export const SHARE_MAX_LESSONS = 50;

const FLEET_SHARE_SQL =
  "CREATE TABLE IF NOT EXISTS fleet_share (item_id TEXT PRIMARY KEY, state TEXT NOT NULL, revision INTEGER NOT NULL, " +
  "from_node TEXT, proposal_id TEXT, reason TEXT, at TEXT NOT NULL)";
const fleetShareReady = new WeakSet<object>();

/**
 * M12: the derived `fleet_share` table (IF NOT EXISTS, no schema_version bump). It is not in db.ts DERIVED_TABLES, so a
 * rebuild keeps it; the replay of the same ledger writes the same rows again (upserts by item_id, latest event wins).
 */
export function ensureFleetShare(db: NodeDb): void {
  if (fleetShareReady.has(db.db)) return;
  db.db.exec(FLEET_SHARE_SQL);
  fleetShareReady.add(db.db);
}

/** One row of fleet_share: shared at a revision, kept on this machine by the check (node), or by the owner (kept_here). */
export interface FleetShareRow {
  item_id: string;
  state: "shared" | "node" | "kept_here";
  revision: number;
  from_node: string | null;
  proposal_id: string | null;
  reason: string | null;
  at: string;
}

function markFleetShare(db: NodeDb, itemId: string, state: FleetShareRow["state"], revision: number, ev: LedgerEvent, extra: { from_node?: string | null; proposal_id?: string | null; reason?: string | null }): void {
  ensureFleetShare(db);
  db.stmt(
    "INSERT INTO fleet_share(item_id, state, revision, from_node, proposal_id, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(item_id) DO UPDATE SET state = excluded.state, revision = excluded.revision, " +
      "from_node = COALESCE(excluded.from_node, fleet_share.from_node), proposal_id = COALESCE(excluded.proposal_id, fleet_share.proposal_id), " +
      "reason = excluded.reason, at = excluded.at",
  ).run(itemId, state, revision, extra.from_node ?? null, extra.proposal_id ?? null, extra.reason ?? null, ev.ts);
}

/** M12: memory_proposed of a shared lesson (item_id + revision) and memory_share_checked (kept on this machine). */
function applyShareEvent(db: NodeDb, ev: LedgerEvent): void {
  const p = payloadOf(ev);
  const itemId = str(p.item_id);
  const revision = num(p.revision);
  if (itemId === null || revision === null) return; // a proposal without a revision is a new fleet copy (spec 011)
  if (ev.kind === "memory_proposed") {
    markFleetShare(db, itemId, "shared", revision, ev, { from_node: str(p.from_node), proposal_id: str(p.proposal_id) });
    db.stmt("UPDATE memory_items SET scope = 'fleet' WHERE item_id = ? AND scope = 'node'").run(itemId);
    return;
  }
  if (str(p.verdict) === "retry") {
    // aux-node could not send it (no link): it is offered again at the next share job
    ensureFleetShare(db);
    const dropped = db.stmt("DELETE FROM fleet_share WHERE item_id = ? AND state = 'shared'").run(itemId).changes;
    // it never left: back to the scope it had before the proposal (aux-node sends scope_before)
    if (dropped > 0 && str(p.scope_before) === "node") db.stmt("UPDATE memory_items SET scope = 'node' WHERE item_id = ? AND scope = 'fleet'").run(itemId);
    return;
  }
  markFleetShare(db, itemId, "node", revision, ev, { reason: str(p.reason) });
}

/** The share row of an item, or undefined. */
export function fleetShareOf(db: NodeDb, itemId: string): FleetShareRow | undefined {
  ensureFleetShare(db);
  return db.stmt("SELECT * FROM fleet_share WHERE item_id = ?").get(itemId) as FleetShareRow | undefined;
}

/** One lesson the share job may offer: its revision is the number of writes it had here. */
export interface ShareLesson {
  item_id: string;
  agent_id: string | null;
  text: string;
  sensitivity: string;
  scope: string;
  revision: number;
}

/** What one `share` job gets (aux-node background.ts hands it out as job.input): lessons and the private terms. */
export interface ShareInput {
  lessons: ShareLesson[];
  /** Terms of node-scope facts that never leave the machine (memory/src/propose.ts privateTerms). */
  private: string[];
}

/**
 * M12: the open lessons written here (not adopted from the fleet, not secret, not kept here by the owner) that were never
 * shared or checked at their revision, oldest first; and the private terms of this machine's node-scope facts.
 */
export function shareInput(db: NodeDb, limit = SHARE_MAX_LESSONS): ShareInput {
  ensureFleetShare(db);
  const lessons = db
    .stmt(
      "SELECT m.item_id, m.agent_id, m.text, m.sensitivity, m.scope, json_array_length(m.event_ids) AS revision " +
        "FROM memory_items m LEFT JOIN fleet_share s ON s.item_id = m.item_id " +
        "WHERE m.valid_to IS NULL AND m.fleet_version IS NULL AND m.sensitivity <> 'secret' AND m.scope IN ('node', 'fleet') " +
        `AND ${LESSON_ITEM_SQL} AND (s.item_id IS NULL OR (s.state IN ('shared', 'node') AND s.revision < json_array_length(m.event_ids))) ` +
        "ORDER BY m.valid_from ASC, m.item_id ASC LIMIT ?",
    )
    .all(Math.max(1, limit)) as unknown as ShareLesson[];
  const facts = db
    .stmt(
      "SELECT f.subject AS subject, f.kind AS kind, m.text AS text FROM memory_facts f JOIN memory_items m ON m.item_id = f.item_id " +
        "WHERE m.scope = 'node' AND m.valid_to IS NULL AND f.subject <> 'lesson'",
    )
    .all() as unknown as PrivateFact[];
  return { lessons: lessons.map((l) => ({ ...l, revision: Number(l.revision) })), private: privateTerms(facts) };
}

// --- v1.1.2 M11 (06-v1.1.2-design.md decisions 3 and 6): step fingerprints of ok runs -> workflow skill candidates ---

/** The daily background job that drafts candidate skills (agent-runtime background/jobs/workflow.ts). */
export const WORKFLOW_JOB = "workflow";
/** A run with fewer tool steps is not a workflow worth a skill. */
export const WORKFLOW_MIN_STEPS = 3;
/** Most candidates one workflow job gets (one curation call each), and how far back a job looks at most. */
export const WORKFLOW_MAX_PER_RUN = 10;
export const WORKFLOW_LOOKBACK_MS = 7 * DAY_MS;
/** Args whose value says what kind of step it is (an action, a mode, the program a command runs); every other value varies. */
const WORKFLOW_KEY_ARGS: ReadonlySet<string> = new Set(["action", "op", "mode", "kind", "method", "type", "toolset", "command", "cmd"]);
const WORKFLOW_VALUE_MAX = 40;

/** A command's program: the first word without its folder ("/usr/bin/python3 x.py" -> "python3"). */
function programOf(cmd: string): string {
  const first = cmd.trim().split(/\s+/)[0] ?? "";
  return first.split(/[\\/]/).pop() ?? "";
}

/**
 * One step as the fingerprint sees it: `tool(arg names sorted, key args with their normalised value)`, e.g.
 * `browser(action=open,url)` (Hermes ToolCallSignature: name + canonical sorted args, here without the values that change
 * from run to run). A key value is masked and normalised (aux-sdk normaliseErrorText) and cut, so no raw value is kept.
 */
export function workflowStep(tool: string, args: unknown): string {
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const parts = Object.keys(a)
    .sort()
    .map((k) => {
      const v = a[k];
      if (!WORKFLOW_KEY_ARGS.has(k) || typeof v !== "string") return k;
      const n = normaliseErrorText(k === "command" || k === "cmd" ? programOf(v) : v).slice(0, WORKFLOW_VALUE_MAX);
      return n ? `${k}=${n}` : k;
    });
  return `${tool}(${parts.join(",")})`;
}

/** The step fingerprint of a run: 12 hex (aux-sdk hash12) over its steps in order. */
export function workflowFingerprint(steps: readonly string[]): string {
  return hash12(steps.join("\n"));
}

/**
 * The buffer key of a tool call: its turn id; an event read without one (an older ledger row, a reader that drops it) falls
 * back to its session, which runs one turn at a time (`session:<id>`, read back by foldWorkflow with the outcome's session).
 */
function workflowKey(turnId: string | null, sessionId: string | null): string | null {
  return turnId ?? (sessionId !== null ? `session:${sessionId}` : null);
}

/** M11: a tool call of an agent turn (never the background agent's) adds its step to the turn's buffer. */
function recordWorkflowStep(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const key = workflowKey(str(ev.turn_id), str(ev.session_id));
  const tool = str(payloadOf(ev).tool);
  if (key === null || tool === null || agent === null || agent === BG_AGENT) return;
  db.stmt("INSERT OR IGNORE INTO workflow_steps(turn_id, seq, agent_id, step, ts) VALUES (?, ?, ?, ?, ?)").run(key, ev.seq, agent, workflowStep(tool, payloadOf(ev).args), ev.ts);
}

/**
 * M11: the turn's first turn_outcome empties its step buffer; an ok run (result done) of an agent with >= WORKFLOW_MIN_STEPS
 * steps counts one ok run for its fingerprint. The run that makes ok_runs 2 is recorded as the second run (a candidate).
 * A failed, capped, stopped or asked run counts nothing (only successful runs make a workflow skill).
 */
function foldWorkflow(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const turnId = str(p.turn_id) ?? str(ev.turn_id);
  if (p.update === true || turnId === null) return;
  const bySession = workflowKey(null, str(p.session_id) ?? str(ev.session_id)) ?? turnId;
  const steps = (db.stmt("SELECT step FROM workflow_steps WHERE turn_id IN (?, ?) ORDER BY seq").all(turnId, bySession) as { step: string }[]).map((r) => r.step);
  db.stmt("DELETE FROM workflow_steps WHERE turn_id IN (?, ?)").run(turnId, bySession);
  const who = normAgent(str(p.agent_id)) ?? agent;
  if (who === null || who === BG_AGENT || str(p.result) !== "done" || steps.length < WORKFLOW_MIN_STEPS) return;
  const fp = workflowFingerprint(steps);
  const row = db.stmt("SELECT ok_runs FROM workflow_seen WHERE fingerprint = ?").get(fp) as { ok_runs: number } | undefined;
  if (row === undefined) {
    db.stmt(
      "INSERT INTO workflow_seen(fingerprint, steps, first_turn, first_agent, first_at, ok_runs, last_turn, last_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
    ).run(fp, JSON.stringify(steps), turnId, who, ev.ts, turnId, ev.ts);
    return;
  }
  const n = row.ok_runs + 1;
  db.stmt(
    "UPDATE workflow_seen SET ok_runs = ?, last_turn = ?, last_at = ?, " +
      "second_turn = CASE WHEN ? = 2 THEN ? ELSE second_turn END, second_agent = CASE WHEN ? = 2 THEN ? ELSE second_agent END, " +
      "second_at = CASE WHEN ? = 2 THEN ? ELSE second_at END WHERE fingerprint = ?",
  ).run(n, turnId, ev.ts, n, turnId, n, who, n, ev.ts, fp);
}

/** One fingerprint the workflow job drafts a skill for: its steps and its first two ok runs (each read back by turn id). */
export interface WorkflowCandidate {
  fingerprint: string;
  steps: string[];
  first: { turn_id: string; agent: string };
  second: { turn_id: string; agent: string };
  second_at: string;
}

/**
 * M11: what one `workflow` job gets (aux-node background.ts hands it out as job.input.runs): the fingerprints whose second ok
 * run came after the workflow job before it (at most WORKFLOW_LOOKBACK_MS back; the first job looks back one day) and no
 * later than this job was queued, oldest first, at most WORKFLOW_MAX_PER_RUN. Deterministic: a rebuild gives the same list.
 */
export function workflowCandidates(db: NodeDb, jobId: string): WorkflowCandidate[] {
  const job = db.stmt("SELECT kind, created_at, created_seq FROM bg_jobs WHERE job_id = ?").get(jobId) as
    | { kind: string; created_at: string; created_seq: number }
    | undefined;
  if (job === undefined || job.kind !== WORKFLOW_JOB) return [];
  const prev = db.stmt("SELECT MAX(created_at) AS at FROM bg_jobs WHERE kind = ? AND created_seq < ?").get(WORKFLOW_JOB, job.created_seq) as { at: string | null } | undefined;
  const floor = addMs(job.created_at, -WORKFLOW_LOOKBACK_MS);
  const since = prev?.at ? (prev.at > floor ? prev.at : floor) : addMs(job.created_at, -DAY_MS);
  const rows = db
    .stmt(
      "SELECT fingerprint, steps, first_turn, first_agent, second_turn, second_agent, second_at FROM workflow_seen " +
        "WHERE ok_runs >= 2 AND second_at > ? AND second_at <= ? ORDER BY second_at, fingerprint LIMIT ?",
    )
    .all(since, job.created_at, WORKFLOW_MAX_PER_RUN) as Array<{ fingerprint: string; steps: string; first_turn: string; first_agent: string; second_turn: string; second_agent: string; second_at: string }>;
  return rows.map((r) => {
    let steps: string[] = [];
    try {
      const v = JSON.parse(r.steps) as unknown;
      if (Array.isArray(v)) steps = v.filter((x): x is string => typeof x === "string");
    } catch {
      /* an unreadable row gives no steps */
    }
    return {
      fingerprint: r.fingerprint,
      steps,
      first: { turn_id: r.first_turn, agent: r.first_agent },
      second: { turn_id: r.second_turn, agent: r.second_agent },
      second_at: r.second_at,
    };
  });
}

/** D2: one memory_conflicts row per pair (stored a < b, so the same pair flagged twice is one row). */
function applyConflict(db: NodeDb, ev: LedgerEvent, agent: string | null): void {
  const p = payloadOf(ev);
  const a = str(p.a);
  const b = str(p.b);
  if (a === null || b === null || a === b) return;
  const [lo, hi] = a < b ? [a, b] : [b, a];
  db.stmt(
    "INSERT OR IGNORE INTO memory_conflicts(conflict_id, agent_id, a, b, why, flagged_at, seq) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(ev.event_id, agent, lo, hi, typeof p.why === "string" ? p.why.slice(0, 300) : "", ev.ts, ev.seq);
}

/** One flagged pair with both items' text and whether each is still in use at the time asked. */
export interface ConflictRow {
  conflict_id: string;
  agent_id: string | null;
  a: string;
  b: string;
  why: string;
  flagged_at: string;
  a_text: string;
  b_text: string;
  a_open: boolean;
  b_open: boolean;
}

/**
 * D2: the flagged pairs (of one agent, or all), newest first. open_only (default true) keeps the pairs whose two items are
 * both still open at nowIso: closing either side (memory_manage keep, forget) resolves the pair without a second event.
 */
export function memoryConflicts(db: NodeDb, o: { agent?: string; nowIso: string; open_only?: boolean; item?: string; limit?: number }): ConflictRow[] {
  const where: string[] = [];
  const args: (string | number)[] = [o.nowIso, o.nowIso];
  if (o.agent !== undefined) {
    where.push("c.agent_id = ?");
    args.push(o.agent);
  }
  if (o.item !== undefined) {
    where.push("(c.a = ? OR c.b = ?)");
    args.push(o.item, o.item);
  }
  args.push(o.limit ?? 200);
  const rows = db
    .stmt(
      "SELECT c.conflict_id, c.agent_id, c.a, c.b, c.why, c.flagged_at, ia.text AS a_text, ib.text AS b_text, " +
        "(ia.valid_to IS NULL OR ia.valid_to > ?) AS a_open, (ib.valid_to IS NULL OR ib.valid_to > ?) AS b_open " +
        "FROM memory_conflicts c JOIN memory_items ia ON ia.item_id = c.a JOIN memory_items ib ON ib.item_id = c.b" +
        (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
        " ORDER BY c.seq DESC LIMIT ?",
    )
    .all(...args) as Array<Omit<ConflictRow, "a_open" | "b_open"> & { a_open: number; b_open: number }>;
  const out = rows.map((r) => ({ ...r, a_open: Number(r.a_open) === 1, b_open: Number(r.b_open) === 1 }));
  return o.open_only === false ? out : out.filter((r) => r.a_open && r.b_open);
}

/** D2: for each item, the items it is in an open conflict with (the Memory page's conflict_with, read-only). */
export function conflictWith(db: NodeDb, nowIso: string, agent?: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of memoryConflicts(db, { nowIso, ...(agent !== undefined ? { agent } : {}), limit: 1000 })) {
    out.set(c.a, [...(out.get(c.a) ?? []), c.b]);
    out.set(c.b, [...(out.get(c.b) ?? []), c.a]);
  }
  return out;
}

const BG_ORDER_SQL =
  "CASE kind " +
  BG_KIND_ORDER.map((k, i) => `WHEN '${k}' THEN ${i}`).join(" ") +
  BG_KIND_LAST.map((k, i) => ` WHEN '${k}' THEN ${BG_KIND_ORDER.length + 1 + i}`).join("") +
  ` ELSE ${BG_KIND_ORDER.length} END`;

/**
 * v1.1.2 M12: the share job is ready only when no workflow job waits or runs: a skill the day's workflow job keeps is shared
 * the same day, and a workflow job waiting for its retry holds the share job back (it gives up after its third try).
 */
const SHARE_AFTER_WORKFLOW_SQL =
  `AND NOT (kind = '${SHARE_JOB}' AND EXISTS (SELECT 1 FROM bg_jobs w WHERE w.kind = '${WORKFLOW_JOB}' AND w.state IN ('waiting', 'running'))) `;

/** Waiting jobs that may be handed out at `nowIso`, in hand-out order. */
export function bgReadyJobs(db: NodeDb, nowIso: string, limit = 20): BgJobRow[] {
  return db
    .stmt(
      `SELECT * FROM bg_jobs WHERE state = 'waiting' AND (next_try_at IS NULL OR next_try_at <= ?) ${SHARE_AFTER_WORKFLOW_SQL}` +
        `ORDER BY ${BG_ORDER_SQL}, created_seq, job_id LIMIT ?`,
    )
    .all(nowIso, limit) as unknown as BgJobRow[];
}

/** One job by id. */
export function bgJob(db: NodeDb, jobId: string): BgJobRow | undefined {
  return db.stmt("SELECT * FROM bg_jobs WHERE job_id = ?").get(jobId) as unknown as BgJobRow | undefined;
}

/** How many jobs wait (ready now or later) and how many run. */
export function bgCounts(db: NodeDb): { waiting: number; running: number } {
  const rows = db.stmt("SELECT state, COUNT(*) AS n FROM bg_jobs WHERE state IN ('waiting', 'running') GROUP BY state").all() as {
    state: string;
    n: number;
  }[];
  return {
    waiting: rows.find((r) => r.state === "waiting")?.n ?? 0,
    running: rows.find((r) => r.state === "running")?.n ?? 0,
  };
}

/** Last finished run (done) per job kind: the heartbeat of the scheduled kinds. */
export function bgLastDone(db: NodeDb): Map<string, string> {
  const rows = db.stmt("SELECT kind, MAX(updated_at) AS at FROM bg_jobs WHERE state = 'done' GROUP BY kind").all() as {
    kind: string;
    at: string;
  }[];
  return new Map(rows.map((r) => [r.kind, r.at]));
}

/** v1.1.1 D3: when the first job of `kind` was queued (null: never). The heartbeat's seed for a kind made only on busy days. */
export function bgFirstQueued(db: NodeDb, kind: string): string | null {
  const r = db.stmt("SELECT MIN(created_at) AS at FROM bg_jobs WHERE kind = ?").get(kind) as { at: string | null } | undefined;
  return r?.at ?? null;
}

/** v1.1.1 D3: the last done run of `kind` for one agent (the sleep pass reads the turns since then). */
export function bgLastDoneFor(db: NodeDb, kind: string, agent: string): string | null {
  const r = db.stmt("SELECT MAX(updated_at) AS at FROM bg_jobs WHERE kind = ? AND for_agent = ? AND state = 'done'").get(kind, agent) as { at: string | null } | undefined;
  return r?.at ?? null;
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
    queueSaveCheck(db, ev, agent); // D2
  } else if (ev.kind === "memory_proposed" || ev.kind === SHARE_CHECKED_KIND) {
    applyShareEvent(db, ev); // v1.1.2 M12
  } else if (ev.kind === MEMORY_CONFLICT_KIND) {
    applyConflict(db, ev, agent); // D2
  } else if (ev.kind === "turn_outcome") {
    applyOutcome(db, ev, agent);
    queueLesson(db, ev, agent); // v1.1.2 M10
    foldWorkflow(db, ev, agent); // v1.1.2 M11
  }
  if (ev.kind === "tool_call") recordWorkflowStep(db, ev, agent); // v1.1.2 M11 (also a text kind above)
  if (ev.kind === "bg_job" || ev.kind === "bg_job_run" || ev.kind === "turn_outcome" || ev.kind === "cron_run" || ev.kind === "cron_job") {
    applyBg(db, ev, agent);
  }
  if (SKILL_HEALTH_KINDS.has(ev.kind)) applySkillEvent(db, ev);
  if (ev.kind === "skill_run") queueSkillHealth(db, ev);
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
