// R86 (v0.11.2, CHANGELOG row R86, Testrun 7): an Agent Chat turn to a machine's agent used to carry ONLY the owner's message, so
// asked "why were you blocked?" the agent went browsing the canvas for its own status. Every such turn now carries a short, fresh
// note of that machine's mission work in front of the owner's words. Pure: the callers (aux-node wire_ui_minion.ts, fleet.ts,
// agent_chat_route.ts) pass in where the task records, the findings and the tool steps come from; it is built again per turn (no cache).
//
// Untrusted-content rule (unchanged): the head line is Trellis's own text; everything quoted from a task body, a progress note, a
// finding or a tool step sits inside ONE fence (agent-runtime untrusted.ts fenceUntrusted, the same wrapper tool results use), and
// secrets are removed first (terminal/toolfeed.ts redactText). No page contents, no screenshots, no evidence references.
import { fenceUntrusted } from "../../../agent-runtime/src/untrusted.ts";
import { redactText } from "../terminal/toolfeed.ts";
import { CAP_REASONS, capText, stepFromSummary } from "../runner/cap_text.ts";
import { withPlainRule } from "./plain_reply.ts";

export const TASK_CONTEXT_HEAD =
  "Your mission work on this machine (from Kheira records, newest first). Answer questions about your mission from this; do not open apps or the canvas to find your own status.";
export const TASK_CONTEXT_MAX = 1500;
/** The current task plus the last 3. */
const MAX_TASKS = 4;
/** R204: the longest step of a running task's list, which is otherwise never cut. */
const WHOLE_STEP = 400;
const FENCE_SOURCE = "mission-task-records";

export type WorkState = "queued" | "running" | "done" | "blocked";

/** One task of this machine, as the chat note needs it. Everything but task_id and state is optional. */
export interface WorkTask {
  task_id: string;
  title?: string;
  state: WorkState;
  mission_id?: string;
  /** R196: the mission's plain name (task.assign body mission_name). */
  mission_name?: string;
  /** The mission's objective in the owner's words. */
  objective?: string;
  /** The owner's steps for this machine (the clean-up step the machine does itself is not listed). */
  steps?: string[];
  /** The step the task is on or stopped on (1-based). */
  step?: number;
  /** Why it stopped: wall_cap, turn_cap, tool_cap, token_cap, agent_crash, error, capability_gap, cancelled, ... */
  block_reason?: string;
  /** The plain line the runner sent with the block (R87 capText line, or the capability gap's need). */
  block_detail?: string;
  /** How long a wall_cap task ran. */
  minutes?: number;
  /** Progress notes, oldest first. */
  notes?: string[];
  /** What the agent reported with mission_finding, oldest first. */
  findings?: string[];
  /** The task's own answer when it finished. */
  result?: string;
  assigned_at?: string;
  ended_at?: string;
}

const ms = (iso: string | undefined): number => {
  const v = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(v) ? v : 0;
};
const live = (t: WorkTask): boolean => t.state === "running" || t.state === "queued";

/** The tasks the note shows: the current one(s) first, then the most recent others, at most 4 in all. */
export function selectTasks(tasks: readonly WorkTask[]): WorkTask[] {
  const cur = tasks.filter(live).sort((a, b) => ms(b.assigned_at) - ms(a.assigned_at));
  const rest = tasks.filter((t) => !live(t)).sort((a, b) => ms(b.ended_at ?? b.assigned_at) - ms(a.ended_at ?? a.assigned_at));
  return [...cur, ...rest].slice(0, MAX_TASKS);
}

function clip(text: string, max: number): string {
  const t = redactText(String(text ?? "")).replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, Math.max(1, max - 1)) + "…";
}

function ago(from: string | undefined, now: number): string {
  const t = ms(from);
  if (!t) return "";
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}

const STATE_WORDS: Record<WorkState, string> = { queued: "waiting to start", running: "working on it now", done: "finished", blocked: "stopped" };

/** The block reason in plain words: the runner's own line when it sent one, else built from the reason. */
function blockLine(t: WorkTask, max: number): string {
  const reason = t.block_reason ?? "";
  const detail = t.block_detail?.trim() ?? "";
  if (detail && (CAP_REASONS.includes(reason) || reason === "")) return clip(detail, max);
  if (CAP_REASONS.includes(reason)) {
    const steps = Math.max(1, t.steps?.length ?? 1);
    const step = Math.min(steps, Math.max(1, t.step ?? 1));
    const stepText = t.steps?.[step - 1];
    return clip(capText({ reason, step, steps, ...(stepText ? { stepText } : {}), ...(t.minutes !== undefined ? { minutes: t.minutes } : {}) }) ?? reason, max);
  }
  if (reason === "capability_gap") return clip(`It needs something it does not have${detail ? `: ${detail}` : ""}`, max);
  if (reason === "cancelled") return "It was stopped before it finished.";
  if (!reason && !detail) return "";
  return clip(`${reason.replace(/_/g, " ")}${detail ? `: ${detail}` : ""}`, max);
}

