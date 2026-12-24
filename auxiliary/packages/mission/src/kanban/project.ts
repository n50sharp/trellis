// Mission kanban: a read-side projection of the replicated ledger.
// Specification references:
// - specs/009-missions/spec.md design decision 5 (the board is a derived projection rebuilt from the ledger, event to
//   screen within 2 s), decision 6 (columns from task state), decision 9 (pane_action carries mission_id/task_id),
//   scenario 4 (In progress card with its last progress line; one click opens the minion's app on the canvas)
// - specs/009-missions/tasks.md sprint 10 wave 0: GET /mission/api/<id>/kanban card shape and column map
//
// Nothing here is stored: apply() folds ledger events into memory, so a restart replays the ledger (rebuild()).
// The app of a card is whatever the task's app record names; no app is known here.
// A mission card's task (docs/v1.3.0/mission-cards-design.md 8.5) also carries its number, its gates and the cards it waits for.

import { cardOfBody, reportOf } from "../card/accept.ts";
import type { CardReportGate } from "../card/types.ts";
import { capDetail } from "../runner/cap_text.ts";
import { planStepDetail, type PlanStepDetail, type PlanWordsStep } from "../plan/plan_words.ts";
import type { MissionReport } from "./report.ts";

export const COLUMNS = ["todo", "assigned", "in_progress", "needs_you", "done"] as const;
export type Column = (typeof COLUMNS)[number];

export const PROGRESS_MAX = 200;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 30_000;

export interface KanbanCard {
  task_id: string;
  mission_id: string;
  title: string;
  /** The minion working (or assigned) the task; null while it waits for "any capable minion". */
  minion: string | null;
  /** App name from the task's app record (name, else app_id, else origin). */
  app: string | null;
  state: string;
  block_reason?: string;
  /** The plain line for a task blocked on a cap or an error ("Ran out of time on step 2 of 5 ..."); absent when there is none. */
  block_detail?: string;
  /** In progress and the minion missed heartbeats. */
  degraded: boolean;
  /** Last task.progress text, at most 200 characters. */
  progress: string;
  /** Label of the last pane_action under this task. */
  last_step: string;
  pane_id?: string;
  /** Open chat action (alert or approval) waiting on the owner. */
  msg_id?: string;
  /**
   * Every plan step this task does, in the owner's words: the step, the skill or
   * app command with its inputs (or "No skill: ..." and why) and what "done" means, the same words as the plan card in Agent Chat
   * (plan/plan_words.ts planStepDetail). Absent when the task carries no step detail.
   */
  steps?: PlanStepDetail[];
  /** A mission card's task only: "Card card_no of cards". */
  card_no?: number;
  cards?: number;
  /** The card's gates in plan order; `met` is the runner's verdict, absent until the card's report is in. */
  gates?: KanbanGate[];
  /** Numbers of the cards this one still waits for, ascending; absent when none. */
  waits_for?: number[];
}

export interface KanbanGate {
  id: string;
  says: string;
  met?: CardReportGate["met"];
}

export interface MinionStatus {
  minion: string;
  online: boolean;
  /** Milliseconds since its last heartbeat or task activity; null when never seen. */
  heartbeat_age_ms: number | null;
  current_task: string | null;
}

export type Columns = Record<Column, KanbanCard[]>;

export interface KanbanBoard {
  mission_id?: string;
  minion?: string;
  columns: Columns;
  minions: MinionStatus[];
  /** One plain report kept on the mission's board card once the mission ends. */
  report?: MissionReport;
  /** Every run's report, oldest first, when the mission has run more than once (`report` is the latest). */
  reports?: MissionReport[];
}

/** The part of a ledger event the projection reads (a LedgerEvent from @trellis/aux-sdk fits). */
export interface KanbanEvent {
  seq?: number;
  event_id?: string;
  kind: string;
  ts?: string;
  payload?: unknown;
}

interface TaskRow {
  task_id: string;
  mission_id: string;
  title: string;
  assignee: string;
  claimed_by: string | null;
  app: string | null;
  state: string;
  block_reason?: string;
  block_detail?: string;
  block_final: boolean;
  progress: string;
  last_step: string;
  pane_id?: string;
  steps?: PlanStepDetail[];
  card?: { card_no: number; cards: number; gates: KanbanGate[]; parents: string[] };
  seq: number;
}

type P = Record<string, unknown>;

