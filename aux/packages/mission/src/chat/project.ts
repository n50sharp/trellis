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
      const to = t?.assignee;
      const text = first(p, "instruction", "text") ?? t?.instruction ?? `task ${task_id} assigned`;
      return { ...base, from: "overlord", ...(to ? { to } : {}), type: "instruction", refs, text };
    }
    case "task_progress":
    case "task_result":
      return {
        ...base,
        from: minionOf(ev, p, t),
        type: "report",
        refs,
        text: first(p, "text", "step", "summary", "progress", "result") ?? (ev.kind === "task_result" ? `task ${task_id} finished` : `task ${task_id} progress`),
      };
    case "task_blocked": {
      const reason = s(p, "block_reason") ?? "blocked";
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
  for (const ev of sorted) {
    trustProjector?.(ev, out, ctx, opts);
    const m = toMessage(ev, ctx);
    if (!m || m.mission_id !== opts.mission_id) continue;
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
        if (raised.has(hit.key)) continue; // deduped: one alert per mission + finding (or task)
        raised.add(hit.key);
        m.type = "alert";
        m.severity = hit.severity;
        const st = ctx.alertState?.(hit.key);
        m.actions = st && st.state !== "open" ? closed(ALERT_ACTIONS, st.state, st.by) : ALERT_ACTIONS.map((a) => ({ ...a }));
      }
    }
    out.push(m);
  }
  let res = opts.minion ? out.filter((m) => forMinion(m, opts.minion!, ctx)) : out;
  if (opts.after) {
    const i = res.findIndex((m) => m.msg_id === opts.after);
    if (i >= 0) res = res.slice(i + 1);
  }
  return res;
}