interface Caps { title: number; obj: number; step: number; steps: number; notes: number; note: number; findings: number; finding: number; block: number; result: number }
// Detail levels: the newest task is cut last, older tasks one level tighter, and whole old tasks go first.
const LEVELS: Caps[] = [
  { title: 100, obj: 140, step: 80, steps: 8, notes: 5, note: 120, findings: 3, finding: 140, block: 200, result: 140 },
  { title: 70, obj: 90, step: 50, steps: 5, notes: 3, note: 80, findings: 2, finding: 90, block: 160, result: 80 },
  { title: 50, obj: 50, step: 36, steps: 3, notes: 2, note: 56, findings: 1, finding: 60, block: 120, result: 0 },
  { title: 40, obj: 0, step: 30, steps: 1, notes: 1, note: 44, findings: 1, finding: 44, block: 90, result: 0 },
];

function renderTask(t: WorkTask, n: number, now: number, c: Caps): string {
  const out: string[] = [`Task ${n} (${STATE_WORDS[t.state]}): ${clip(t.title || t.task_id, c.title)}`];
  if (t.objective && c.obj) out.push(`  Mission objective: ${clip(t.objective, c.obj)}`);
  const steps = t.steps ?? [];
  if (steps.length > 0) {
    const stopped = t.state === "blocked" && CAP_REASONS.includes(t.block_reason ?? ""); // a cap line without a step names step 1
    const cur = t.step !== undefined ? Math.min(steps.length, Math.max(1, t.step)) : t.state === "running" || stopped ? 1 : 0;
    // R204: a running task lists every step in full (the owner asks about a later one; a cut list made the agent ask them for it)
    const whole = t.state === "running";
    let from = 0;
    let to = steps.length;
    if (!whole && steps.length > c.steps) {
      from = Math.max(0, Math.min(steps.length - c.steps, (cur || 1) - 1 - Math.floor(c.steps / 2)));
      to = from + c.steps;
    }
    out.push("  Steps:");
    if (from > 0) out.push("    …");
    for (let i = from; i < to; i++) out.push(`    ${i + 1}. ${clip(steps[i]!, whole ? WHOLE_STEP : c.step)}${i + 1 === cur ? "  <- on this step" : ""}`);
    if (to < steps.length) out.push("    …");
  }
  if (t.state === "blocked") {
    const line = blockLine(t, c.block);
    if (line) out.push(`  Why it stopped: ${line}`);
  }
  const notes = (t.notes ?? []).slice(-c.notes);
  if (notes.length) out.push("  Recent:", ...notes.map((x) => `    - ${clip(x, c.note)}`));
  const found = (t.findings ?? []).slice(-c.findings);
  if (found.length) out.push("  It reported:", ...found.map((x) => `    - ${clip(x, c.finding)}`));
  if (t.result && c.result && t.state === "done") out.push(`  Its answer: ${clip(t.result, c.result)}`);
  if (!live(t) && t.ended_at) {
    const when = ago(t.ended_at, now);
    if (when) out.push(`  Ended ${when}.`);
  }
  return out.join("\n");
}

const wrap = (body: string): string => `${TASK_CONTEXT_HEAD}\n${fenceUntrusted(FENCE_SOURCE, body)}`;

/**
 * The note, or "" when there is no task. At most `maxChars` (default 1500) with the fence closed; oldest parts are cut first. A running
 * task's step list comes on top of that limit (R204).
 */
export function buildTaskContext(tasks: readonly WorkTask[], now: Date | number, opts: { maxChars?: number } = {}): string {
  const max = Math.max(TASK_CONTEXT_HEAD.length + 200, opts.maxChars ?? TASK_CONTEXT_MAX);
  const at = typeof now === "number" ? now : now.getTime();
  const list = selectTasks(tasks);
  if (list.length === 0) return "";
  const plans = list.filter((t) => t.state === "running").flatMap((t) => t.steps ?? []);
  const limit = plans.reduce((n, s) => n + clip(s, WHOLE_STEP).length + 30, max); // 30: the number, the indent, "<- on this step"
  for (let k = list.length; k >= 1; k--) {
    for (let lvl = 0; lvl < LEVELS.length; lvl++) {
      const body = list.slice(0, k).map((t, i) => renderTask(t, i + 1, at, LEVELS[i === 0 ? lvl : Math.min(lvl + 1, LEVELS.length - 1)]!)).join("\n");
      const text = wrap(body);
      if (text.length <= limit) return text;
    }
  }
  // one task still too long at the tightest level: cut its text, keep the fence closed
  const tight = renderTask(list[0]!, 1, at, LEVELS[LEVELS.length - 1]!);
  const room = limit - wrap("").length - 1;
  return wrap(tight.length > room ? tight.slice(0, Math.max(0, room - 1)) + "…" : tight);
}

