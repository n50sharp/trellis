// Approvals in Agent Chat (card t_62ed9b76). An action that needs the owner's approval (a mission step in Operator
// mode, an irreversible click) shows up as a chat message with Approve / Deny buttons instead of waiting where no
// screen offers it. The pane controller announces each approval it waits on (pending) and how it ended; Approve or
// Deny is decided by the page: the overlord's canvas route (/canvas/approvals/<id>, human:<login>, forwarded to the
// minion's broker for a minion pane) or, on a minion's own page, the pane controller's local decision. Never the core's
// approvals.decide over the aux socket: that principal is refused (admin only). The decision releases the waiting action at once.
// R73 (v0.10.15): a request never ends as a "Timed out" line. When the pane controller gives up waiting (timeout, expired) the
// message stays open with Approve / Deny (`late`): the owner's answer is still recorded and passed to onLate, so the agent can be
// told to retry. It closes when the owner answers, or when the run is stopped (cancel / cancelAll).
// R80 (v0.11.1): EVERY approval of the node is one of these messages, nothing sits over the page. Besides the pane and terminal
// requests above, the node's Apprentice run approvals and Learn API approvals (trust/run_approvals.ts) are listed here with
// kind "run" / "learn_api" and decided here (request ids `run:<n>`). Each message carries state, decided_by, decided_at and
// expires_at, so the page can say who answered and when, or that it ran out of time.
// R113k (v1.0.7, Cheng 5 Dec: "approval should run out after 15 mins"): EVERY approval (pane, terminal, run, explore, Watch/Learn,
// plan) has ONE limit of 15 minutes (APPROVAL_LIMIT_MS). When it runs out the card ends as "expired" and says "ran out of time", the
// waiting action is refused (a run / Learn approval is cancelled so its task hears "no"; the pane controller does the same for its
// own wait), and it is never reopened (R73's "late" reopening is gone). Stop (chat word "stop", the page's Stop, POST cancel) closes
// every open approval of the chat, run and Learn ones too, as "cancelled" with stopped: true ("Stopped: ...").
import type http from "node:http";

import { clockWords, formatPlanDetail } from "../plan/plan_words.ts";
import { runApprovals as nodeRunApprovals, type RunApproval, type RunApprovals } from "../trust/run_approvals.ts";

/** R113k: how long ANY approval waits for the owner, in total. The pane controller (APPROVAL_HOLD_MS) and the run approvals use the same 15 minutes. */
export const APPROVAL_LIMIT_MS = 15 * 60_000;

export type ChatApprovalState = "pending" | "approved" | "denied" | "changed" | "skipped" | "expired" | "timeout" | "cancelled";
/** R197: "change" (with the new text as the note) and "skip" also answer an Apprentice step ask (trust/run_approvals.ts kind "step"). */
export type ChatApprovalDecision = "approve" | "deny" | "change" | "skip" | "cancel";

export interface PlanApprovalStep {
  step_no: number;
  instruction: string;
  assignee: string;
  app_id?: string | null;
  app_origin?: string | null;
  app?: { name?: string | null; origin?: string | null; app_id?: string | null } | string | null;
  goal?: string;
  done_when?: string;
  kind?: "once" | "watch";
  every_s?: number;
  for_min?: number;
  /** R140: how the step is done: a skill or the app's command ("command:<name>") with its inputs, "direct" or "agent". */
  way_hint?: "direct" | "agent" | { skill: string; inputs?: Record<string, string> } | null;
}

export interface PlanApprovalInput {
  mission_id: string;
  revision: number;
  title?: string;
  steps: PlanApprovalStep[];
  /** R140: machine names by node id, so a step says "on effibit01", not the node id. */
  machines?: Record<string, string>;
  /** R170: what the owner changed (their Change words): the card starts with them as "Changed as you asked". */
  changes?: string[];
}

export type PlanDecisionHandler = (p: {
  mission_id: string;
  revision: number;
  decision: "approve" | "change" | "cancel";
  by?: string;
  note?: string;
}) => void | Promise<void>;

