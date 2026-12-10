// Routes POST and GET /mission/api/assist (spec 015, tasks.md 'HTTP shapes'; T197).
// Accepts (req, res, deps) and the card's (deps, req, res) order.
import type http from "node:http";
import { AssistError, type Assist, type AssistScreen, type CanvasPane } from "./assist.ts";
import { type ChatApproval, type ChatApprovalMessage, type ChatApprovals, handleChatApprovalHttp } from "./approvals.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import { missionLinesOf, type MissionFeedLine, type MissionLineNames } from "./mission_lines.ts";

export interface AssistApiDeps {
  assist: Assist;
  owner: (req: http.IncomingMessage) => string | null;
  /** Approve / Deny buttons of Agent Chat (POST /mission/api/assist/approval). */
  approvals?: ChatApprovals;
  /** The mission selected on the Operation page (card t_88ec307b): the browser side panel chats in its context. */
  selectedMission?: () => { id: string; name: string } | null | undefined;
  /**
   * R165: the mission's own chat lines (GET /mission/api/<id>/chat). Agent Chat of the Operate page with that mission, and the add-on's
   * side panel on the selected mission, list them with the history, so the owner sees each step, action and result there.
   */
  missionFeed?: (mission_id: string) => readonly MissionFeedLine[] | Promise<readonly MissionFeedLine[]>;
  /**
   * v1.1.1 D14 (R194): the mission an approval belongs to when the approval itself does not say (a pane approval on the machine a mission's
   * current run works on: missions.ts missionOnNode). Plan approvals carry their mission; run approvals are looked up by their request.
   */
  missionOfApproval?: (a: ChatApproval) => string | undefined;
  /**
   * v1.1.1 D18 (R193): how the node names a mission's lines: '<machine> · run <n>' from the line's sender and its task's run
   * (missions.ts missionLineNames). Missing: the lines carry no name (the panel then names them by the mission).
   */
  missionLineNames?: (mission_id: string) => MissionLineNames | undefined;
  now?: () => number;
}

/**
 * v1.1.1 D14 (R194, Cheng 10 Dec: "Approval will go to the mission chat only and not appearing current overlord and mission chat"): the mission
 * each approval message belongs to (undefined: no mission's, e.g. the helper's own pane action). Plan approvals say it; a run approval
 * (Apprentice, Retry/Skip/Stop) is found by its request id; any other by missionOfApproval.
 */
function approvalMissions(deps: AssistApiDeps, list: readonly ChatApprovalMessage[]): Map<string, string | undefined> {
  const open = new Map<string, string>();
  for (const o of deps.approvals?.open?.() ?? []) if (o.mission_id) open.set(o.request_id, o.mission_id);
  const out = new Map<string, string | undefined>();
  for (const m of list) {
    const a = m.approval;
    out.set(a.request_id, a.mission_id ?? open.get(a.request_id) ?? runApprovals.get(a.request_id)?.mission_id ?? deps.missionOfApproval?.(a));
  }
  return out;
}

/** R194: the approvals one chat shows: a mission's chat only its own mission's, the Overlord chat none of any mission's. No-mission ones show everywhere, as before. */
export function approvalsForChat(deps: AssistApiDeps, mission_id: string | undefined): ChatApprovalMessage[] {
  if (!deps.approvals) return [];
  const list = deps.approvals.messages();
  const of = approvalMissions(deps, list);
  return list.filter((m) => {
    const owner = of.get(m.approval.request_id);
    return owner === undefined || owner === mission_id;
  });
}

/** R194: "stop" typed in a mission's chat closes that mission's open approvals (and no-mission ones), never another mission's. */
function cancelForChat(deps: AssistApiDeps, mission_id: string | undefined): void {
  if (!deps.approvals) return;
  // the Overlord chat (no mission) keeps R113k's close-everything (approvals_limit.test.ts pins it)
  if (!mission_id) {
    deps.approvals.cancelAll();
    return;
  }
  const list = deps.approvals.messages();
  const of = approvalMissions(deps, list);
  for (const m of list) {
    if (m.approval.state !== "pending") continue;
    const owner = of.get(m.approval.request_id);
    if (owner === undefined || owner === mission_id) deps.approvals.cancel(m.approval.request_id);
  }
}

/** The canvas panes the page says are open; only string fields, at most 20. */
function canvasOf(raw: unknown[]): CanvasPane[] {
  return raw.slice(0, 20).flatMap((c) => {
    const o = (c ?? {}) as Record<string, unknown>;
    if (typeof o.node !== "string" || !o.node || typeof o.pane_id !== "string" || !o.pane_id) return [];
    const s = (v: unknown) => (typeof v === "string" ? v.slice(0, 500) : undefined);
    return [{ node: o.node.slice(0, 128), pane_id: o.pane_id.slice(0, 128), ...(s(o.app) ? { app: s(o.app)! } : {}), ...(s(o.url) ? { url: s(o.url)! } : {}) }];
  });
}

