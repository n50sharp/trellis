// T110 step 1: the mission chat as a read-side projection of ledger events (E36-S05).
// Specification references:
// - specs/009-missions/spec.md design decision 6 (one conversation per mission, a projection of existing kinds,
//   typed messages with action buttons, no separate alert or approval panel), decision 8 (alerts are notification
//   rows shown as chat messages), scenario 5
// - specs/009-missions/tasks.md O10a chat API shape: msg = {msg_id, mission_id, from, type, refs, text, actions}
// - docs/spec/05-design.md 3.2 rows steer/follow_up (E28), approval_* (E29), task_* (E31)
//
// Nothing here is stored: projectChat() rebuilds the conversation from events, oldest first, every time. The only
// outside state it reads is the context (task -> mission/minion, mission interests, alert rows), all rebuildable.

import { capDetail, stepFromSummary } from "../runner/cap_text.ts";

export const CHAT_KINDS = [
  "mission_msg",
  "steer",
  "follow_up",
  "task_assigned",
  "task_progress",
  "task_result",
  "task_blocked",
  "mission_finding",
  "approval_requested",
  "approval_decided",
  "approval_expired",
  "mission_goal_judgement",
  "change_proposed",
  "change_decided",
] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];

export function isChatKind(k: unknown): k is ChatKind {
  return typeof k === "string" && (CHAT_KINDS as readonly string[]).includes(k);
}

export type MsgType = "text" | "instruction" | "report" | "finding" | "alert" | "approval" | "judgement";
export type ChatActionName = "approve" | "deny" | "redirect" | "ask" | "dismiss";

export interface ChatAction {
  action: ChatActionName;
  label: string;
  /** Set once the action is closed: the outcome shown instead of the button. */
  done?: string;
}

export interface ChatRefs {
  task_id?: string;
  finding_id?: string;
  request_id?: string;
  /** Mission change approval (spec 011): the proposal's diff summary. */
  diff_summary?: { files: number; added: number; removed: number };
}

export interface ChatMessage {
  msg_id: string;
  mission_id: string;
  /** human:<login> | overlord | minion:<id> */
  from: string;
  to?: string;
  type: MsgType;
  refs: ChatRefs;
  text: string;
  actions: ChatAction[];
  seq: number;
  at?: string;
  /** Alert severity when type is alert. */
  severity?: AlertSeverity;
}

/** The part of a ledger event the chat reads (a LedgerEvent from @trellis/aux-sdk fits). */
export interface ChatEvent {
  seq: number;
  event_id: string;
  kind: string;
  ts?: string;
  /** Node that wrote the event (a minion's EVT stream replicated to the overlord). */
  node_id?: string;
  payload?: unknown;
}

/** What the projection knows about an E31 task. */
export interface ChatTaskInfo {
  task_id: string;
  mission_id: string | null;
  /** minion:<id> or capability:<c>. */
  assignee: string;
  /** minion:<id> that claimed it, when known. */
  minion?: string;
  state?: string;
  instruction?: string;
  // R86: the per-machine picture the overlord's Chat agent answers from. Filled from the task record and the task events (machineStates).
  /** The task title ("effibit01: <what>"). */
  title?: string;
  /** The owner's steps for the machine, in order. */
  steps?: string[];
  /** How many steps the task has, when known (the owner's step list, else the count a block carried). */
  step_count?: number;
  /** The step it has reached (1-based): from the block's step number, else the newest "Step N:" progress note. */
  step?: number;
  /** Why it stopped (wall_cap, turn_cap, ..., or a capability gap's reason). */
  block_reason?: string;
  /** R87's plain line for a cap or an error ("Ran out of time on step 2 of 5 (...) after 50 minutes"). */
  block_detail?: string;
  /** The newest progress note (or the answer, once done). */
  last_note?: string;
  /** When the newest event of the task happened. */
  updated_at?: string;
}

export type AlertSeverity = "info" | "warn" | "high";

/** A raised alert (alerts.ts decides). */
export interface AlertHit {
  key: string;
  severity: AlertSeverity;
  reason: string;
}

/** The alert's notification row state: open, or how it was closed. */
export interface AlertStateView {
  state: string;
  by?: string;
}

export interface ChatContext {
  task(task_id: string): ChatTaskInfo | null;
  /** Mission interests for the alert text match. */
  interests?(mission_id: string): string[];
  /** Is this message an alert? (alerts.ts alertFor). Absent: nothing is an alert. */
  alertFor?(ev: ChatEvent, mission_id: string): AlertHit | null;
  /** The alert row for a dedupe key, when one exists. */
  alertState?(key: string): AlertStateView | null;
  /** Mission muted: no alerts raised. */
  muted?(mission_id: string): boolean;
}

