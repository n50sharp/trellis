// T108 step 2: the overlord findings consumer (A9, E36-S03).
// Specification references:
// - specs/009-missions/spec.md design decision 1 (the mission state machine lives in overlord aux, driven by ledger
//   events, rebuilt by replay), decision 3 (mission_finding, evidence by `sha256:` ref), decision 5 (the board is a
//   read-side projection of replicated events), decision 10 (failures end visible, nothing silently retried)
// - specs/009-missions/tasks.md wave 0 column map (Done = done, accepted, blocked-final)
// - schema/v1/events.json task_* payloads (fleet queue projection header), mission_state_change states
//
// apply() takes every replicated ledger event in seq order: mission_* kinds go to the MissionProjection, task_* and
// mission_finding land here. A task event of a mission task moves the mission:
//   first claimed/running task           -> running   (from planned)
//   any task blocked (not final)         -> blocked
//   a step waits for the owner's Retry/Skip/Stop -> blocked (R155: the task's progress line is the question; its next line takes it back)
//   no task blocked and work under way   -> running   (from blocked, e.g. after a re-issue)
//   every task done/accepted/blocked-final -> judging
// v1.1.1 D12 (10 Dec): when a new run is set up (an ended mission goes back to draft) every open row of the older runs is closed
// (final, block_reason superseded) so an old question can never become the current one, be answered or be stopped in its place.
// The derived state is written straight to the projection (no extra ledger event), so a replay of the same events
// rebuilds the same rows; events already seen are skipped, so applying twice changes nothing.

import { MissionProjection, type MissionEvent } from "../store/projection.ts";
import { canTransition, type MissionState } from "../store/states.ts";
import type { MissionStore } from "../store/store.ts";

export const FINDINGS_PROJECTION = "fleet.mission_findings";
export const FINDINGS_EVENT_KINDS = ["mission_finding", "task_assigned", "task_claimed", "task_progress", "task_result", "task_blocked"] as const;

/**
 * R155: block_reason of a task that waits for the owner's Retry / Skip / Stop (kept in the task state, never sent as a task_blocked event).
 * The row holds `owner_question@<run_id>`: the machine renews its lease by sending task.claim again (a task_claimed event of the same run), which
 * must not clear the question; a claim of another run (the task was started again) does.
 */
export const OWNER_QUESTION = "owner_question";
export const isOwnerQuestionReason = (r: string | null | undefined): boolean => typeof r === "string" && (r === OWNER_QUESTION || r.startsWith(`${OWNER_QUESTION}@`));
/** R155: the closing words of the runner's question to the owner (runner/steps.ts pausedQuestion, watchPausedQuestion, and its "I did not understand that" reprompt). */
const OWNER_QUESTION_RE = /Reply Retry \([^)]*\), Skip \([^)]*\) or Stop \(end the mission\)\./;
export const isOwnerQuestion = (text: unknown): boolean => typeof text === "string" && OWNER_QUESTION_RE.test(text);

/** D12: block_reason of a task row closed because a newer run of its mission was set up. */
export const SUPERSEDED = "superseded";

/** D12: orders two times as times (a "+08:00" time and a "Z" time), not as text; a time that does not parse sorts as text, last. */
export function byTime(a: string, b: string): number {
  const x = Date.parse(a);
  const y = Date.parse(b);
  if (Number.isNaN(x) || Number.isNaN(y)) return Number.isNaN(x) === Number.isNaN(y) ? a.localeCompare(b) : Number.isNaN(x) ? 1 : -1;
  return x - y || a.localeCompare(b);
}

const BLOB_REF_RE = /^sha256:[0-9a-f]{64}$/;

const SQL = `
CREATE TABLE IF NOT EXISTS mission_findings (
  finding_id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  pane_event_id TEXT,
  text TEXT NOT NULL,
  evidence_refs TEXT NOT NULL DEFAULT '[]',
  flags TEXT NOT NULL DEFAULT '{}',
  event_id TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mission_findings_mission ON mission_findings(mission_id, at);
CREATE TABLE IF NOT EXISTS mission_task_states (
  task_id TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL,
  state TEXT NOT NULL,
  block_reason TEXT,
  final INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mission_task_states_mission ON mission_task_states(mission_id);
CREATE TABLE IF NOT EXISTS mission_findings_seen (
  event_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);
`;
const TABLES = ["mission_findings", "mission_task_states", "mission_findings_seen"] as const;