const s = (p: P, k: string): string | undefined => (typeof p[k] === "string" && p[k] !== "" ? (p[k] as string) : undefined);

/** The plan steps of a task, from the steps_meta its task_assigned body carries (plan/fanout.ts), in the owner's words. */
function stepDetailsOf(p: P): PlanStepDetail[] | undefined {
  let b: unknown = p["body"];
  if (typeof b === "string") {
    try {
      b = JSON.parse(b);
    } catch {
      return undefined;
    }
  }
  const meta = b && typeof b === "object" ? (b as P)["steps_meta"] : undefined;
  if (!Array.isArray(meta)) return undefined;
  const assignee = s(p, "assignee") ?? "";
  const out: PlanStepDetail[] = [];
  meta.forEach((m, i) => {
    if (!m || typeof m !== "object" || typeof (m as P).instruction !== "string" || !((m as P).instruction as string).trim()) return;
    try {
      out.push(planStepDetail({ ...(m as PlanWordsStep), assignee }, i + 1));
    } catch {
      // a bad step never breaks the board
    }
  });
  return out.length > 0 ? out : undefined;
}

/** The mission card of a task_assigned payload (body.card, plan/fanout.ts); undefined for every other task. */
function cardRowOf(p: P): TaskRow["card"] {
  const card = cardOfBody(s(p, "body") ?? "")?.card;
  if (!card) return undefined;
  const gates = (Array.isArray(card.gates) ? card.gates : []).flatMap((g) => (typeof g?.id === "string" && typeof g.says === "string" ? [{ id: g.id, says: g.says }] : []));
  const parents = Array.isArray(p.parents) ? p.parents.filter((id): id is string => typeof id === "string") : [];
  return { card_no: card.card_no, cards: card.cards, gates, parents };
}

/** Column of a task state (decision 6). blockFinal: the block ends the task; openAction: a chat action waits on the owner. */
export function columnOf(state: string, opts: { blockFinal?: boolean; openAction?: boolean } = {}): Column {
  if (state === "done" || state === "accepted") return "done";
  if (state === "blocked") return opts.blockFinal ? "done" : "needs_you";
  if (opts.openAction || state === "returned" || state === "review") return "needs_you";
  if (state === "claimed") return "assigned";
  if (state === "running") return "in_progress";
  return "todo";
}

function appName(app: unknown): string | null {
  if (typeof app === "string") return app;
  if (app === null || typeof app !== "object") return null;
  const a = app as P;
  return s(a, "name") ?? s(a, "app_id") ?? s(a, "origin") ?? null;
}

function emptyColumns(): Columns {
  return { todo: [], assigned: [], in_progress: [], needs_you: [], done: [] };
}

export interface KanbanProjectionOptions {
  now?: () => number;
  /** A minion is offline (its running cards degraded) after this many ms without a heartbeat. */
  heartbeatTimeoutMs?: number;
  /**
   * Whether a mission is still open. With it, `trim()` drops every ended mission not touched in the last `keepMs` (24 h):
   * its cards, report and report history. Missing: nothing is dropped.
   */
  isOpen?: (missionId: string) => boolean;
  /** Every kanban event of one mission from the ledger (its own and its tasks'), for a mission that left memory; `ensure()` calls it. */
  load?: (missionId: string) => Promise<KanbanEvent[]>;
  keepMs?: number;
}

const KEEP_MS = 24 * 3600 * 1000;
const HOLD_MS = 10 * 60 * 1000;

export class KanbanProjection {
  private readonly tasks = new Map<string, TaskRow>();
  private readonly lastSeen = new Map<string, number>();
  /** task_id -> open chat action msg_id (approvals from the ledger, alerts from the chat via setOpenAction). */
  private readonly openActions = new Map<string, Map<string, string>>();
  private readonly approvalTask = new Map<string, string>();
  private readonly endedMissions = new Set<string>();
  private readonly reports = new Map<string, MissionReport>();
  private readonly reportHistory = new Map<string, Map<string, MissionReport>>();
  private readonly listeners = new Set<(missionId: string) => void>();
  /** Mission -> its task ids, when it was last touched (ms), the missions that left memory, and ones a page asked for (hold until ms). */
  private readonly missionTasks = new Map<string, Set<string>>();
  private readonly touched = new Map<string, number>();
  private readonly gone = new Set<string>();
  private readonly holdUntil = new Map<string, number>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly buffered = new Map<string, KanbanEvent[]>();
  private readonly o: KanbanProjectionOptions;
  private readonly now: () => number;
  readonly heartbeatTimeoutMs: number;