/** What the pane controller reports (pane/src/controller/owner_turns.ts ApprovalNotice, structurally). */
export interface ApprovalNoticeIn {
  request_id: string;
  state: ChatApprovalState;
  pane_id: string;
  step: number;
  kind: string;
  label: string;
  summary: string;
  wait_ms: number;
  deadline: number;
  /** The minion the approval waits on, when the overlord's chat shows it (the canvas route forwards the decision there). */
  node?: string;
}

export interface ChatApproval {
  request_id: string;
  state: ChatApprovalState;
  label: string;
  summary: string;
  kind: string;
  /** Seconds the agent waits for a decision. */
  wait_s: number;
  /** Epoch ms when the wait ends. */
  deadline: number;
  /** The minion the approval waits on (absent: this node). The panel sends it with the canvas decision. */
  node?: string;
  /** Old (R73): the agent stopped waiting and the request stayed open. R113k never sets it; kept so older messages still read. */
  late?: boolean;
  /** R113k: closed by Stop (state "cancelled"); the text says "Stopped". */
  stopped?: boolean;
  /** R80: who answered (the owner's login) and when (ISO time); set once the owner decided. */
  decided_by?: string;
  decided_at?: string;
  /** R80 / R113k: ISO time the request runs out of time (every kind has one). */
  expires_at?: string;
  /** R112c: mission and plan revision for a plan approval message. */
  mission_id?: string;
  revision?: number;
  /** R197: the answers the card offers (absent: Approve / Deny). An Apprentice step ask: approve, change, skip, deny (= Stop). */
  choices?: Array<"approve" | "change" | "skip" | "deny">;
  /** R197: the step an Apprentice step ask is for, and the owner's changed text once answered with Change. */
  step?: number;
  edited_text?: string;
}

/** A chat message that carries an approval; the Agent Chat panel draws Approve / Deny on a pending one. */
export interface ChatApprovalMessage {
  msg_id: string;
  role: "agent";
  text: string;
  at: string;
  approval: ChatApproval;
}

export class ChatApprovalError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ChatApprovals {
  /** The pane controller's announcement (wire it to PaneController onApprovalNotice). */
  notice(n: ApprovalNoticeIn): void;
  /** Calls fn for every notice (the minion forwards them to the overlord's chat); returns the way to stop. */
  subscribe(fn: (n: ApprovalNoticeIn) => void): () => void;
  /** One message per approval, oldest first. */
  messages(): ChatApprovalMessage[];
  /** Approve or deny a pending approval: asks the core, answers the new state. */
  decide(requestId: string, decision: ChatApprovalDecision, by?: string, note?: string): Promise<{ request_id: string; state: ChatApprovalState; decided_by?: string; decided_at?: string }>;
  /** R112c: post the mission's plan as one plain approval message with Approve / Change / Cancel. */
  postPlan(p: PlanApprovalInput): ChatApprovalMessage;
  /** R112c: wire the handler that runs on Approve / Change / Cancel for a plan approval. */
  setPlanHandler(fn: PlanDecisionHandler): void;
  /** A waiting action on this node asks to hear the owner's decision made here (terminal OK, D14); absent when the node has none. */
  watch?(requestId: string): { done: Promise<"approve" | "deny">; stop(): void };
  /** R111b: the requests still waiting for the owner, with what each waits on (the clean-up finder checks that it still exists). */
  open?(): Array<{ request_id: string; pane_id?: string; node?: string; mission_id?: string }>;
  /** Closes one open request because the run was stopped; false when it is not open. */
  cancel(requestId: string): boolean;
  /** Closes every open request because the run was stopped; answers how many. */
  cancelAll(): number;
}

export interface ChatApprovalsDeps {
  /** R80: the node's run approvals listed (and decided) here as messages. Default: the node's own; null = none. */
  runApprovals?: RunApprovals | null;
  /** Records the owner's decision where the waiting action can see it (a minion page: the pane controller, LocalDecisions). */
  decide: (requestId: string, decision: "approve" | "deny") => Promise<unknown>;
  watch?: (requestId: string) => { done: Promise<"approve" | "deny">; stop(): void };
  /** Old (R73): the owner answered a request the agent had stopped waiting for. R113k never calls it: a request that ran out of time is closed. */
  onLate?: (a: ChatApproval, decision: "approve" | "deny") => void | Promise<void>;
  /** R112c: called when the owner clicks Approve / Change / Cancel on a plan approval message. */
  onPlanDecision?: PlanDecisionHandler;
  now?: () => Date;
  max?: number;
  /** R113k: the one limit (default APPROVAL_LIMIT_MS). */
  limitMs?: number;
  /** R113k: a timer (default setTimeout, unref'd); answers the way to stop it. A test passes a fake clock's. */
  timer?: (fn: () => void, ms: number) => () => void;
}