/**
 * The prompt an Agent Chat turn sends: the note first, then (unless `plain: false`) the plain-reply rule, then the owner's words
 * unchanged at the end. No note, or a watch check (session `work:...` answers JSON), leaves the prompt as it is.
 */
export function withTaskContext(prompt: string, block: string, session_id?: string, opts: { plain?: boolean } = {}): string {
  if (!block || (session_id ?? "").startsWith("work:")) return prompt;
  return `${block}\n\n${opts.plain === false ? prompt : withPlainRule(prompt, session_id)}`;
}

// ---- where the records come from ------------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : []);

function parseBody(body: unknown): Obj {
  if (typeof body === "string") {
    try {
      return obj(JSON.parse(body)) ?? { instruction: body };
    } catch {
      return { instruction: body };
    }
  }
  return obj(body) ?? {};
}

export interface WorkRecorder {
  /** A task.assign payload this machine received. */
  assign(payload: unknown): void;
  /** A task.claim / progress / result / blocked this machine's runner sent. */
  event(kind: string, payload: unknown): void;
  /** Newest first. Never cached: a copy of what the runner has said so far. */
  tasks(): WorkTask[];
  /** R165: every progress line the runner sent, oldest first, with its time (the minion page's Agent Chat lists them). */
  lines?(): WorkLine[];
  /**
   * R196: what a mission chat on the minion page lists, oldest first: the overlord's orders (each task it sent, with its steps), the
   * runner's progress lines (the same rows as lines(), same ids) and what came of each task. lines() stays progress only.
   */
  feed?(): WorkLine[];
}

/** R165: one progress line of a task (a step start, an action and its outcome, a result). */
export interface WorkLine {
  id: string;
  task_id: string;
  at: string;
  text: string;
  /** R196: the mission of the task (from its task.assign), so each mission chat lists only its own lines. */
  mission_id?: string;
  /** R196: the mission's plain name (task.assign body mission_name). */
  mission_name?: string;
  /** R196 (feed only): "overlord" for an order the overlord sent, "machine" for what this machine did. */
  from?: "overlord" | "machine";
}

/** R196: one mission this machine got work for, from its tasks (missionsOf). */
export interface WorkMission {
  mission_id: string;
  name?: string;
  /** running > queued > blocked > done over its tasks here. */
  state: WorkState;
  tasks: number;
  /** The newest time any of its tasks was assigned or ended. */
  at: string;
}

const STATE_RANK: Record<WorkState, number> = { running: 3, queued: 2, blocked: 1, done: 0 };

/** R196: the tasks grouped by mission (a task without a mission is left out), newest activity first. */
export function missionsOf(tasks: readonly WorkTask[]): WorkMission[] {
  const by = new Map<string, WorkMission & { last: number }>();
  for (const t of selectAll(tasks)) {
    if (!t.mission_id) continue;
    const when = Math.max(ms(t.assigned_at), ms(t.ended_at));
    const m = by.get(t.mission_id);
    if (!m) {
      by.set(t.mission_id, { mission_id: t.mission_id, ...(t.mission_name ? { name: t.mission_name } : {}), state: t.state, tasks: 1, at: "", last: when });
      continue;
    }
    m.tasks += 1;
    if (!m.name && t.mission_name) m.name = t.mission_name;
    if (STATE_RANK[t.state] > STATE_RANK[m.state]) m.state = t.state;
    m.last = Math.max(m.last, when);
  }
  return [...by.values()]
    .sort((a, b) => b.last - a.last)
    .map(({ last, ...m }) => ({ ...m, at: last ? new Date(last).toISOString() : "" }));
}

/** Every task, newest first (assigned or ended), the order missionsOf takes a mission's name from. */
function selectAll(tasks: readonly WorkTask[]): WorkTask[] {
  return [...tasks].sort((a, b) => Math.max(ms(b.assigned_at), ms(b.ended_at)) - Math.max(ms(a.assigned_at), ms(a.ended_at)));
}