export interface Finding {
  finding_id: string;
  mission_id: string;
  task_id: string;
  pane_event_id: string | null;
  text: string;
  evidence_refs: string[];
  flags: { matched_interest?: string | boolean; goal_at_risk?: string | boolean };
  event_id: string;
  at: string;
}

export interface TaskStateRow {
  task_id: string;
  mission_id: string;
  state: string;
  block_reason: string | null;
  final: boolean;
  updated_at: string;
}

export interface ConsumeResult {
  applied: boolean;
  reason?: string;
  mission_id?: string;
  event_id?: string;
  /** Mission state moves this event caused (for SSE/kanban pushes by the caller). */
  changes?: Array<{ from: MissionState; to: MissionState }>;
}

export interface ConsumerOptions {
  /** Whether a task_blocked payload is final (the E31 failure breaker gave up). Default: `final === true`. */
  isFinalBlock?: (payload: Record<string, unknown>) => boolean;
}

type P = Record<string, unknown>;
type Row = Record<string, unknown>;

const TERMINAL = new Set(["done", "accepted"]);
const WORKING = new Set(["claimed", "running", "review", "returned", "done", "accepted", "blocked"]);

function toFinding(r: Row): Finding {
  return {
    finding_id: String(r.finding_id),
    mission_id: String(r.mission_id),
    task_id: String(r.task_id),
    pane_event_id: typeof r.pane_event_id === "string" ? r.pane_event_id : null,
    text: String(r.text),
    evidence_refs: JSON.parse(String(r.evidence_refs)) as string[],
    flags: JSON.parse(String(r.flags)) as Finding["flags"],
    event_id: String(r.event_id),
    at: String(r.at),
  };
}

function toTaskState(r: Row): TaskStateRow {
  return {
    task_id: String(r.task_id),
    mission_id: String(r.mission_id),
    state: String(r.state),
    block_reason: typeof r.block_reason === "string" ? r.block_reason : null,
    final: Number(r.final) === 1,
    updated_at: String(r.updated_at),
  };
}

export class FindingsConsumer {
  readonly store: MissionStore;
  readonly projection: MissionProjection;
  private readonly isFinalBlock: (p: P) => boolean;

  constructor(store: MissionStore, opts: ConsumerOptions = {}) {
    this.store = store;
    this.projection = new MissionProjection(store);
    this.isFinalBlock = opts.isFinalBlock ?? ((p) => p.final === true);
    store.db.exec(SQL);
  }

  /** Apply one replicated ledger event (any kind). Seen events and unrelated kinds change nothing. */
  apply(ev: MissionEvent): ConsumeResult {
    if (ev.kind === "mission_state_change") this.supersede(ev);
    if (ev.kind.startsWith("mission_") && ev.kind !== "mission_finding") return this.projection.apply(ev);
    if (!(FINDINGS_EVENT_KINDS as readonly string[]).includes(ev.kind)) return { applied: false, reason: `not consumed: ${ev.kind}` };
    if (this.store.stmt("SELECT 1 FROM mission_findings_seen WHERE event_id = ?").get(ev.event_id) !== undefined) {
      return { applied: false, reason: "event already applied" };
    }
    return this.store.tx(() => {
      const res = this.applyInner(ev);
      this.store.stmt("INSERT OR IGNORE INTO mission_findings_seen(event_id, seq) VALUES (?, ?)").run(ev.event_id, ev.seq);
      this.store
        .stmt(
          "INSERT INTO projection_cursor(projection, last_seq) VALUES (?, ?) ON CONFLICT(projection) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq)",
        )
        .run(FINDINGS_PROJECTION, ev.seq);
      return res;
    });
  }

  /** Drop the mission and findings tables and replay `events` in seq order. */
  rebuild(events: Iterable<MissionEvent>): { applied: number; skipped: number } {
    this.store.resetDerived();
    for (const t of TABLES) this.store.db.exec(`DROP TABLE IF EXISTS ${t}`);
    this.store.db.exec(SQL);
    this.store.stmt("DELETE FROM projection_cursor WHERE projection = ?").run(FINDINGS_PROJECTION);
    const sorted = [...events].sort((a, b) => a.seq - b.seq);
    let applied = 0;
    for (const ev of sorted) if (this.apply(ev).applied) applied++;
    return { applied, skipped: sorted.length - applied };
  }