/** "stop", "please stop it", "cancel everything": the chat words that stop the work (assist.ts STOP_RE decides what else they mean). */
const STOP_WORD = /^\s*(please\s+)?(stop|cancel|end|quit|abort)(\s+(the\s+)?(watch|watching|monitoring|checking|job|work|mission|it|this|that|everything|all|now))?[\s.!]*$/i;

// R181: E_CONFLICT (the chat's waiting list is full, or the agent was still answering) is a 409 with plain words, never a 500
const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_CONFLICT: 409, E_UNAVAILABLE: 503 };

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new AssistError("E_BAD_REQUEST", "JSON body must be an object");
}

export function handleAssist(req: http.IncomingMessage, res: http.ServerResponse, deps: AssistApiDeps): Promise<boolean>;
export function handleAssist(deps: AssistApiDeps, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
export async function handleAssist(a: unknown, b: unknown, c: unknown): Promise<boolean> {
  const swapped = typeof (a as { assist?: unknown }).assist === "object";
  const deps = (swapped ? a : c) as AssistApiDeps;
  const req = (swapped ? b : a) as http.IncomingMessage;
  const res = (swapped ? c : b) as http.ServerResponse;
  const url = new URL(req.url || "/", "http://mission.local");
  if (deps.approvals && url.pathname === "/mission/api/assist/approval") {
    const who = deps.owner(req);
    if (!who) {
      send(res, 401, { error: { code: "E_UNAUTHENTICATED", message: "login required" } });
      return true;
    }
    // D52a: record the signed-in login (without the "human:" actor prefix) so the message reads "Approved by <login> at HH:MM".
    const login = who.replace(/^human:/, "");
    return handleChatApprovalHttp(deps.approvals, req, res, () => login);
  }
  if (url.pathname === "/mission/api/assist/new" && req.method === "POST") {
    try {
      const by = deps.owner(req);
      if (!by) throw new AssistError("E_UNAUTHENTICATED", "login required");
      const b = await readBody(req);
      const screen = b.screen as AssistScreen;
      const mission = screen === "browser" && typeof b.mission_id !== "string" ? deps.selectedMission?.() ?? null : null;
      const missionId = typeof b.mission_id === "string" ? b.mission_id : mission?.id;
      if (deps.assist.newChatInfo) {
        send(res, 200, await deps.assist.newChatInfo(screen, missionId));
      } else {
        const session_id = await deps.assist.newChat(screen, missionId);
        send(res, 200, { session_id });
      }
    } catch (e) {
      const code = (e as { code?: string }).code ?? "E_INTERNAL";
      send(res, STATUS[code] ?? 500, { error: { code, message: (e as Error).message } });
    }
    return true;
  }
  // R123: /stop, /steer and /btw typed in Agent Chat. Their own request: never queued behind the running turn.
  if (url.pathname === "/mission/api/assist/command" && req.method === "POST") {
    try {
      const by = deps.owner(req);
      if (!by) throw new AssistError("E_UNAUTHENTICATED", "login required");
      if (!deps.assist.command) throw new AssistError("E_UNAVAILABLE", "chat commands are not available here");
      const b = await readBody(req);
      const command = b.command;
      if (command !== "stop" && command !== "steer" && command !== "btw") throw new AssistError("E_BAD_REQUEST", "command must be stop, steer or btw");
      const screen = b.screen as AssistScreen;
      const mission = (screen === "browser" || (typeof b.to === "string" && b.to)) && typeof b.mission_id !== "string" ? deps.selectedMission?.() ?? null : null;
      // /stop closes every open approval of this chat, run and Learn ones too (the same as saying "stop")
      if (command === "stop") cancelForChat(deps, typeof b.mission_id === "string" ? b.mission_id : mission?.id);
      const out = await deps.assist.command({
        screen,
        command,
        text: typeof b.text === "string" ? b.text : "",
        ...(typeof b.mission_id === "string" ? { mission_id: b.mission_id } : mission ? { mission_id: mission.id } : {}),
        ...(typeof b.session_id === "string" && b.session_id.trim() ? { session_id: b.session_id.trim() } : {}),
        by: by.replace(/^human:/, ""),
      });
      send(res, 200, out);
    } catch (e) {
      const code = (e as { code?: string }).code ?? "E_INTERNAL";
      send(res, STATUS[code] ?? 500, { error: { code, message: (e as Error).message } });
    }
    return true;
  }
  if (url.pathname === "/mission/api/assist/talk" && req.method === "GET") {
    try {
      if (!deps.owner(req)) throw new AssistError("E_UNAUTHENTICATED", "login required");
      const mission = url.searchParams.get("mission_id") || undefined;
      // v1.1.1 D18 (R193): `talk` is the Talk to list (Overlord, open missions, other machines: TalkEntry, one shape for the overlord and,
      // with D20, the minion page). targets / offline / overlord stay for a page that has not moved to `talk` yet.
      const talk = deps.assist.talkList ? await deps.assist.talkList() : undefined;
      send(res, 200, {
        ...(talk ? { talk } : {}),
        targets: deps.assist.talkTargets ? await deps.assist.talkTargets(mission) : [],
        offline: deps.assist.offlineTargets ? await deps.assist.offlineTargets() : [],
        ...(deps.assist.overlordInfo ? { overlord: deps.assist.overlordInfo() } : {}),
      });
    } catch (e) {
      const code = (e as { code?: string }).code ?? "E_INTERNAL";
      send(res, STATUS[code] ?? 500, { error: { code, message: (e as Error).message } });
    }
    return true;
  }
  if (url.pathname !== "/mission/api/assist") return false;
  if (req.method !== "GET" && req.method !== "POST") return false;
  try {
    const by = deps.owner(req);
    if (!by) throw new AssistError("E_UNAUTHENTICATED", "login required");
    if (req.method === "GET") {
      const screen = url.searchParams.get("screen") as AssistScreen;
      const asked = url.searchParams.get("mission_id") || undefined;
      const sid = url.searchParams.get("session_id") || undefined;
      // The side panel (screen browser) works in the selected mission's context and history.
      const mission = screen === "browser" && !asked ? deps.selectedMission?.() ?? null : null;
      const messages = await deps.assist.history(screen, asked ?? mission?.id, sid);
      // Approvals the agent waits on are chat messages too (Approve / Deny); oldest first among the history.
      // R194 (v1.1.1 D14): a mission's approvals only in that mission's chat; the Overlord chat shows none of any mission's
      const withApprovals0 = deps.approvals ? [...messages, ...approvalsForChat(deps, asked ?? mission?.id)].sort((x, y) => String(x.at).localeCompare(String(y.at))) : messages;
      // R165: the mission's step lines (what it clicked, typed, ran, and what came of it) are part of this chat while the mission is shown
      const shownMission = screen === "operate" || screen === "browser" ? asked ?? mission?.id : undefined;
      let live = false;
      let withApprovals = withApprovals0;
      if (shownMission && deps.missionFeed) {
        try {
          const feed = await deps.missionFeed(shownMission);
          const names = deps.missionLineNames?.(shownMission);
          const m = missionLinesOf(feed, withApprovals0, (deps.now ?? Date.now)(), names);
          const have = new Set(withApprovals0.map((x) => x.msg_id));
          const fresh = m.lines.filter((x) => !have.has(x.msg_id));
          if (fresh.length) withApprovals = [...withApprovals0, ...fresh].sort((x, y) => String(x.at).localeCompare(String(y.at)));
          live = m.live;
        } catch {
          // the mission's lines are an extra: the chat still answers without them
        }
      }
      const working = deps.assist.working ? await deps.assist.working(screen, asked ?? mission?.id, sid) : false;
      // R124: the live step lines of the turn that runs now ride on this poll (no route of their own)
      const steps = working && deps.assist.steps ? await deps.assist.steps(screen, asked ?? mission?.id, sid) : [];
      send(res, 200, { messages: withApprovals, ...(working ? { working: true } : {}), ...(live ? { live: true } : {}), ...(steps.length ? { steps } : {}), ...(screen === "browser" ? { mission: mission ?? null } : {}) });
    } else {
      const b = await readBody(req);
      // R50: a message to a machine's agent works in the selected mission too (a job given there is that mission's work)
      const mission = (b.screen === "browser" || (typeof b.to === "string" && b.to)) && typeof b.mission_id !== "string" ? deps.selectedMission?.() ?? null : null;
      // R113k: the owner says "stop" in the chat: every open approval of this chat closes as stopped, run and Learn ones too
      if (deps.approvals && typeof b.text === "string" && STOP_WORD.test(b.text)) cancelForChat(deps, typeof b.mission_id === "string" ? b.mission_id : mission?.id);
      const out = await deps.assist.ask({
        screen: b.screen as AssistScreen,
        text: b.text as string,
        form: b.form,
        ...(b.context !== undefined ? { context: b.context } : {}),
        ...(typeof b.mission_id === "string" ? { mission_id: b.mission_id } : mission ? { mission_id: mission.id } : {}),
        // R155 (review F6): the mission came from the node's Operate selection, not from this page (Team, mission setup): a Stop here is never about it
        ...(mission && typeof b.mission_id !== "string" && b.screen !== "browser" && b.screen !== "operate" ? { mission_implicit: true } : {}),
        ...(typeof b.session_id === "string" && b.session_id.trim() ? { session_id: b.session_id.trim() } : {}),
        ...(Array.isArray(b.canvas) ? { canvas: canvasOf(b.canvas) } : {}),
        ...(typeof b.to === "string" && b.to ? { to: b.to } : {}),
        by,
      });
      send(res, 200, b.screen === "browser" ? { ...out, mission: mission ?? (typeof b.mission_id === "string" ? { id: b.mission_id } : null) } : out);
    }
  } catch (e) {
    const code = (e as { code?: string }).code ?? "E_INTERNAL";
    send(res, STATUS[code] ?? 500, { error: { code, message: (e as Error).message } });
  }
  return true;
}