export interface ProjectOptions {
  mission_id: string;
  /** Only messages from, to, or about tasks of this minion (bare id or minion:<id>). */
  minion?: string;
  /** Only messages after this msg_id. */
  after?: string;
}

type P = Record<string, unknown>;

function s(p: P, k: string): string | undefined {
  const v = p[k];
  return typeof v === "string" && v !== "" ? v : undefined;
}

function first(p: P, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = s(p, k);
    if (v) return v;
  }
  return undefined;
}

/** The stable msg_id of a projected event: mission_msg keeps its own, others are ev:<event_id>. */
export function msgIdOf(ev: ChatEvent): string {
  const p = (ev.payload ?? {}) as P;
  if (ev.kind === "mission_msg" && s(p, "msg_id")) return s(p, "msg_id")!;
  return `ev:${ev.event_id}`;
}

function minionOf(ev: ChatEvent, p: P, t: ChatTaskInfo | null): string {
  const by = s(p, "by");
  if (by && /^(minion|human):/.test(by)) return by;
  if (t?.minion) return t.minion;
  if (t?.assignee.startsWith("minion:")) return t.assignee;
  if (ev.node_id) return `minion:${ev.node_id}`;
  return "overlord";
}

/** Which mission an event belongs to: its own mission_id, else its task's. */
function missionOf(p: P, t: ChatTaskInfo | null): string | undefined {
  return s(p, "mission_id") ?? t?.mission_id ?? undefined;
}

const ALERT_ACTIONS: ChatAction[] = [
  { action: "redirect", label: "Redirect" },
  { action: "ask", label: "Ask for detail" },
  { action: "dismiss", label: "Dismiss" },
];

const APPROVAL_ACTIONS: ChatAction[] = [
  { action: "approve", label: "Approve" },
  { action: "deny", label: "Deny" },
];

const CLOSED_LABEL: Record<string, string> = {
  dismissed: "Dismissed",
  redirected: "Redirected",
  asked: "Asked for detail",
  approved: "Approved",
  approve: "Approved",
  denied: "Denied",
  deny: "Denied",
  expired: "Expired",
};

function closed(actions: ChatAction[], state: string, by?: string): ChatAction[] {
  const label = (CLOSED_LABEL[state] ?? state) + (by ? ` by ${by}` : "");
  return actions.map((a) => ({ ...a, done: label }));
}

const REQUEST_MAX = 140;
const FENCE = /```[\s\S]*?(```|$)/g;

/**
 * A runner step trace ("step 2: ... (pane_act)"), pane-fenced text, or the kept-note line: not for Agent Chat. R148: the readable
 * action lines of a step ("Step 3 of 7 · clicked \"Live Flights\" -> ok: ...", "Action 4 · ...") and its result line are not traces:
 * they ARE the step's verbose story in the chat.
 */
function isTraceLine(text: string): boolean {
  const t = text.trim();
  return /^step \d+:/i.test(t) || t.includes("```") || t === "not running, note kept";
}

/** R148: the longest progress line the chat shows; a pane's untrusted wrapper never shows. */
const PROGRESS_LINE_MAX = 600;
function readableLine(text: string): string {
  const t = text.replace(/<\/?untrusted[^>]*>/gi, " ").replace(/[ \t]+/g, " ").trim();
  return t.length <= PROGRESS_LINE_MAX ? t : t.slice(0, PROGRESS_LINE_MAX - 1).trimEnd() + "…";
}