/**
 * R112c / R140 / R147 / R161: the plan the owner approves: a head line, then ONE plain line per step ("Step 2: Zoom to ... (skill: ...)",
 * the skill named only when a learned skill will be used): plan/plan_words.ts, shared with the mission chat line on start. The R147
 * blocks (machine, inputs, done when) are not in the card.
 */
export function formatPlanSummary(p: PlanApprovalInput): string {
  const changed = (p.changes ?? []).filter((c) => c.trim() !== "");
  return [...(changed.length ? [`Changed as you asked: ${changed.join("; ")}`] : []), formatPlanDetail(p)].join("\n\n");
}

/** The plain reason a closed approval cannot be answered any more. */
function closedWords(state: ChatApprovalState): string {
  return state === "expired" || state === "timeout" ? "this approval ran out of time, so it can not be answered any more" : `this approval is already ${state}`;
}

function words(a: ChatApproval): string {
  return a.summary || a.label || a.kind || "an action";
}

/** The text of the message for the state it is in. */
export function approvalText(a: ChatApproval): string {
  // the summary often ends with its own full stop; the lines below add one, so drop it here ("Stop any time.." seen on effibit01)
  const what = words(a).replace(/\s*\.+\s*$/, "");
  if (a.kind === "plan") {
    // R170: the card may start with "Changed as you asked: ..."; the title is still the plan's own head line
    const lines = what.split("\n");
    const title = lines.find((l) => l.startsWith("Plan for ")) || lines[0] || what;
    switch (a.state) {
      case "pending":
        return `${what}\n\nApprove to run, Change to revise, or Cancel to stop.`;
      case "approved": {
        // R148(b) (Cheng: "the plan when approved should remain the chat and not disappear"): the approved plan keeps every step
        const at = clockWords(a.decided_at);
        return `Approved${at ? ` at ${at}` : ""}. Running now.\n\n${what}`;
      }
      case "changed":
        return `Change requested: ${title} Re-planning.`;
      case "cancelled":
      case "denied":
        return a.stopped ? `Stopped: ${title} Not started.` : `Cancelled: ${title} Mission ended.`;
      case "expired":
      case "timeout":
        return `Ran out of time: ${title} Nobody answered, so I did not start it. Ask me to plan it again.`;
      default:
        return what;
    }
  }
  const stepAsk = a.choices?.includes("change") === true;
  switch (a.state) {
    case "pending":
      if (stepAsk) return `I need your approval before this step: ${what}. Approve, Change, Skip or Stop. You have 15 minutes to answer.`;
      if (a.late) return `I still need your approval to do this: ${what}. I stopped waiting, so nothing has run. This stays open until you answer or the run is stopped.`;
      return `I need your approval to do this: ${what}. ${a.wait_s > 0 ? `I will wait ${waitWords(a.wait_s)}` : "You have 15 minutes to answer"}.`;
    case "approved":
      return a.late ? `Approved: ${what}. I had stopped waiting, so it has not run yet. Ask me to try again.` : `Approved: ${what}.`;
    case "denied":
      return stepAsk ? `Stopped before this step: ${what}. The run ends here.` : `Denied: ${what}. I did not run it.`;
    case "changed":
      return a.edited_text ? `Changed by you: ${a.edited_text}. Running it instead of: ${what}.` : `Change requested: ${what}.`;
    case "skipped":
      return `Skipped: ${what}. Going on to the next step.`;
    case "cancelled":
      // Stop (stopped: true) and an owner Cancel read the same; agent_control.test.ts pins "Cancelled". The panels' note line says "Stopped."
      return `Cancelled: the run was stopped, so I did not run: ${what}.`;
    // R113k: every approval ends here when nobody answered in time; the action was refused, never done
    case "timeout":
    case "expired":
      return `Ran out of time: ${what}. Nobody answered, so I did not do it.`;
  }
}