  constructor(opts: KanbanProjectionOptions = {}) {
    this.o = opts;
    this.now = opts.now ?? Date.now;
    this.heartbeatTimeoutMs = opts.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
  }

  /** Called with the mission id each time an event changed something on its board. */
  onChange(fn: (missionId: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Replay events in seq order into a fresh projection state. */
  rebuild(events: Iterable<KanbanEvent>): void {
    this.tasks.clear();
    this.openActions.clear();
    this.approvalTask.clear();
    this.endedMissions.clear();
    this.reports.clear();
    this.reportHistory.clear();
    this.missionTasks.clear();
    this.touched.clear();
    this.gone.clear();
    this.holdUntil.clear();
    const sorted = [...events].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    for (const ev of sorted) this.apply(ev);
  }

  /** A minion's heartbeat (registry/health); task activity counts as one too. */
  noteHeartbeat(minion: string, atMs: number = this.now()): void {
    const prev = this.lastSeen.get(minion) ?? -Infinity;
    if (atMs > prev) this.lastSeen.set(minion, atMs);
  }

  /** Open (msgId) or close (null) a chat action waiting on the owner for a task. Returns its mission id. */
  setOpenAction(taskId: string, key: string, msgId: string | null): string | null {
    const t = this.tasks.get(taskId);
    let m = this.openActions.get(taskId);
    if (msgId === null) m?.delete(key);
    else {
      if (!m) this.openActions.set(taskId, (m = new Map()));
      m.set(key, msgId);
    }
    if (t) this.emit(t.mission_id);
    return t?.mission_id ?? null;
  }

  /** `<task_id> <pane_id>` pairs Kheira's clean-up dropped (a window that is gone). The node keeps them in a file and reloads them here before replaying the ledger. */
  private readonly clearedPanes = new Set<string>();

  /** Every card that still carries a window id, with the machine (node id) the window belongs to; the leftovers finder checks each against that machine's windows. */
  paneRefs(): Array<{ task_id: string; mission_id: string; pane_id: string; minion: string | null }> {
    return [...this.tasks.values()].flatMap((t) => (t.pane_id && !this.clearedPanes.has(`${t.task_id} ${t.pane_id}`) ? [{ task_id: t.task_id, mission_id: t.mission_id, pane_id: t.pane_id, minion: this.minionOf(t) }] : []));
  }

  /** Drop the card's window id for good (Kheira's clean-up). Returns false when the card has none. */
  clearPaneRef(task_id: string): boolean {
    const t = this.tasks.get(task_id);
    if (!t?.pane_id || this.clearedPanes.has(`${t.task_id} ${t.pane_id}`)) return false;
    this.clearedPanes.add(`${t.task_id} ${t.pane_id}`);
    this.emit(t.mission_id);
    return true;
  }

  /** Restore the pairs a previous run cleared (call before replaying the ledger). */
  restoreClearedPanes(pairs: Iterable<string>): void {
    for (const k of pairs) this.clearedPanes.add(k);
  }

  clearedPaneRefs(): string[] {
    return [...this.clearedPanes];
  }

  /** Fold one ledger event. Returns the mission id whose board changed, or null. Never throws on bad payloads. */
  apply(ev: KanbanEvent): string | null {
    const p = ev.payload;
    if (p === null || typeof p !== "object" || Array.isArray(p)) return null;
    const changed = this.applyInner(ev, p as P);
    if (changed) {
      const at = ev.ts ? Date.parse(ev.ts) : NaN;
      this.touched.set(changed, Math.max(this.touched.get(changed) ?? 0, Number.isFinite(at) ? at : this.now()));
      if (this.loading.has(changed)) (this.buffered.get(changed) ?? this.buffered.set(changed, []).get(changed)!).push(ev);
      this.emit(changed);
    }
    return changed;
  }

  /** Something happens in this mission now: it stays held for the next 24 h. */
  touch(missionId: string): void {
    if (this.touched.has(missionId)) this.touched.set(missionId, Math.max(this.touched.get(missionId)!, this.now()));
  }

  /** Ids of the missions whose cards or reports are in memory. */
  heldMissions(): string[] {
    return [...this.touched.keys()];
  }

  /**
   * Drop every ended mission not touched in the last 24 h (and not asked for in the last ten minutes) from memory: its cards, open
   * actions, report and report history. `ensure()` reads one back from the ledger. Returns how many missions left.
   */
  trim(): number {
    const isOpen = this.o.isOpen;
    if (!isOpen) return 0;
    const now = this.now();
    const keepMs = this.o.keepMs ?? KEEP_MS;
    const out = new Set<string>();
    for (const [m, at] of this.touched) if (!isOpen(m) && now - at >= keepMs && now >= (this.holdUntil.get(m) ?? 0)) out.add(m);
    if (out.size === 0) return 0;
    const taskIds = new Set<string>();
    for (const m of out) {
      for (const id of this.missionTasks.get(m) ?? []) {
        this.tasks.delete(id);
        this.openActions.delete(id);
        taskIds.add(id);
      }
      this.missionTasks.delete(m);
      this.reports.delete(m);
      this.reportHistory.delete(m);
      this.endedMissions.delete(m);
      this.touched.delete(m);
      this.holdUntil.delete(m);
      this.gone.add(m);
    }
    for (const [req, id] of this.approvalTask) if (taskIds.has(id)) this.approvalTask.delete(req);
    return out.size;
  }

  /** Make `board(missionId)` whole again for a mission that left memory: its events are read from the ledger once and kept ten minutes. */
  async ensure(missionId: string): Promise<void> {
    if (!this.gone.has(missionId) || !this.o.load) return;
    let p = this.loading.get(missionId);
    if (!p) this.loading.set(missionId, (p = this.hydrate(missionId).finally(() => (this.loading.delete(missionId), this.buffered.delete(missionId)))));
    await p;
  }

  private async hydrate(missionId: string): Promise<void> {
    const events = [...(await this.o.load!(missionId))]; // the loader answers in arrival order (own ledger, then replicated), as the live fold saw them
    for (const id of this.missionTasks.get(missionId) ?? []) (this.tasks.delete(id), this.openActions.delete(id));
    this.missionTasks.delete(missionId);
    this.reports.delete(missionId);
    this.reportHistory.delete(missionId);
    this.endedMissions.delete(missionId);
    const fold = (ev: KanbanEvent): void => {
      const p = ev.payload;
      if (p === null || typeof p !== "object" || Array.isArray(p)) return;
      const changed = this.applyInner(ev, p as P);
      if (!changed) return;
      const at = ev.ts ? Date.parse(ev.ts) : NaN;
      this.touched.set(changed, Math.max(this.touched.get(changed) ?? 0, Number.isFinite(at) ? at : this.now()));
    };
    for (const ev of events) fold(ev);
    for (const ev of this.buffered.get(missionId) ?? []) fold(ev); // lines that came in while the ledger was read
    this.gone.delete(missionId);
    this.touched.set(missionId, this.touched.get(missionId) ?? this.now());
    this.holdUntil.set(missionId, this.now() + HOLD_MS);
  }

  private applyInner(ev: KanbanEvent, p: P): string | null {
    const task_id = s(p, "task_id");
    const t = task_id ? this.tasks.get(task_id) : undefined;
    const atMs = ev.ts ? Date.parse(ev.ts) : NaN;
    const seen = (minion: string | null) => {
      if (minion) this.noteHeartbeat(minion, Number.isFinite(atMs) ? atMs : this.now());
    };
    switch (ev.kind) {
      case "task_assigned": {
        if (!task_id) return null;
        if (p.op === "assign") {
          if (!t) return null;
          const a = s(p, "assignee");
          if (a) t.assignee = a;
          t.state = "ready";
          t.claimed_by = null;
          delete t.block_reason;
          delete t.block_detail;
          t.block_final = false;
          for (const g of t.card?.gates ?? []) delete g.met; // the next try has no report yet
          return t.mission_id;
        }
        const mission_id = s(p, "mission_id");
        if (!mission_id || t) return null;
        const parents = Array.isArray(p.parents) && p.parents.length > 0;
        const steps = stepDetailsOf(p);
        const card = cardRowOf(p);
        this.tasks.set(task_id, {
          task_id,
          mission_id,
          title: s(p, "title") ?? "",
          assignee: s(p, "assignee") ?? "",
          claimed_by: null,
          app: appName(p.app),
          state: parents ? "todo" : "ready",
          block_final: false,
          progress: "",
          last_step: "",
          ...(steps ? { steps } : {}),
          ...(card ? { card } : {}),
          seq: ev.seq ?? this.tasks.size,
        });
        let ids = this.missionTasks.get(mission_id);
        if (!ids) this.missionTasks.set(mission_id, (ids = new Set()));
        ids.add(task_id);
        return mission_id;
      }
      case "task_claimed": {
        if (!t) return null;
        const by = s(p, "claimed_by") ?? null;
        seen(by);
        if (t.state === "claimed" || t.state === "running") return null; // lease renewal
        t.claimed_by = by;
        t.state = "claimed";
        return t.mission_id;
      }
      case "task_progress": {
        if (!t || p.op === "comment" || p.op === "attach") return null;
        seen(t.claimed_by);
        t.state = "running";
        const text = s(p, "text");
        if (text !== undefined) t.progress = text.slice(0, PROGRESS_MAX);
        return t.mission_id;
      }
      case "task_result": {
        const outcome = s(p, "outcome");
        if (!t || !outcome) return null;
        t.state = outcome;
        // Only the review result carries the report; accepted, done and returned keep its marks.
        const report = t.card ? reportOf(p.report) : null;
        if (report) {
          for (const g of t.card!.gates) {
            const met = report.gates.find((r) => r.id === g.id)?.met;
            if (met) g.met = met;
            else delete g.met;
          }
        }
        return t.mission_id;
      }
      case "task_blocked": {
        if (!t) return null;
        t.state = "blocked";
        t.block_reason = s(p, "block_reason") ?? "blocked";
        const line = capDetail(t.block_reason, p["detail"]); // R87: the plain "Ran out of time on step N of M" line
        if (line) t.block_detail = line;
        else delete t.block_detail;
        t.block_final = p.final === true;
        return t.mission_id;
      }
      case "pane_opened":
      case "pane_action": {
        const pane_id = s(p, "pane_id");
        if (!t || !pane_id) return null;
        t.pane_id = pane_id;
        if (ev.kind === "pane_action") t.last_step = s(p, "summary") ?? s(p, "kind") ?? "";
        return t.mission_id;
      }
      case "approval_requested": {
        const req = s(p, "request_id");
        if (!t || !req) return null;
        this.approvalTask.set(req, t.task_id);
        this.setOpenActionQuiet(t.task_id, `approval:${req}`, s(p, "msg_id") ?? req);
        return t.mission_id;
      }
      case "approval_decided":
      case "approval_expired": {
        const req = s(p, "request_id");
        const tid = req ? this.approvalTask.get(req) : undefined;
        const row = tid ? this.tasks.get(tid) : undefined;
        if (!req || !row) return null;
        this.approvalTask.delete(req);
        this.openActions.get(row.task_id)?.delete(`approval:${req}`);
        return row.mission_id;
      }
      case "mission_state_change": {
        const mission_id = s(p, "mission_id");
        if (!mission_id) return null;
        if (p.to === "done" || p.to === "failed") this.endedMissions.add(mission_id);
        else this.endedMissions.delete(mission_id);
        return mission_id;
      }
      case "mission_msg": {
        const mission_id = s(p, "mission_id");
        const msg_id = s(p, "msg_id");
        if (!mission_id || !msg_id?.startsWith("report:")) return null;
        if (p.report && typeof p.report === "object" && !Array.isArray(p.report)) {
          this.reports.set(mission_id, p.report as MissionReport);
          // Every run's report stays (a rerun posts its own, under its own msg_id)
          let h = this.reportHistory.get(mission_id);
          if (!h) this.reportHistory.set(mission_id, (h = new Map()));
          h.set(msg_id, p.report as MissionReport);
          return mission_id;
        }
        return null;
      }
    }
    return null;
  }

  private setOpenActionQuiet(taskId: string, key: string, msgId: string): void {
    let m = this.openActions.get(taskId);
    if (!m) this.openActions.set(taskId, (m = new Map()));
    m.set(key, msgId);
  }

  private emit(missionId: string): void {
    for (const fn of this.listeners) {
      try {
        fn(missionId);
      } catch {
        // a listener never breaks the projection
      }
    }
  }

  private minionOf(t: TaskRow): string | null {
    if (t.claimed_by) return t.claimed_by;
    return t.assignee.startsWith("minion:") ? t.assignee.slice("minion:".length) : null;
  }

  /** Card numbers of the parents that are not finished yet, ascending. */
  private waitsFor(parents: string[]): number[] {
    return parents
      .flatMap((id) => {
        const p = this.tasks.get(id);
        return p?.card && columnOf(p.state) !== "done" ? [p.card.card_no] : [];
      })
      .sort((a, b) => a - b);
  }

  private online(minion: string | null): boolean {
    if (!minion) return false;
    const at = this.lastSeen.get(minion);
    return at !== undefined && this.now() - at <= this.heartbeatTimeoutMs;
  }

  private card(t: TaskRow): { column: Column; card: KanbanCard } {
    const minion = this.minionOf(t);
    const actions = this.openActions.get(t.task_id);
    const msg_id = actions && actions.size > 0 ? [...actions.values()][0] : undefined;
    const blockFinal = t.block_final || this.endedMissions.has(t.mission_id);
    const column = columnOf(t.state, { blockFinal, openAction: msg_id !== undefined });
    const card: KanbanCard = {
      task_id: t.task_id,
      mission_id: t.mission_id,
      title: t.title,
      minion,
      app: t.app,
      state: t.state,
      degraded: t.state === "running" && !this.online(minion),
      progress: t.progress,
      last_step: t.last_step,
    };
    if (t.block_reason !== undefined && t.state === "blocked") card.block_reason = t.block_reason;
    if (t.block_detail !== undefined && t.state === "blocked") card.block_detail = t.block_detail;
    if (t.pane_id && !this.clearedPanes.has(`${t.task_id} ${t.pane_id}`)) card.pane_id = t.pane_id;
    if (msg_id !== undefined && column === "needs_you") card.msg_id = msg_id;
    if (t.steps) card.steps = t.steps.map((d) => ({ ...d }));
    if (t.card) {
      card.card_no = t.card.card_no;
      card.cards = t.card.cards;
      card.gates = t.card.gates.map((g) => ({ ...g }));
      const waits = this.waitsFor(t.card.parents);
      if (waits.length > 0) card.waits_for = waits;
    }
    return { column, card };
  }

  private boardOf(rows: TaskRow[]): Pick<KanbanBoard, "columns" | "minions"> {
    const columns = emptyColumns();
    const current = new Map<string, string | null>();
    for (const t of [...rows].sort((a, b) => a.seq - b.seq)) {
      const { column, card } = this.card(t);
      columns[column].push(card);
      if (card.minion) {
        if (!current.has(card.minion)) current.set(card.minion, null);
        if (column === "assigned" || column === "in_progress") current.set(card.minion, card.task_id);
      }
    }
    const minions: MinionStatus[] = [...current.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([minion, current_task]) => {
        const at = this.lastSeen.get(minion);
        return {
          minion,
          online: this.online(minion),
          heartbeat_age_ms: at === undefined ? null : Math.max(0, this.now() - at),
          current_task,
        };
      });
    return { columns, minions };
  }

  /** Every task of one mission in exactly one column, plus its minions. */
  board(missionId: string): KanbanBoard {
    const report = this.reports.get(missionId);
    const all = [...(this.reportHistory.get(missionId)?.values() ?? [])].sort((a, b) => (a.run ?? 1) - (b.run ?? 1) || a.at.localeCompare(b.at));
    return { mission_id: missionId, ...this.boardOf([...this.tasks.values()].filter((t) => t.mission_id === missionId)), ...(report ? { report } : {}), ...(all.length > 1 ? { reports: all } : {}) };
  }

  /** One minion's cards across missions (the side panel); minion is a node id or the assignee form minion:<id>. */
  minionBoard(minion: string): KanbanBoard {
    const id = minion.startsWith("minion:") ? minion.slice("minion:".length) : minion;
    return { minion, ...this.boardOf([...this.tasks.values()].filter((t) => this.minionOf(t) === id)) };
  }

  /** Mission ids that have at least one task. */
  missions(): string[] {
    return [...new Set([...this.tasks.values()].map((t) => t.mission_id))];
  }
}

/** Fold a recorded event list and return one mission's board. */
export function projectKanban(events: Iterable<KanbanEvent>, missionId: string, opts: KanbanProjectionOptions = {}): KanbanBoard {
  const k = new KanbanProjection(opts);
  k.rebuild(events);
  return k.board(missionId);
}
