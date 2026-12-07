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
}

/** A mission line as Agent Chat holds it: an agent (or owner) line the panel draws as any other. */
export type MissionLineMessage = AssistMessage & { mission_line: true };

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
export function missionLinesOf(feed: readonly MissionFeedLine[], history: readonly AssistMessage[], nowMs: number): { lines: MissionLineMessage[]; live: boolean } {
  let since = "";
  for (const m of history) if (NEW_CHAT.test(m.text) && m.at > since) since = m.at;
  const planShown = history.some((m) => CARD_APPROVED.test(m.text));
  const lines: MissionLineMessage[] = [];
  let last = "";
  for (const m of feed) {
    const text = String(m?.text ?? "").trim();
    if (!m?.msg_id || !text) continue;
    // approval cards (with their buttons) and the order card come through Agent Chat's own approvals, never as plain lines
    if (m.type === "approval" || (m.actions?.length ?? 0) > 0 || m.rows || String(m.msg_id).startsWith("order:")) continue;
    if (planShown && PLAN_APPROVED.test(text)) continue;
    const at = m.at || last || new Date(nowMs).toISOString();
    last = at;
    if (since && at < since) continue;
    const owner = String(m.from ?? "").startsWith("human:");
    lines.push({ msg_id: `agent:${m.msg_id}`, role: owner ? "owner" : "agent", text, patch: null, at, mission_line: true });
  }
  const kept = lines.slice(-MISSION_LINES_MAX);
  const newest = kept.length ? Date.parse(kept[kept.length - 1]!.at) : NaN;
  return { lines: kept, live: Number.isFinite(newest) && nowMs - newest < MISSION_LIVE_MS };
}