/** "15 minutes", "2 minutes", "45 s": the wait in plain words. */
export function waitWords(sec: number): string {
  if (sec >= 60 && sec % 60 === 0) return `${sec / 60} minute${sec === 60 ? "" : "s"}`;
  return `${sec} s`;
}

/** run (an Apprentice task) or learn_api (Learn API / Watch me): told apart by the task id the request was made for. */
export function runApprovalKind(taskId: string): "run" | "learn_api" {
  return /^learn-(api|rec):/.test(taskId) ? "learn_api" : "run";
}

/** R113k: run / Learn rows that ran out of time or were closed by Stop (the row itself says only "cancelled"; keyed by the row, so ids that restart never mix). */
const ranOutRows = new WeakSet<RunApproval>();
const stoppedRows = new WeakSet<RunApproval>();

/** R113k: true when this run / Learn approval ended because nobody answered in 15 minutes. The waiting task got "deny"; say "ran out of time" to the agent. */
export function runApprovalRanOut(r: RunApproval | undefined): boolean {
  return !!r && ranOutRows.has(r);
}

/** One run approval of this node as a chat message (the same shape a pane approval has). */
export function runApprovalMessage(r: RunApproval, limitMs: number = APPROVAL_LIMIT_MS): ChatApprovalMessage {
  const at = Date.parse(r.requested_at);
  const deadline = Number.isFinite(at) ? at + limitMs : 0;
  const state: ChatApprovalState = r.state === "cancelled" && ranOutRows.has(r) ? "expired" : r.state;
  const a: ChatApproval = {
    request_id: r.id,
    state,
    label: "",
    summary: r.what,
    kind: runApprovalKind(r.task_id),
    wait_s: Math.round(limitMs / 1000),
    deadline,
    ...(deadline ? { expires_at: new Date(deadline).toISOString() } : {}),
    ...(state === "cancelled" && stoppedRows.has(r) ? { stopped: true } : {}),
    ...(r.decided_by ? { decided_by: r.decided_by } : {}),
    ...(r.decided_at ? { decided_at: r.decided_at } : {}),
    ...(r.kind === "step" ? { choices: r.choices.map((c) => (c === "edit" ? "change" : c)) } : {}),
    ...(r.step !== undefined ? { step: r.step } : {}),
    ...(r.edited_text ? { edited_text: r.edited_text } : {}),
  };
  return { msg_id: `ap-${r.id}`, role: "agent", text: approvalText(a), at: r.requested_at, approval: a };
}

const realTimer = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, Math.min(Math.max(0, ms), 2_000_000_000));
  t.unref?.();
  return () => clearTimeout(t);
};

const limitedRuns = new WeakMap<RunApprovals, () => void>();

/**
 * R113k: gives every run / explore / Watch / Learn approval of `runs` the one limit. When it is reached the row is closed (its waiting
 * task hears "deny" at once) and runApprovalRanOut(row) is true, so the card says "ran out of time". Armed once per RunApprovals.
 * Answers a sweep that closes the rows already past the limit (the chat calls it on every read, so a stopped timer never leaves one open).
 */
export function limitRunApprovals(runs: RunApprovals, o: { now?: () => Date; limitMs?: number; timer?: (fn: () => void, ms: number) => () => void } = {}): () => void {
  const armed = limitedRuns.get(runs);
  if (armed) {
    armed();
    return armed;
  }
  const now = o.now ?? (() => new Date());
  const limit = o.limitMs ?? APPROVAL_LIMIT_MS;
  const timer = o.timer ?? realTimer;
  const live = new Map<RunApproval, () => void>();
  const expire = (r: RunApproval): void => {
    live.get(r)?.();
    live.delete(r);
    if (r.state !== "pending") return;
    ranOutRows.add(r);
    runs.cancelTask(r.task_id);
  };
  const sweep = (): void => {
    for (const [r, stop] of [...live]) {
      if (r.state !== "pending") {
        stop();
        live.delete(r);
      }
    }
    for (const r of runs.pending()) {
      const at = Date.parse(r.requested_at);
      const left = (Number.isFinite(at) ? at : now().getTime()) + limit - now().getTime();
      if (left <= 0) expire(r);
      else if (!live.has(r)) live.set(r, timer(() => expire(r), left));
    }
  };
  limitedRuns.set(runs, sweep);
  runs.onChange(sweep);
  sweep();
  return sweep;
}