  findings(missionId: string): Finding[] {
    return (this.store.stmt("SELECT * FROM mission_findings WHERE mission_id = ? ORDER BY at, finding_id").all(missionId) as Row[]).map(toFinding);
  }

  taskStates(missionId: string): TaskStateRow[] {
    return (this.store.stmt("SELECT * FROM mission_task_states WHERE mission_id = ? ORDER BY task_id").all(missionId) as Row[]).map(toTaskState);
  }

  /** Every derived row (missions, mission_tasks, findings, task states) in a stable order. */
  dump(): Record<string, Row[]> {
    const out = this.store.dump();
    const order: Record<string, string> = { mission_findings: "finding_id", mission_task_states: "task_id" };
    for (const [t, o] of Object.entries(order)) {
      out[t] = (this.store.db.prepare(`SELECT * FROM ${t} ORDER BY ${o}`).all() as Row[]).map((r) => ({ ...r }));
    }
    return out;
  }

  /**
   * D12: an ended mission set up again (done|failed -> draft, Missions.rerun) starts a new run: every row of it that is not final yet
   * belongs to an older run and is closed. Idempotent and replay-safe (rows that come later in the ledger are the new run's).
   */
  private supersede(ev: MissionEvent): void {
    const p = (ev.payload ?? {}) as P;
    if (typeof p.mission_id !== "string" || p.to !== "draft" || (p.from !== "done" && p.from !== "failed")) return;
    // once per event: the same move seen again (a second poll) must not close the rows of the run that started after it
    if (this.store.stmt("SELECT 1 FROM mission_findings_seen WHERE event_id = ?").get(ev.event_id) !== undefined) return;
    this.store.tx(() => {
      this.store.stmt("UPDATE mission_task_states SET final = 1, block_reason = ? WHERE mission_id = ? AND final = 0").run(SUPERSEDED, p.mission_id);
      this.store.stmt("INSERT OR IGNORE INTO mission_findings_seen(event_id, seq) VALUES (?, ?)").run(ev.event_id, ev.seq);
    });
  }

  private applyInner(ev: MissionEvent): ConsumeResult {
    const p = ev.payload;
    if (p === null || typeof p !== "object" || Array.isArray(p)) return { applied: false, reason: "payload must be an object" };
    const payload = p as P;
    const at = typeof payload.at === "string" && payload.at !== "" ? payload.at : (ev.ts ?? "");
    if (ev.kind === "mission_finding") return this.finding(ev, payload, at);
    return this.task(ev, payload, at);
  }

