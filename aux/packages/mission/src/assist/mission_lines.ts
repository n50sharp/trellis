// R165 (Cheng 7 Dec: "the verbose is zero ... nothing on the chat"): the mission's own chat lines (step starts, "ran the skill ...",
// "ran the app command ...", "confirmed", the Check lines; GET /mission/api/<id>/chat) shown in the Agent Chat the owner looks at.
// Agent Chat history is its own file (assist.json, per chat session); the mission's lines live in the ledger. Instead of copying every
// line into the file, the assist route (api.ts) merges the mission's lines into the history it answers, for the Operate page with that
// mission and for the add-on's side panel (the node's selected mission). Pure: nothing here reads a file or the network.

import type { AssistMessage } from "./assist.ts";

/** The part of a mission chat message (chat/project.ts ChatMessage) this merge reads. */
export interface MissionFeedLine {
  msg_id: string;
  from: string;
  type: string;
  text: string;
  at?: string;
  actions?: unknown[];
  rows?: unknown[];
  /** The task the line is about (chat/project.ts ChatRefs): its run names the line (v1.1.1 D18). */
  refs?: { task_id?: string };
}

/**
 * A mission line as Agent Chat holds it: an agent (or owner) line the panel draws as any other. v1.1.1 D18 (R193): an agent line carries
 * `agentName` "<machine> · run <n>" (the panel's name above it), never the panel's "Chat agent".
 */
export type MissionLineMessage = AssistMessage & { mission_line: true; agentName?: string };

/**
 * v1.1.1 D18 (R193, 10 Dec bug "every step line labelled Chat agent"): how a node names a mission's line. `machine` takes the line's sender
 * (chat/project.ts ChatMessage.from: "overlord" | "minion:<node>") and gives the machine's plain name (never a node id); `run` takes the
 * line's task (undefined: a line about no task) and gives its run number (missions.ts runsOf / taskRun).
 */
export interface MissionLineNames {
  machine(from: string): string | undefined;
  run(task_id: string | undefined): number | undefined;
}

/** R193: the name of a mission's line: "effibit01 · run 15" (no run known: the machine alone). */
export function missionLineLabel(machine: string, run: number | undefined): string {
  return run && run > 0 ? `${machine} · run ${run}` : machine;
}
const UNNAMED_SENDER = "Machine (unnamed)";

/** At most this many of the newest lines are merged into one answer. */
export const MISSION_LINES_MAX = 300;
/** A line this recent means the mission is still talking: the panel asks again every few seconds instead of every 12. */
export const MISSION_LIVE_MS = 150_000;

/** The plan line the runner posts when the owner approves; the approval card already says it (R148b), so it is not shown twice. */
const PLAN_APPROVED = /^plan approved at\b/i;
const CARD_APPROVED = /^approved(?: at [\d:]+)?\. running now\b/i;
const NEW_CHAT = /^new chat started\b/i;

/**
 * The mission's lines as Agent Chat messages. `history` is what Agent Chat already holds for this chat (and its approval cards): after
 * a New chat only lines from that moment show, and the plan line is dropped while an "Approved at hh:mm" card holds the plan.
 * `live`: the newest line is recent.
 */
export function missionLinesOf(feed: readonly MissionFeedLine[], history: readonly AssistMessage[], nowMs: number, names?: MissionLineNames): { lines: MissionLineMessage[]; live: boolean } {
  let since = "";
  for (const m of history) if (NEW_CHAT.test(m.text) && m.at > since) since = m.at;
  const planShown = history.some((m) => CARD_APPROVED.test(m.text));
  const lines: MissionLineMessage[] = [];
  const runOf = names ? linesRuns(feed, names) : [];
  let last = "";
  for (const [i, m] of feed.entries()) {
    const text = String(m?.text ?? "").trim();
    if (!m?.msg_id || !text) continue;
    // approval cards (with their buttons) and the order card come through Agent Chat's own approvals, never as plain lines
    if (m.type === "approval" || (m.actions?.length ?? 0) > 0 || m.rows || String(m.msg_id).startsWith("order:")) continue;
    if (planShown && PLAN_APPROVED.test(text)) continue;
    const at = m.at || last || new Date(nowMs).toISOString();
    last = at;
    if (since && at < since) continue;
    const owner = String(m.from ?? "").startsWith("human:");
    // R193: an agent line is named by its machine and run; a sender no name is known for is never shown by its node id
    const label = names && !owner ? missionLineLabel(names.machine(String(m.from ?? "")) || UNNAMED_SENDER, runOf[i]) : "";
    lines.push({ msg_id: `agent:${m.msg_id}`, role: owner ? "owner" : "agent", text, patch: null, at, mission_line: true, ...(label ? { agentName: label } : {}) });
  }
  const kept = lines.slice(-MISSION_LINES_MAX);
  const newest = kept.length ? Date.parse(kept[kept.length - 1]!.at) : NaN;
  return { lines: kept, live: Number.isFinite(newest) && nowMs - newest < MISSION_LIVE_MS };
}

/**
 * R193: the run of each feed line: its task's run; a line about no task (a plan line, "Approved ... running now") takes the run of the
 * nearest earlier line with a task, else the next one (a plan line comes before its run's steps), else the mission's current run.
 */
function linesRuns(feed: readonly MissionFeedLine[], names: MissionLineNames): Array<number | undefined> {
  const own = feed.map((m) => (m?.refs?.task_id ? names.run(m.refs.task_id) : undefined));
  const out: Array<number | undefined> = [];
  let prev: number | undefined;
  for (let i = 0; i < own.length; i++) {
    if (own[i] !== undefined) prev = own[i];
    out.push(prev);
  }
  let next: number | undefined;
  for (let i = own.length - 1; i >= 0; i--) {
    if (own[i] !== undefined) next = own[i];
    if (out[i] === undefined) out[i] = next ?? names.run(undefined);
  }
  return out;
}
