// R124 (Kheira v1.0.7): Agent Chat shows what the agent is doing, step by step ("verbose").
//
// The agent runtime already streams each turn's tool events (tool_execution_start / tool_execution_end) to whoever runs the turn
// (aux-node wire_turns.ts onEvent). This file turns them into short plain lines, keeps them per chat while the turn runs, and
// hands them out on the chat's existing GET /mission/api/assist poll (no new route, no new polling). When the turn ends the
// lines are kept with the agent's reply (`steps` on the message), so the page folds them into one "N steps" line.
//
// Never shown: typed text (it may be a password), secret-looking argument values, long arguments (cut to one line).
import type { ApprovalNoticeIn } from "./approvals.ts";

export type ChatStepKind = "skill" | "action" | "result" | "approval" | "steer";

/** One line of the live feed. */
export interface ChatStep {
  /** ISO time. */
  at: string;
  kind: ChatStepKind;
  /** One plain line, at most STEP_CHARS long. */
  text: string;
  /** A result line: did the action work. */
  ok?: boolean;
}

/** The longest a step line gets; the rest is cut with "…". */
export const STEP_CHARS = 90;
/** The most lines kept for one turn (the oldest drop first). */
export const STEPS_PER_TURN = 80;
/** How many finished turns a chat keeps for folding. */
const FINISHED_TURNS = 30;

/** One streamed agent event (wire_turns.ts TurnEvent, structurally). */
export interface StepEvent {
  type?: string;
  data?: Record<string, unknown>;
}