/** The plain answer: a stored summary JSON gives its summary; fenced pane text and step lines are cut out. */
function plainAnswer(raw: string | undefined): string {
  if (!raw) return "";
  let t = raw.trim();
  try {
    const j = JSON.parse(t) as { summary?: unknown } | null;
    if (j && typeof j === "object" && typeof j.summary === "string") t = j.summary.trim();
  } catch { /* plain text */ }
  return t
    .replace(FENCE, "")
    .split("\n")
    .filter((l) => !/^step \d+:/i.test(l.trim()))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** The machine a task is for: the name before ": " in the task title (a machine name has no spaces), else its minion id. */
function machineName(p: P, t: ChatTaskInfo | null): string {
  const m = /^([\w.-]+): /.exec(s(p, "title") ?? "");
  if (m) return m[1]!;
  const id = t?.minion ?? t?.assignee ?? s(p, "assignee") ?? "";
  return id.replace(/^(minion|capability):/, "") || "the machine";
}

/** "Asked <machine>: <the owner's step words>", short. Steps joined; else the instruction. */
function requestLine(p: P, t: ChatTaskInfo | null, task_id: string | undefined): string {
  let steps: string[] = [];
  let instruction = first(p, "instruction", "text");
  const body = p["body"];
  let b: unknown = body;
  if (typeof body === "string") {
    try { b = JSON.parse(body); } catch { b = undefined; }
  }
  if (b && typeof b === "object") {
    const o = b as P;
    if (Array.isArray(o["steps"])) steps = (o["steps"] as unknown[]).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
    instruction = instruction ?? first(o, "instruction", "text");
  }
  const title = s(p, "title");
  const words = (steps.length > 0 ? steps.join("; ") : (instruction ?? t?.instruction ?? title?.replace(/^[\w.-]+: /, ""))) ?? "";
  const line = `Asked ${machineName(p, t)}: ${words.replace(/\s+/g, " ").trim() || `task ${task_id ?? ""}`}`;
  return line.length <= REQUEST_MAX ? line : line.slice(0, REQUEST_MAX - 1).trimEnd() + "…";
}

/** One message for one event, or null when the event is not part of this mission's chat. */
function toMessage(ev: ChatEvent, ctx: ChatContext): ChatMessage | null {
  if (!isChatKind(ev.kind)) return null;
  const p = (ev.payload ?? {}) as P;
  const task_id = s(p, "task_id");
  const t = task_id ? ctx.task(task_id) : null;
  const mission_id = missionOf(p, t);
  if (!mission_id) return null;
  const base = { msg_id: msgIdOf(ev), mission_id, seq: ev.seq, at: s(p, "at") ?? ev.ts, actions: [] as ChatAction[] };
  const refs: ChatRefs = task_id ? { task_id } : {};
  switch (ev.kind) {
    case "mission_msg": {
      const to = s(p, "to");
      return { ...base, from: s(p, "from") ?? "overlord", ...(to ? { to } : {}), type: "text", refs, text: s(p, "text") ?? "" };
    }
    case "steer":
    case "follow_up": {
      const to = t?.minion ?? (t?.assignee.startsWith("minion:") ? t.assignee : undefined);
      return { ...base, from: s(p, "by") ?? "overlord", ...(to ? { to } : {}), type: "instruction", refs, text: s(p, "text") ?? "" };
    }
    case "task_assigned": {
      // R78/D45/D48: one short request line, not the whole instruction text.
      const to = t?.assignee;
      const text = requestLine(p, t, task_id);
      return { ...base, from: "overlord", ...(to ? { to } : {}), type: "instruction", refs, text };
    }
    case "task_progress": {
      // Step traces ("step 3: ... (pane_act)", pane-fenced text, kept-note lines) stay in Terminal / Steps.
      const line = first(p, "text", "step", "summary", "progress");
      if (!line || isTraceLine(line)) return null;
      return { ...base, from: minionOf(ev, p, t), type: "report", refs, text: readableLine(line) };
    }
    case "task_result": {
      const answer = plainAnswer(first(p, "text", "summary", "result"));
      return { ...base, from: minionOf(ev, p, t), type: "report", refs, text: answer || `${machineName(p, t)} finished` };
    }
    case "task_blocked": {
      const reason = s(p, "block_reason") ?? "blocked";
      const plain = capDetail(p["block_reason"], p["detail"]); // R87: "Ran out of time on step 2 of 5 (...) after 50 minutes"
      if (plain) return { ...base, from: minionOf(ev, p, t), type: "alert", refs, text: plain };
      const need = first(p, "text", "need", "detail");
      return { ...base, from: minionOf(ev, p, t), type: "alert", refs, text: `task ${task_id} blocked: ${reason}${need ? ` (${need})` : ""}` };
    }
    case "mission_finding": {
      const finding_id = s(p, "finding_id");
      return { ...base, from: minionOf(ev, p, t), type: "finding", refs: { ...refs, ...(finding_id ? { finding_id } : {}) }, text: s(p, "text") ?? "" };
    }
    case "approval_requested":
    case "approval_decided":
    case "approval_expired": {
      const request_id = s(p, "request_id");
      const what = first(p, "reason", "digest") ?? "";
      const verb = ev.kind === "approval_requested" ? "needs approval" : ev.kind === "approval_expired" ? "expired" : `${first(p, "decision", "outcome") ?? "decided"}`;
      return {
        ...base,
        from: ev.kind === "approval_requested" ? minionOf(ev, p, t) : (s(p, "approver") ?? s(p, "by") ?? "overlord"),
        type: "approval",
        refs: { ...refs, ...(request_id ? { request_id } : {}) },
        text: `approval ${request_id ?? ""} ${verb}${what ? `: ${what}` : ""}`,
      };
    }
    case "change_proposed":
    case "change_decided": {
      const proposal_id = s(p, "proposal_id");
      if (!proposal_id) return null;
      if (ev.kind === "change_proposed" && s(p, "tier") !== "T1") return null;
      const request_id = `change:${proposal_id}`;
      if (ev.kind === "change_decided") {
        const d = first(p, "decision", "outcome") ?? "decided";
        return { ...base, from: s(p, "decided_by") ?? "overlord", type: "approval", refs: { ...refs, request_id }, text: `change ${proposal_id} ${d}` };
      }
      const g = p.gate_result ?? p.gate;
      const gate = typeof g === "string" ? g : ((g as P | undefined)?.result === "pass" ? "pass" : g ? "fail" : "pass");
      const what = first(p, "what", "summary_text", "name") ?? (typeof p.summary === "string" ? p.summary : "a change");
      const ds = p.diff_summary ?? (p.summary && typeof p.summary === "object" ? p.summary : undefined);
      return {
        ...base,
        from: minionOf(ev, p, t),
        type: "approval",
        refs: { ...refs, request_id, ...(ds ? { diff_summary: ds as ChatRefs["diff_summary"] } : {}) },
        text: `To do this I need to add ${what}; approve? tier T1, gate ${gate}`,
      };
    }
    case "mission_goal_judgement":
      return { ...base, from: s(p, "by") ?? "overlord", type: "judgement", refs, text: first(p, "text", "summary", "verdict") ?? "goal judgement" };
  }
  return null;
}

/** The steps the owner gave a task, from its task_assigned body ({steps: [...]} as JSON or an object). */
function stepsOf(p: P): string[] {
  let b: unknown = p["body"];
  if (typeof b === "string") {
    try { b = JSON.parse(b); } catch { b = undefined; }
  }
  const raw = b && typeof b === "object" ? (b as P)["steps"] : undefined;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : [];
}

function count(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : undefined;
}

/**
 * R86: one task as the overlord's agents see it: the task record plus what its events say (title and steps from
 * task_assigned, the step reached and the last note from task_progress, the plain block line from task_blocked).
 * Pure; events of other tasks are ignored. A field the record already has is kept.
 */
export function taskPicture(task: ChatTaskInfo, events: Iterable<ChatEvent>): ChatTaskInfo {
  const out: ChatTaskInfo = { ...task };
  const mine = [...events].filter((e) => ((e.payload ?? {}) as P)["task_id"] === task.task_id).sort((a, b) => a.seq - b.seq);
  let blockStep: number | undefined;
  let blockSteps: number | undefined;
  for (const ev of mine) {
    const p = (ev.payload ?? {}) as P;
    const at = s(p, "at") ?? ev.ts;
    switch (ev.kind) {
      case "task_assigned": {
        out.title = out.title ?? s(p, "title");
        const steps = stepsOf(p);
        if (steps.length > 0 && !out.steps) out.steps = steps;
        break;
      }
      case "task_progress": {
        const line = first(p, "text", "step", "summary", "progress");
        // unlike the chat, the picture keeps "Step N: ..." lines: they say which step the machine is on (pane-fenced text is still cut out)
        if (line && !line.includes("```") && line.trim() !== "not running, note kept") {
          out.last_note = line.replace(/\s+/g, " ").trim();
          const n = stepFromSummary(line);
          if (n !== undefined) out.step = n;
        }
        break;
      }
      case "task_blocked": {
        out.block_reason = s(p, "block_reason") ?? "blocked";
        const plain = capDetail(p["block_reason"], p["detail"]);
        const need = first(p, "text", "need", "detail");
        const detail = plain ?? need;
        if (detail) out.block_detail = detail; else delete out.block_detail;
        blockStep = count(p["step"]);
        blockSteps = count(p["steps"]);
        break;
      }
      case "task_result": {
        const answer = plainAnswer(first(p, "text", "summary", "result"));
        if (answer) out.last_note = answer.replace(/\s+/g, " ").trim();
        delete out.block_reason;
        delete out.block_detail;
        break;
      }
    }
    if (at) out.updated_at = at;
  }
  if (blockStep !== undefined) out.step = blockStep;
  const total = out.steps?.length || blockSteps;
  if (total) out.step_count = total;
  return out;
}

/** The machine a task runs on, in the owner's words: the name before ": " in its title, else its minion id. */
export function machineOfTask(t: ChatTaskInfo): string {
  const m = /^([\w.-]+): /.exec(t.title ?? "");
  if (m) return m[1]!;
  const id = t.minion ?? t.assignee;
  return id.replace(/^(minion|capability):/, "") || "the machine";
}

function forMinion(m: ChatMessage, minion: string, ctx: ChatContext): boolean {
  const id = minion.startsWith("minion:") ? minion : `minion:${minion}`;
  if (m.from === id || m.to === id) return true;
  if (m.refs.task_id) {
    const t = ctx.task(m.refs.task_id);
    if (t && (t.minion === id || t.assignee === id)) return true;
  }
  return false;
}

/**
 * Trust-mode hook (spec 012; T164 fills it): called with every event of the projection, before the chat-kind
 * mapping, and may push messages onto `out` or replace entries already there. Default: none.
 */
export type TrustProjector = (ev: ChatEvent, out: ChatMessage[], ctx: ChatContext, opts: ProjectOptions) => void;
let trustProjector: TrustProjector | null = null;
export function setTrustProjector(fn: TrustProjector | null): void {
  trustProjector = fn;
}

/** The mission conversation, oldest first: one message per chat-kind event of this mission. */
export function projectChat(events: Iterable<ChatEvent>, ctx: ChatContext, opts: ProjectOptions): ChatMessage[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const out: ChatMessage[] = [];
  const raised = new Set<string>();
  const approvals = new Map<string, ChatMessage>();
  const muted = ctx.muted?.(opts.mission_id) ?? false;
  // R168: while a mission step is running (a "Step n of m" line was posted and the task has not ended), a minion's suggestion card is dropped and a
  // finding is held; the held findings are posted when the task ends (result or blocked).
  const stepping = new Set<string>();
  const held: Array<{ ev: ChatEvent; m: ChatMessage }> = [];
  const emit = (ev: ChatEvent, m: ChatMessage): void => {
    if (m.type === "approval" && m.refs.request_id) {
      const p = (ev.payload ?? {}) as P;
      const open = approvals.get(m.refs.request_id);
      if (ev.kind === "approval_requested" || ev.kind === "change_proposed") {
        m.actions = APPROVAL_ACTIONS.map((a) => ({ ...a }));
        approvals.set(m.refs.request_id, m);
      } else if (open) {
        const outcome = ev.kind === "approval_expired" ? "expired" : (first(p, "decision", "outcome") ?? "decided");
        open.actions = closed(open.actions, outcome, s(p, "approver") ?? s(p, "by"));
      }
    }
    if (m.type === "finding" || ev.kind === "task_blocked") {
      const hit = muted ? null : (ctx.alertFor?.(ev, m.mission_id) ?? null);
      if (hit) {
        if (raised.has(hit.key)) return; // deduped: one alert per mission + finding (or task)
        raised.add(hit.key);
        m.type = "alert";
        m.severity = hit.severity;
        const st = ctx.alertState?.(hit.key);
        m.actions = st && st.state !== "open" ? closed(ALERT_ACTIONS, st.state, st.by) : ALERT_ACTIONS.map((a) => ({ ...a }));
      }
    }
    out.push(m);
  };
  const stepKey = (mission: string, task: string | undefined): string => `${mission}|${task ?? ""}`;
  const missionStepping = (mission: string): boolean => [...stepping].some((k) => k.startsWith(`${mission}|`));
  for (const ev of sorted) {
    const evMission = s((ev.payload ?? {}) as P, "mission_id");
    if (ev.kind === "mission_recommendation" && evMission && missionStepping(evMission)) continue; // R168: no suggestion card while a step runs
    trustProjector?.(ev, out, ctx, opts);
    const m = toMessage(ev, ctx);
    if (!m || m.mission_id !== opts.mission_id) continue;
    if (ev.kind === "task_progress" && /^Step \d+ of \d+\b/.test(m.text)) stepping.add(stepKey(m.mission_id, m.refs.task_id));
    if (ev.kind === "task_result" || ev.kind === "task_blocked") {
      stepping.delete(stepKey(m.mission_id, m.refs.task_id));
      emit(ev, m);
      if (!missionStepping(m.mission_id)) for (const h of held.splice(0)) emit(h.ev, h.m);
      continue;
    }
    if (m.type === "finding" && missionStepping(m.mission_id)) {
      held.push({ ev, m });
      continue;
    }
    emit(ev, m);
  }
  let res = opts.minion ? out.filter((m) => forMinion(m, opts.minion!, ctx)) : out;
  if (opts.after) {
    const i = res.findIndex((m) => m.msg_id === opts.after);
    if (i >= 0) res = res.slice(i + 1);
  }
  return res;
}