export function createChatApprovals(deps: ChatApprovalsDeps): ChatApprovals {
  const runs = deps.runApprovals === null ? undefined : (deps.runApprovals ?? nodeRunApprovals);
  const now = deps.now ?? (() => new Date());
  const max = deps.max ?? 50;
  const limit = deps.limitMs ?? APPROVAL_LIMIT_MS;
  const items = new Map<string, { at: string; a: ChatApproval; pane_id?: string }>();
  // R113k: the run / Learn rows get the one limit too (closed by a timer, and again by every read below)
  const sweepRuns = runs ? limitRunApprovals(runs, { now, limitMs: limit, ...(deps.timer ? { timer: deps.timer } : {}) }) : () => {};
  // R113k: a pane / terminal / plan request still pending after the limit is closed here, so a lost controller never leaves it open
  const sweep = (): void => {
    sweepRuns();
    const t = now().getTime();
    for (const e of items.values()) {
      if (e.a.state !== "pending") continue;
      const at = Date.parse(e.at);
      if (Number.isFinite(at) && t - at >= limit) e.a = { ...e.a, state: "expired" };
    }
  };
  // R148(b): past the limit the oldest message goes, but a plan (the owner's record of what was approved) only when nothing else is left.
  // v1.0.12 review F2: a PENDING approval never goes (the owner must still see its Approve / Deny card; it closes by itself at the time
  // limit and can go then): the oldest closed run / learn / pane card first, then the oldest closed plan. When every card is still
  // pending the list may stay over the limit until they close. (Same idea as Hermes tools/approval.py _denial_tally: idle entries go
  // first, the live ones stay.)
  const trim = (): void => {
    while (items.size > max) {
      const closed = [...items].filter(([, e]) => e.a.state !== "pending");
      const victim = (closed.find(([, e]) => e.a.kind !== "plan") ?? closed[0])?.[0];
      if (victim === undefined) return;
      items.delete(victim);
    }
  };
  const subs = new Set<(n: ApprovalNoticeIn) => void>();
  let planHandler: PlanDecisionHandler | undefined = deps.onPlanDecision;

  const message = (id: string, e: { at: string; a: ChatApproval }): ChatApprovalMessage => ({ msg_id: `ap-${id}`, role: "agent", text: approvalText(e.a), at: e.at, approval: { ...e.a } });
  const decidedNow = (by?: string): { decided_at: string; decided_by?: string } => ({ decided_at: now().toISOString(), ...(by ? { decided_by: by } : {}) });

  return {
    ...(deps.watch ? { watch: deps.watch } : {}),
    notice(n) {
      if (!n || typeof n.request_id !== "string" || !n.request_id) return;
      const cur = items.get(n.request_id);
      // The agent gave up waiting (timeout, expired): the request stays open for the owner. A decision already given stays.
      const gaveUp = n.state === "timeout" || n.state === "expired";
      const closed = cur && cur.a.state !== "pending";
      // R113k: the wait ran out: the card ends as "expired" (ran out of time) and stays ended; nothing reopens it
      if (cur && cur.a.state === "expired") return;
      const a: ChatApproval = {
        request_id: n.request_id,
        state: gaveUp ? (closed ? cur!.a.state : "expired") : n.state,
        ...(cur?.a.stopped ? { stopped: true } : {}),
        label: n.label ?? "",
        summary: n.summary ?? "",
        kind: n.kind ?? "",
        wait_s: Math.max(1, Math.round((n.wait_ms || 0) / 1000)),
        deadline: n.deadline,
        ...(Number.isFinite(n.deadline) && n.deadline > 0 ? { expires_at: new Date(n.deadline).toISOString() } : {}),
        ...(typeof n.node === "string" && n.node ? { node: n.node } : {}),
        ...(cur?.a.decided_at ? { decided_at: cur.a.decided_at } : {}),
        ...(cur?.a.decided_by ? { decided_by: cur.a.decided_by } : {}),
      };
      // A decision the owner already gave in the chat stays (the notice that follows says the same).
      if (cur && cur.a.state === "cancelled") return; // the run was stopped: a notice that follows does not reopen it
      items.set(n.request_id, { at: cur?.at ?? now().toISOString(), a, ...(n.pane_id || cur?.pane_id ? { pane_id: n.pane_id || cur?.pane_id } : {}) });
      trim();
      for (const fn of [...subs]) {
        try {
          fn(n);
        } catch {
          // a listener never breaks the chat
        }
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    messages() {
      sweep();
      const own = [...items].map(([id, e]) => message(id, e));
      if (!runs) return own;
      const rows = runs.list().filter((r) => !items.has(r.id));
      return rows.length === 0 ? own : [...own, ...rows.map((r) => runApprovalMessage(r, limit))].sort((x, y) => x.at.localeCompare(y.at));
    },
    open() {
      sweep();
      const own = [...items].filter(([, e]) => e.a.state === "pending").map(([request_id, e]) => ({ request_id, ...(e.pane_id ? { pane_id: e.pane_id } : {}), ...(e.a.node ? { node: e.a.node } : {}) }));
      const runRows = (runs?.pending() ?? []).filter((r) => !items.has(r.id)).map((r) => ({ request_id: r.id, mission_id: r.mission_id }));
      return [...own, ...runRows];
    },
    cancel(requestId) {
      const e = items.get(requestId);
      if (!e && runs) {
        const row = runs.get(requestId);
        if (row?.state !== "pending") return false;
        stoppedRows.add(row);
        runs.cancelTask(row.task_id);
        return true;
      }
      if (!e || e.a.state !== "pending") return false;
      e.a = { ...e.a, state: "cancelled", stopped: true };
      return true;
    },
    cancelAll() {
      sweep();
      let n = 0;
      for (const e of items.values()) {
        if (e.a.state !== "pending") continue;
        e.a = { ...e.a, state: "cancelled", stopped: true };
        n++;
      }
      // R113k: Stop closes the run, explore and Watch / Learn approvals of the chat too (their tasks hear "no")
      for (const r of runs?.pending() ?? []) {
        if (items.has(r.id)) continue;
        stoppedRows.add(r);
        runs!.cancelTask(r.task_id);
        n++;
      }
      return n;
    },
    setPlanHandler(fn) {
      planHandler = fn;
    },
    postPlan(p) {
      const request_id = `plan:${p.mission_id}:r${p.revision}`;
      for (const [, entry] of items) {
        if (entry.a.kind === "plan" && entry.a.mission_id === p.mission_id && entry.a.state === "pending") {
          entry.a = { ...entry.a, state: "cancelled" };
        }
      }
      const a: ChatApproval = {
        request_id,
        state: "pending",
        label: "",
        summary: formatPlanSummary(p),
        kind: "plan",
        wait_s: Math.round(limit / 1000),
        deadline: now().getTime() + limit,
        expires_at: new Date(now().getTime() + limit).toISOString(),
        mission_id: p.mission_id,
        revision: p.revision,
      };
      const entry = { at: now().toISOString(), a };
      items.set(request_id, entry);
      trim();
      return message(request_id, entry);
    },
    async decide(requestId, decision, by, note) {
      if (decision !== "approve" && decision !== "deny" && decision !== "change" && decision !== "skip" && decision !== "cancel") {
        throw new ChatApprovalError("E_BAD_REQUEST", "decision must be approve, deny, change, skip or cancel");
      }
      sweep();
      const e = items.get(requestId);
      const run = !e && runs ? runs.get(requestId) : undefined;
      if (run && runs) {
        // R197: an Apprentice step ask also takes Change (the note is the new step text) and Skip; any other ask Approve / Deny
        const stepAsk = run.kind === "step";
        if (!stepAsk && decision !== "approve" && decision !== "deny") throw new ChatApprovalError("E_BAD_REQUEST", "decision must be approve or deny");
        if (stepAsk && decision === "cancel") throw new ChatApprovalError("E_BAD_REQUEST", "decision must be approve, change, skip or deny");
        const text = typeof note === "string" ? note.trim() : "";
        if (decision === "change" && !text) throw new ChatApprovalError("E_BAD_REQUEST", "Please say what the step should be instead");
        // a run / Learn API approval of this node: deciding releases the task that waits on it
        if (run.state !== "pending") throw new ChatApprovalError("E_CONFLICT", closedWords(runApprovalMessage(run, limit).approval.state));
        const rd = decision === "change" ? "edit" : (decision as "approve" | "deny" | "skip");
        if (!runs.decide(requestId, rd, by, text || undefined)) throw new ChatApprovalError("E_CONFLICT", "this approval is not waiting any more");
        return { request_id: requestId, state: runs.get(requestId)!.state };
      }
      if (!e) throw new ChatApprovalError("E_NOT_FOUND", "no such approval in this chat");
      if (e.a.state !== "pending") throw new ChatApprovalError("E_CONFLICT", closedWords(e.a.state));
      if (e.a.kind === "plan") {
        if (decision === "skip") throw new ChatApprovalError("E_BAD_REQUEST", "decision must be approve, change or cancel");
        const planDecision = decision === "deny" ? "cancel" : decision;
        const trimmed = typeof note === "string" ? note.trim() : "";
        if (planDecision === "change" && !trimmed) {
          throw new ChatApprovalError("E_BAD_REQUEST", "Please say what should change");
        }
        if (planHandler && e.a.mission_id !== undefined && e.a.revision !== undefined) {
          await planHandler({
            mission_id: e.a.mission_id,
            revision: e.a.revision,
            decision: planDecision,
            ...(by ? { by } : {}),
            ...(trimmed ? { note: trimmed } : {}),
          });
        }
        const state: ChatApprovalState = planDecision === "approve" ? "approved" : planDecision === "change" ? "changed" : "cancelled";
        const stamps = decidedNow(by);
        e.a = { ...e.a, state, ...stamps };
        return { request_id: requestId, state, ...stamps };
      }
      if (decision !== "approve" && decision !== "deny") {
        throw new ChatApprovalError("E_BAD_REQUEST", "decision must be approve or deny");
      }
      await deps.decide(requestId, decision);
      // The agent's own notice follows; show the decision now so the buttons go away.
      const cur = items.get(requestId);
      if (cur && cur.a.state === "pending") cur.a = { ...cur.a, state: decision === "approve" ? "approved" : "denied", ...decidedNow(by) };
      return { request_id: requestId, state: items.get(requestId)!.a.state };
    },
  };
}

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_NOT_FOUND: 404, E_CONFLICT: 409 };

/**
 * POST /mission/api/assist/approval {request_id, decision: "approve"|"deny"}. False when the request is not this route.
 * {decision: "cancel", request_id} or {decision: "cancel", all: true} closes open requests because the run was stopped.
 */
export async function handleChatApprovalHttp(approvals: ChatApprovals, req: http.IncomingMessage, res: http.ServerResponse, by?: () => string | undefined): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  if (url.pathname !== "/mission/api/assist/approval" || req.method !== "POST") return false;
  const send = (status: number, body: unknown): void => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    let body: Record<string, unknown> = {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (v && typeof v === "object" && !Array.isArray(v)) body = v as Record<string, unknown>;
    } catch {
      throw new ChatApprovalError("E_BAD_REQUEST", "JSON body must be an object");
    }
    if (body.decision === "cancel" && !(typeof body.request_id === "string" && body.request_id.startsWith("plan:"))) {
      if (body.all === true) return send(200, { cancelled: approvals.cancelAll() }), true;
      if (typeof body.request_id !== "string" || !body.request_id) throw new ChatApprovalError("E_BAD_REQUEST", "request_id is required");
      return send(200, { cancelled: approvals.cancel(body.request_id) ? 1 : 0 }), true;
    }
    if (typeof body.request_id !== "string" || !body.request_id) throw new ChatApprovalError("E_BAD_REQUEST", "request_id is required");
    const note = typeof body.note === "string" ? body.note : undefined;
    send(200, await approvals.decide(body.request_id, body.decision as ChatApprovalDecision, by?.(), note));
  } catch (e) {
    const code = (e as { code?: string }).code ?? "E_INTERNAL";
    send(STATUS[code] ?? 502, { error: { code, message: (e as Error).message } });
  }
  return true;
}