  private finding(ev: MissionEvent, p: P, at: string): ConsumeResult {
    for (const k of ["mission_id", "task_id", "finding_id", "text"]) {
      if (typeof p[k] !== "string" || p[k] === "") return { applied: false, reason: `${k} is required` };
    }
    const refs = p.evidence_refs ?? [];
    if (!Array.isArray(refs) || !refs.every((r) => typeof r === "string" && BLOB_REF_RE.test(r))) {
      return { applied: false, reason: "evidence_refs must be sha256: blob refs" };
    }
    const flags: P = {};
    for (const k of ["matched_interest", "goal_at_risk"]) {
      const v = p[k];
      if (typeof v === "string" ? v !== "" : v === true) flags[k] = v;
    }
    const r = this.store
      .stmt(
        `INSERT OR IGNORE INTO mission_findings(finding_id, mission_id, task_id, pane_event_id, text, evidence_refs, flags, event_id, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(p.finding_id),
        String(p.mission_id),
        String(p.task_id),
        typeof p.pane_event_id === "string" ? p.pane_event_id : null,
        String(p.text),
        JSON.stringify(refs),
        JSON.stringify(flags),
        ev.event_id,
        at,
      );
    if (Number(r.changes) === 0) return { applied: false, reason: `finding ${String(p.finding_id)} already recorded`, mission_id: String(p.mission_id) };
    return { applied: true, mission_id: String(p.mission_id), event_id: ev.event_id };
  }

  /** The mission of a task: from its create event, the tracked row, or the planned step that links it. */
  private missionOf(taskId: string, p: P): string | null {
    if (typeof p.mission_id === "string" && p.mission_id !== "") return p.mission_id;
    const t = this.store.stmt("SELECT mission_id FROM mission_task_states WHERE task_id = ?").get(taskId) as Row | undefined;
    if (t) return String(t.mission_id);
    const s = this.store.stmt("SELECT mission_id FROM mission_tasks WHERE task_id = ?").get(taskId) as Row | undefined;
    return s ? String(s.mission_id) : null;
  }

  private task(ev: MissionEvent, p: P, at: string): ConsumeResult {
    const taskId = p.task_id;
    if (typeof taskId !== "string" || taskId === "") return { applied: false, reason: "task_id is required" };
    const mission_id = this.missionOf(taskId, p);
    if (!mission_id || !this.store.get(mission_id)) return { applied: false, reason: `task ${taskId} is not a mission task` };

    let state: string | null = null;
    let block_reason: string | null = null;
    let final = false;
    switch (ev.kind) {
      case "task_assigned":
        state = "todo";
        break;
      case "task_claimed": {
        state = "claimed";
        // R155: a lease renewal of the run that asked is not an answer: the task still waits for the owner
        const now = this.store.stmt("SELECT state, block_reason FROM mission_task_states WHERE task_id = ?").get(taskId) as Row | undefined;
        const run = typeof p.run_id === "string" ? p.run_id : "";
        if (now && now.state === "blocked" && run !== "" && now.block_reason === `${OWNER_QUESTION}@${run}`) state = null;
        break;
      }
      case "task_progress":
        state = p.op === "comment" || p.op === "attach" ? null : isOwnerQuestion(p.text) ? "blocked" : "running";
        if (state === "blocked") block_reason = typeof p.run_id === "string" && p.run_id !== "" ? `${OWNER_QUESTION}@${p.run_id}` : OWNER_QUESTION; // R155: not final; the machine's next progress line (the owner answered) moves it back
        break;
      case "task_result":
        state = typeof p.outcome === "string" && p.outcome !== "" ? p.outcome : "done";
        break;
      case "task_blocked":
        state = "blocked";
        block_reason = typeof p.block_reason === "string" ? p.block_reason : null;
        final = this.isFinalBlock(p);
        break;
    }
    // D12: a late line from a task of an older run never opens its closed row again
    const closed = this.store.stmt("SELECT 1 FROM mission_task_states WHERE task_id = ? AND final = 1 AND block_reason = ?").get(taskId, SUPERSEDED) !== undefined;
    if (closed) return { applied: true, mission_id, event_id: ev.event_id, changes: [] };
    if (state !== null) {
      this.store
        .stmt(
          `INSERT INTO mission_task_states(task_id, mission_id, state, block_reason, final, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(task_id) DO UPDATE SET state = excluded.state, block_reason = excluded.block_reason, final = excluded.final,
             updated_at = excluded.updated_at`,
        )
        .run(taskId, mission_id, state, block_reason, final ? 1 : 0, at);
    }
    return { applied: true, mission_id, event_id: ev.event_id, changes: this.drive(mission_id, at) };
  }

  /** Move the mission to the state its tasks imply, through `running` when no direct transition exists. */
  private drive(missionId: string, at: string): Array<{ from: MissionState; to: MissionState }> {
    const m = this.store.get(missionId)!;
    const all = this.taskStates(missionId);
    const tracked = new Set(all.map((r) => r.task_id));
    // D12: an older run's closed rows do not move the current run
    const rows = all.filter((r) => !(r.final && r.block_reason === SUPERSEDED));
    const planned = this.store.tasks(missionId).filter((t) => t.task_id !== null && !tracked.has(t.task_id)).length;
    const total = rows.length + planned;
    const terminal = (r: TaskStateRow) => TERMINAL.has(r.state) || (r.state === "blocked" && r.final);

    let want: MissionState | null = null;
    if (total > 0 && planned === 0 && rows.every(terminal)) want = "judging";
    else if (rows.some((r) => r.state === "blocked" && !r.final)) want = "blocked";
    else if (rows.some((r) => WORKING.has(r.state))) want = "running";
    if (!want || want === m.state) return [];

    let path: MissionState[] = [];
    if (canTransition(m.state, want)) path = [want];
    else if (m.state !== "running" && canTransition(m.state, "running") && canTransition("running", want)) path = ["running", want];
    const changes: Array<{ from: MissionState; to: MissionState }> = [];
    let from = m.state;
    for (const to of path) {
      this.store.setState(missionId, to, at);
      changes.push({ from, to });
      from = to;
    }
    return changes;
  }
}