/** R196: the overlord's order as one chat line: what it asked and the steps, in plain words. */
function orderText(t: WorkTask): string {
  const steps = t.steps ?? [];
  const what = t.title || (steps.length ? "" : "a task");
  const list = steps.length ? `${what ? " " : ""}(${steps.length} step${steps.length === 1 ? "" : "s"}: ${steps.map((x, i) => `${i + 1}. ${x}`).join("; ")})` : "";
  return clip(`The overlord sent a task: ${what}${list}`, 600);
}

/**
 * Remembers, since this node started, what the runner did with each task (the same records the minion page's task list reads:
 * task.assign gives the title, objective and steps; task.progress, task.result and task.blocked give the rest).
 */
export function createWorkRecorder(o: { now?: () => number; max?: number } = {}): WorkRecorder {
  const now = o.now ?? Date.now;
  const max = o.max ?? 30;
  const byId = new Map<string, WorkTask>();
  const lines: WorkLine[] = [];
  const feedRows: WorkLine[] = [];
  const ordered = new Set<string>();
  let lineNo = 0;
  const missionOf = (t: WorkTask): Pick<WorkLine, "mission_id" | "mission_name"> => ({ ...(t.mission_id ? { mission_id: t.mission_id } : {}), ...(t.mission_name ? { mission_name: t.mission_name } : {}) });
  /** R196: one row of the feed (and of lines() for a progress line), capped like lines(). */
  const addFeed = (row: WorkLine): void => {
    feedRows.push(row);
    if (feedRows.length > 400) feedRows.splice(0, feedRows.length - 400);
  };
  const iso = (): string => new Date(now()).toISOString();
  const ensure = (id: string): WorkTask => {
    let t = byId.get(id);
    if (!t) {
      t = { task_id: id, state: "queued", assigned_at: iso() };
      byId.set(id, t);
      while (byId.size > max) byId.delete(byId.keys().next().value as string);
    }
    return t;
  };
  return {
    assign(payload) {
      const p = obj(payload);
      const id = str(p?.task_id);
      if (!p || !id) return;
      // R196: the same task sent again before it ended is not a second order (a re-send after it ended is)
      const order = !ordered.has(id) || byId.get(id)?.ended_at !== undefined;
      ordered.add(id);
      if (ordered.size > 500) ordered.delete(ordered.values().next().value as string);
      const t = ensure(id);
      const body = parseBody(p.body);
      const pick = [body.title, body.instruction, body.goal, body.text, body.prompt].find((v) => typeof v === "string" && v.trim() !== "");
      const all = strList(body.steps);
      const steps = body.cleanup_last === true ? all.slice(0, -1) : all;
      if (typeof pick === "string") t.title = pick.trim().split("\n")[0]!;
      const objective = str(body.objective) ?? str(p.objective);
      if (objective) t.objective = objective;
      if (steps.length) t.steps = steps;
      const mission = str(p.mission_id) ?? str(body.mission_id);
      if (mission) t.mission_id = mission;
      const missionName = str(body.mission_name) ?? str(p.mission_name);
      if (missionName) t.mission_name = missionName.trim();
      if (order) addFeed({ id: `wl-${++lineNo}`, task_id: id, at: iso(), text: orderText(t), ...missionOf(t), from: "overlord" });
    },
    event(kind, payload) {
      const p = obj(payload);
      const id = str(p?.task_id);
      if (!p || !id) return;
      const t = ensure(id);
      if (kind === "task.claim") {
        if (t.state === "queued") t.state = "running";
      } else if (kind === "task.progress") {
        const text = str(p.text);
        if (live(t)) t.state = "running";
        if (text) {
          const row: WorkLine = { id: `wl-${++lineNo}`, task_id: id, at: iso(), text: text.trim().slice(0, 600), ...missionOf(t) };
          lines.push(row);
          if (lines.length > 200) lines.splice(0, lines.length - 200);
          addFeed({ ...row, from: "machine" });
          (t.notes ??= []).push(clip(text, 200));
          if (t.notes.length > 10) t.notes.splice(0, t.notes.length - 10);
          const n = stepFromSummary(text);
          if (n !== undefined && n > (t.step ?? 0)) t.step = n;
        }
      } else if (kind === "task.result") {
        const outcome = str(p.outcome);
        t.state = outcome && outcome !== "done" ? "blocked" : "done";
        if (t.state === "blocked") t.block_reason = outcome;
        const text = str(p.text);
        if (text) t.result = clip(text, 300);
        const end = (t.ended_at = iso());
        // R196: what came of it, in the mission chat (lines() keeps progress only)
        const said = t.state === "done" ? `Finished${text ? `: ${clip(text, 300)}` : "."}` : `Stopped${text ? `: ${clip(text, 300)}` : ` (${String(outcome).replace(/_/g, " ")}).`}`;
        addFeed({ id: `wl-${++lineNo}`, task_id: id, at: end, text: said, ...missionOf(t), from: "machine" });
      } else if (kind === "task.blocked") {
        const told = t.state === "blocked" && t.ended_at !== undefined; // task.result already said it stopped
        t.state = "blocked";
        const reason = str(p.block_reason);
        if (reason) t.block_reason = reason;
        const detail = str(p.detail);
        if (detail) t.block_detail = clip(detail, 300);
        if (typeof p.step === "number" && Number.isFinite(p.step)) t.step = p.step;
        const end = (t.ended_at = iso());
        const why = blockLine(t, 300);
        if (!told) addFeed({ id: `wl-${++lineNo}`, task_id: id, at: end, text: `Stopped${why ? `: ${why}` : "."}`, ...missionOf(t), from: "machine" });
      }
    },
    lines: () => lines.map((l) => ({ ...l })),
    feed: () => feedRows.map((l) => ({ ...l })),
    tasks: () => [...byId.values()].reverse().map((t) => ({ ...t, ...(t.notes ? { notes: [...t.notes] } : {}), ...(t.steps ? { steps: [...t.steps] } : {}) })),
  };
}