const SECRET_KEY = /pass(word|wd|phrase)?|secret|token|api[_-]?key|authorization|auth|cookie|credential|private|otp|pin\b|cvv|ssn/i;
// long opaque strings that look like a key or token (sk-..., ghp_..., eyJ... JWT, hex or base64 blobs), and "Bearer x"
const SECRET_VALUE = /\b(?:sk|pk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{12,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|\bBearer\s+\S{8,}|\b[A-Fa-f0-9]{32,}\b|\b[A-Za-z0-9+/_-]{40,}={0,2}/;

/** One line, whitespace folded, secret-looking pieces hidden, cut at `max` characters. */
export function oneLine(text: unknown, max: number = STEP_CHARS): string {
  let s = typeof text === "string" ? text : text === undefined || text === null ? "" : String(text);
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(new RegExp(SECRET_VALUE.source, "g"), "••••");
  // "password: hunter2", "token=abc", "api_key is xyz": the word after a secret-looking name is hidden too
  s = s.replace(/\b(pass(?:word|wd|phrase)?|secret|token|api[_-]?key|authorization|cookie|otp|cvv)\b(\s*[:=]\s*|\s+is\s+)(\S+)/gi, "$1$2••••");
  return s.length > max ? `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…` : s;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** "https://www.example.com/a/b?x=1" -> "example.com/a/b" (no query, no fragment: they can carry keys). */
function where(url: string): string {
  const u = url.trim();
  if (!u) return "";
  try {
    const p = new URL(/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : `https://${u}`);
    const path = p.pathname === "/" ? "" : p.pathname;
    return oneLine(`${p.host.replace(/^www\./, "")}${path}`, 60);
  } catch {
    return oneLine(u.split(/[?#]/)[0], 60);
  }
}

/** What the target of a pane action is called: its visible text, else the element ref. */
function targetOf(a: Record<string, unknown>, textIsTarget = true): string {
  const text = textIsTarget ? str(a.text) : "";
  if (text) return oneLine(text, 50);
  const ref = str(a.ref);
  if (ref) return `item ${oneLine(ref, 20)}`;
  return "";
}

function paneAction(a: Record<string, unknown>): string {
  const kind = str(a.kind);
  // for "type" the text is what is typed (maybe a password): it is never the target and never shown
  const t = targetOf(a, kind !== "type");
  switch (kind) {
    case "click":
      return `clicked ${t || "an item"}`;
    case "type":
      // the typed text is never shown: it may be a password
      return `typed into ${t || "a field"}`;
    case "key":
      return `pressed ${oneLine(str(a.key) || "a key", 20)}`;
    case "scroll":
      return "scrolled the page";
    case "navigate":
      return `opened ${where(str(a.url)) || "a page"}`;
    case "select":
      return `chose an option${t ? ` in ${t}` : ""}`;
    case "wait":
      return "waited for the page";
    case "screenshot":
      return "took a screenshot";
    case "read":
      return `read ${oneLine(str(a.text) || str(a.op) || "the page", 50)}`;
    case "batch":
      return `did ${Array.isArray(a.actions) ? a.actions.length : "several"} actions in a row`;
    default:
      return oneLine(str(a.intent) || "did a page action", 60);
  }
}

/** The plain line for a tool the agent is starting; kind "skill" for a skill it opens or runs. */
export function describeToolStart(tool: string, args: unknown): { kind: ChatStepKind; text: string } {
  const a = (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
  switch (tool) {
    case "skill_view":
      return { kind: "skill", text: `opened skill: ${oneLine(str(a.name) || "a skill", 60)}` };
    case "skills_list":
      return { kind: "action", text: "looked through its skills" };
    case "run_skill":
      return { kind: "skill", text: `ran skill: ${oneLine(str(a.name) || "a skill", 60)}` };
    case "pane_open":
      return { kind: "action", text: `opened ${where(str(a.url)) || "a page"}` };
    case "pane_snapshot":
      return { kind: "action", text: "read the page" };
    case "pane_list":
      return { kind: "action", text: "looked at the open apps" };
    case "pane_act":
      return { kind: "action", text: paneAction(a) };
    case "app_op": {
      const op = str(a.op);
      return { kind: "action", text: op ? `read ${oneLine(op, 40)} from ${oneLine(str(a.app) || "an app", 40)}` : `looked up what ${oneLine(str(a.app) || "an app", 40)} can read` };
    }
    default: {
      const name = oneLine(tool.replace(/_/g, " ") || "a tool", 40);
      return { kind: "action", text: `used ${name}` };
    }
  }
}

/** "done", or "failed: <why>" (the reason cut to one line, secrets hidden). */
export function describeToolEnd(ok: boolean, summary: unknown): { ok: boolean; text: string } {
  if (ok) return { ok: true, text: "done" };
  const why = oneLine(typeof summary === "string" ? summary.replace(/^E_[A-Z_]+:?\s*/, "") : "", 70);
  return { ok: false, text: `failed: ${why || "it did not work"}` };
}

/** "sid~r2" (a rolled runtime session of the chat) and "sid" are the same chat. */
export function chatKey(sessionId: string): string {
  return sessionId.replace(/~r\d+$/, "");
}

interface Turn {
  start: string;
  depth: number;
  steps: ChatStep[];
  names: Map<string, string>;
  seenApproval: Map<string, string>;
}

interface Done {
  start: string;
  steps: ChatStep[];
}

export interface StepFeed {
  /** A turn of chat `key` starts (several can overlap: the steps of all of them are one list until the last ends). */
  begin(key: string): void;
  /** The turn ends; its steps are kept for folding with the reply. Answers the steps. */
  end(key: string): ChatStep[];
  /** The event handler to give the turn (wire_turns.ts onEvent). */
  observer(key: string): (ev: StepEvent) => void;
  /** An approval notice from this node's pane controller: it reaches every chat that has a turn running. */
  notice(n: ApprovalNoticeIn): void;
  /** The owner steered the running turn. */
  steer(key: string, text: string): void;
  /** The steps of the turn running now ([] when none). */
  live(key: string): ChatStep[];
  /** Is a turn running now. */
  running(key: string): boolean;
  /** `messages` with `steps` put on each reply that has them (finished turns, and the running one once its reply exists). The input is not changed. */
  attach<T extends { role: string; at: string; side?: boolean; approval?: unknown; steps?: ChatStep[] }>(key: string, messages: T[]): T[];
  /** Forget everything of the chat (New chat). */
  clear(key: string): void;
}

export function createStepFeed(opts: { now?: () => Date; max?: number } = {}): StepFeed {
  const now = opts.now ?? (() => new Date());
  const max = opts.max ?? STEPS_PER_TURN;
  const turns = new Map<string, Turn>();
  const done = new Map<string, Done[]>();

  const add = (t: Turn, kind: ChatStepKind, text: string, ok?: boolean): void => {
    t.steps.push({ at: now().toISOString(), kind, text: oneLine(text), ...(ok === undefined ? {} : { ok }) });
    if (t.steps.length > max) t.steps.splice(0, t.steps.length - max);
  };

  return {
    begin(key) {
      const t = turns.get(key);
      if (t) {
        t.depth += 1;
        return;
      }
      turns.set(key, { start: now().toISOString(), depth: 1, steps: [], names: new Map(), seenApproval: new Map() });
    },
    end(key) {
      const t = turns.get(key);
      if (!t) return [];
      t.depth -= 1;
      if (t.depth > 0) return t.steps.slice();
      turns.delete(key);
      if (t.steps.length > 0) {
        const list = done.get(key) ?? [];
        list.push({ start: t.start, steps: t.steps });
        if (list.length > FINISHED_TURNS) list.splice(0, list.length - FINISHED_TURNS);
        done.set(key, list);
      }
      return t.steps.slice();
    },
    observer(key) {
      return (ev) => {
        const t = turns.get(key);
        if (!t) return;
        const d = ev.data ?? {};
        const id = str(d.tool_call_id);
        if (ev.type === "tool_execution_start") {
          const tool = str(d.tool);
          if (id) t.names.set(id, tool);
          const s = describeToolStart(tool, d.args);
          add(t, s.kind, s.text);
        } else if (ev.type === "message_end" && d.progress === true) {
          // R125: the "50 steps used; still working on: ..." line of a turn that carries on past its step limit
          const said = Array.isArray(d.content) ? d.content.map((b) => str((b as { text?: unknown } | null)?.text)).join(" ") : "";
          if (said.trim()) add(t, "action", said);
        } else if (ev.type === "tool_execution_end") {
          t.names.delete(id);
          const r = describeToolEnd(d.ok !== false, d.summary);
          add(t, "result", r.text, r.ok);
        }
      };
    },
    notice(n) {
      const what = oneLine(n.label || n.summary || "an action", 60);
      const line =
        n.state === "pending" ? `waiting for your approval: ${what}`
        : n.state === "approved" ? `you approved: ${what}`
        : n.state === "denied" ? `you denied: ${what}`
        : n.state === "cancelled" ? `stopped waiting for approval: ${what}`
        : n.state === "expired" || n.state === "timeout" ? `approval ran out of time: ${what}`
        : "";
      if (!line) return;
      for (const t of turns.values()) {
        if (t.seenApproval.get(n.request_id) === n.state) continue;
        t.seenApproval.set(n.request_id, n.state);
        add(t, "approval", line);
      }
    },
    steer(key, text) {
      const t = turns.get(key);
      if (t) add(t, "steer", `got your guidance: ${oneLine(text, 60)}`);
    },
    live: (key) => turns.get(key)?.steps.slice() ?? [],
    running: (key) => turns.has(key),
    attach(key, messages) {
      const groups: Done[] = [...(done.get(key) ?? [])];
      const cur = turns.get(key);
      if (cur && cur.steps.length > 0) groups.push({ start: cur.start, steps: cur.steps.slice() });
      if (groups.length === 0) return messages;
      const out = messages.map((m) => ({ ...m }));
      // each group goes on the first reply of the agent that came after its start (and before the next group's start)
      groups.forEach((g, gi) => {
        const next = groups[gi + 1]?.start;
        const hit = out.find((m) => m.role === "agent" && !m.side && !m.approval && m.at >= g.start && (next === undefined || m.at < next) && !m.steps);
        if (hit) hit.steps = g.steps;
      });
      return out;
    },
    clear(key) {
      turns.delete(key);
      done.delete(key);
    },
  };
}