/** The one recorder of this process: the minion's runner feeds it (fleet.ts), the three chat paths read it. */
export const machineWork: WorkRecorder = createWorkRecorder();

type LedgerRows = { events?: Array<{ seq?: number; kind?: string; payload?: Obj | null }> } | Array<{ seq?: number; kind?: string; payload?: Obj | null }> | undefined;

/**
 * What the agent reported with mission_finding, by task. Reads the ledger forward from the last event it saw, so each call only
 * fetches what is new and a turn never shows a stale list. Text only: evidence references are never read. A ledger that cannot be
 * read gives what was seen so far.
 */
export function createFindingsFeed(read: (p: { from_seq: number; limit: number; filter: { kinds: string[] } }) => Promise<LedgerRows>): (task_id: string) => Promise<string[]> {
  const found = new Map<string, string[]>();
  let next = 0;
  let busy: Promise<void> | null = null;
  const pull = async (): Promise<void> => {
    for (let page = 0; page < 10; page++) {
      const res = await read({ from_seq: next, limit: 200, filter: { kinds: ["mission_finding"] } });
      const rows = Array.isArray(res) ? res : (res?.events ?? []);
      for (const e of rows) {
        if (typeof e.seq === "number") next = Math.max(next, e.seq + 1);
        const id = str(e.payload?.task_id);
        const text = str(e.payload?.text);
        if (e.kind === "mission_finding" && id && text) {
          const list = found.get(id) ?? [];
          list.push(clip(text, 300));
          found.set(id, list.slice(-5));
        }
      }
      if (rows.length < 200) return;
    }
  };
  return async (task_id) => {
    busy ??= pull().catch(() => {}).finally(() => { busy = null; });
    await busy;
    return [...(found.get(task_id) ?? [])];
  };
}

export interface TaskContextDeps {
  /** This machine's tasks (any order). */
  tasks: () => readonly WorkTask[] | Promise<readonly WorkTask[]>;
  /** What a task reported (findings); only asked for the tasks the note shows. */
  findings?: (task_id: string) => string[] | Promise<string[]>;
  /** The latest tool steps of a task (terminal/toolfeed.ts rows in words), used when it has no progress notes. */
  tools?: (task: WorkTask) => string[] | Promise<string[]>;
  now?: () => number;
  maxChars?: number;
}

/** A function that builds the note again each time it is called: "" when there is no task or the records cannot be read. */
export function createTaskContext(d: TaskContextDeps): () => Promise<string> {
  return async () => {
    try {
      const picked = selectTasks(await d.tasks());
      const full: WorkTask[] = [];
      for (const t of picked) {
        const x: WorkTask = { ...t };
        if (!x.findings?.length && d.findings) x.findings = await Promise.resolve(d.findings(t.task_id)).catch(() => []);
        if (!x.notes?.length && d.tools) x.notes = (await Promise.resolve(d.tools(t)).catch(() => [])).slice(-5);
        full.push(x);
      }
      return buildTaskContext(full, (d.now ?? Date.now)(), d.maxChars !== undefined ? { maxChars: d.maxChars } : {});
    } catch {
      return "";
    }
  };
}
