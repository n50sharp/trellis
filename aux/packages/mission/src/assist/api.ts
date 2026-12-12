// Routes POST and GET /mission/api/assist (spec 015, tasks.md 'HTTP shapes'; T197).
// Accepts (req, res, deps) and the card's (deps, req, res) order.
// R198-A1 (card t_0111f6f1, r198-spec.md section 3 card A): destructive chat words (chat_actions.ts) are matched in POST /assist BEFORE
// the model and answered with a confirm card; only POST /mission/api/assist/action (the card's red button) acts.
// R202 (docs/e2e-effibit01/2026-12-11/r202-approve-by-words.md section 5): "approve" / "yes" / "deny" typed or said while one approval
// waits in that chat presses its button, before the model; no agent turn. A destructive-words card above stays click-only.
// R203-C (CHANGELOG.md R203, card t_58243b48): a mission has one chat history on the Mission page, the Operate page and the side panel.
// GET merges the three pages' stored chats (each page still writes to its own) unless it names a session of its own; only the asked
// page's agent session is warmed (R200). New chat on any of the three resets all of them. A GET must name its screen.
import { randomUUID } from "node:crypto";
import type http from "node:http";
import { AssistError, MISSION_PAGES, type Assist, type AssistScreen, type CanvasPane } from "./assist.ts";
import { type ChatApproval, type ChatApprovalMessage, type ChatApprovals, handleChatApprovalHttp } from "./approvals.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import { missionLinesOf, type MissionFeedLine, type MissionLineNames } from "./mission_lines.ts";
import { chatKey, createChatActions, type ChatActions } from "./chat_actions.ts";
import { approvalWordOf } from "./mission_words.ts";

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
   * v1.1.1 D14 (R194): the chat an approval belongs to when the approval itself does not say: a pane approval on the machine a mission's
   * current run works on (missions.ts missionOnNode) is that mission's, unless the helper asked for it: then the chat that asked
   * (createHelperAsks; OVERLORD_CHAT for the Overlord chat). Plan approvals carry their mission; run approvals are looked up by their request.
   */
  missionOfApproval?: (a: ChatApproval) => string | undefined;
  /**
   * v1.1.1 D18 (R193): how the node names a mission's lines: '<machine> · run <n>' from the line's sender and its task's run
   * (missions.ts missionLineNames). Missing: the lines carry no name (the panel then names them by the mission).
   */
  missionLineNames?: (mission_id: string) => MissionLineNames | undefined;
  /**
   * R198-A1: the destructive words' confirm cards (chat_actions.ts). Missing: one store per chat engine (deps.assist), acting through the
   * host the node set with setChatActionHost; with none, the words get a plain line and still never reach the model.
   */
  chatActions?: ChatActions;
  now?: () => number;
}

// The node builds these deps per request (wire_ui_overlord.ts), so the default store hangs off the long-lived assist engine.
const defaultActions = new WeakMap<object, ChatActions>();
function actionsOf(deps: AssistApiDeps): ChatActions {
  if (deps.chatActions) return deps.chatActions;
  let a = defaultActions.get(deps.assist);
  if (!a) {
    a = createChatActions(deps.now ? { now: deps.now } : {});
    defaultActions.set(deps.assist, a);
  }
  return a;
}

/** R202: the owner's words and the answer to them, kept per chat and listed with its history (like chat_actions.ts's own lines). */
type WordLine = { msg_id: string; role: "owner" | "agent"; text: string; at: string; patch?: null };
const WORD_LINES_KEPT = 100;
const wordChats = new WeakMap<object, Map<string, WordLine[]>>(); // per chat engine, as defaultActions
function wordChatsOf(deps: AssistApiDeps): Map<string, WordLine[]> {
  let m = wordChats.get(deps.assist);
  if (!m) wordChats.set(deps.assist, (m = new Map()));
  return m;
}
function keepWordLines(deps: AssistApiDeps, chat: string, text: string, say: string): string {
  const msg_id = `am_${randomUUID().slice(0, 8)}`;
  const t = (deps.now ?? Date.now)();
  const chats = wordChatsOf(deps);
  chats.set(
    chat,
    [...(chats.get(chat) ?? []), { msg_id: `${msg_id}o`, role: "owner" as const, text, at: new Date(t).toISOString() }, { msg_id, role: "agent" as const, text: say, patch: null, at: new Date(t + 1).toISOString() }].slice(-WORD_LINES_KEPT),
  );
  return msg_id;
}

/** R202: the short name of a card: a plan's own "Plan for ..." line (as approvals.ts approvalText), else the first line of what it asks. */
function cardLine(a: ChatApproval): string {
  const lines = (a.summary || a.label || a.kind || "an action").split("\n").map((l) => l.trim()).filter(Boolean);
  const line = (a.kind === "plan" ? lines.find((l) => l.startsWith("Plan for ")) : undefined) ?? lines[0] ?? "an action";
  return (line.length > 140 ? `${line.slice(0, 137)}...` : line).replace(/[\s.:]+$/, "");
}

/**
 * R202: answers the owner's words with the one approval that waits among `shown` (the cards of the chat they were typed in, R194).
 * Returns the line to say back, or undefined when the words are no approval word or nothing waits (they then go on as any message).
 * With two or more waiting, or a step number that is not the waiting one's, nothing is decided.
 */
export async function answerByWords(approvals: Pick<ChatApprovals, "decide">, shown: readonly ChatApprovalMessage[], text: string, by: string): Promise<string | undefined> {
  const word = approvalWordOf(text);
  if (!word) return undefined;
  const waiting = shown.filter((m) => m.approval.state === "pending").map((m) => m.approval);
  const [a] = waiting;
  if (!a) return undefined;
  if (waiting.length > 1) return `${waiting.length === 2 ? "Two" : waiting.length} approvals wait here: ${waiting.map(cardLine).join("; ")}. Click the one you mean.`;
  const named = /\bstep\s+(\d+)/i.exec(text)?.[1];
  if (named && a.step !== undefined && a.step !== Number(named)) return `The approval that waits here is for step ${a.step}, not step ${Number(named)}. Nothing was done.`;
  try {
    await approvals.decide(a.request_id, word, by);
  } catch (e) {
    // a card that waits on another machine is decided by the core when its button is clicked; this node cannot do it
    if (a.node) return `That one waits on another machine, so I cannot answer it from words. Please click ${word === "approve" ? "Approve" : "Deny"} on its card.`;
    return `I could not ${word} that: ${String((e as Error)?.message ?? e).replace(/[\s.]+$/, "")}. Please use the buttons on its card.`;
  }
  return `${word === "approve" ? "Approved" : "Denied"}: ${cardLine(a)}.`;
}

/** R194: the "chat" of an approval asked for in the Overlord chat, which has no mission id. */
export const OVERLORD_CHAT = "";

/**
 * v1.1.1 D14b (R194): remembers which chat asked for each of the chat helper's own pane approvals. A pane notice names only its pane and
 * machine, so an approval first announced while the helper's action runs on that pane is the helper's, not that of a mission whose run
 * works on the same machine. No node and "overlord" both mean this machine.
 */
export function createHelperAsks(approvals: Pick<ChatApprovals, "subscribe">) {
  const asked = new Map<string, string>();
  const seen = new Set<string>(); // the first announcement decides: an approval that was already open is never claimed later
  const acting = new Set<{ node: string; pane_id: string | undefined; chat: string }>();
  const machine = (node: string | undefined): string => (!node || node === "overlord" ? "" : node);
  const stop = approvals.subscribe((n) => {
    if (seen.has(n.request_id)) return;
    seen.add(n.request_id);
    const by = [...acting].find((a) => a.pane_id === n.pane_id && a.node === machine(n.node));
    if (by) asked.set(n.request_id, by.chat);
  });
  return {
    /** The chat that asked (a mission's id, or OVERLORD_CHAT); undefined: not the helper's. */
    chatOf: (request_id: string): string | undefined => asked.get(request_id),
    /** Runs one pane action of the helper, asked for in `chat` (a mission's id; undefined: the Overlord chat). */
    async during<T>(pane: { node?: string; pane_id?: string }, chat: string | undefined, act: () => Promise<T>): Promise<T> {
      const a = { node: machine(pane.node), pane_id: pane.pane_id, chat: chat ?? OVERLORD_CHAT };
      acting.add(a);
      try {
        return await act();
      } finally {
        acting.delete(a);
      }
    },
    stop,
  };
}

/** What it takes to know which chat an approval belongs to. */
export interface ApprovalScope {
  approvals?: Pick<ChatApprovals, "messages"> & Partial<Pick<ChatApprovals, "open">>;
  missionOfApproval?: AssistApiDeps["missionOfApproval"];
}

/**
 * v1.1.1 D14 (R194, Cheng 10 Dec: "Approval will go to the mission chat only and not appearing current overlord and mission chat"): the mission
 * each approval message belongs to (undefined: no mission's, e.g. the helper's own pane action). Plan approvals say it; a run approval
 * (Apprentice, Retry/Skip/Stop) is found by its request id; any other by missionOfApproval.
 */
function approvalMissions(deps: ApprovalScope, list: readonly ChatApprovalMessage[]): Map<string, string | undefined> {
  const open = new Map<string, string>();
  for (const o of deps.approvals?.open?.() ?? []) if (o.mission_id) open.set(o.request_id, o.mission_id);
  const out = new Map<string, string | undefined>();
  for (const m of list) {
    const a = m.approval;
    out.set(a.request_id, a.mission_id ?? open.get(a.request_id) ?? runApprovals.get(a.request_id)?.mission_id ?? deps.missionOfApproval?.(a));
  }
  return out;
}

/**
 * R194: the approvals one chat shows: a mission's chat only its own mission's, the Overlord chat none of any mission's. One of OVERLORD_CHAT
 * shows only there. Ones nobody is known to own show everywhere, so none is ever hidden.
 */
export function approvalsForChat(deps: ApprovalScope, mission_id: string | undefined): ChatApprovalMessage[] {
  if (!deps.approvals) return [];
  const list = deps.approvals.messages();
  const of = approvalMissions(deps, list);
  return list.filter((m) => {
    const owner = of.get(m.approval.request_id);
    return owner === undefined || owner === (mission_id ?? OVERLORD_CHAT);
  });
}

/** R202: only the approvals known to be this mission's (the minion page's mission chat lists no others). */
export function approvalsOfMission(deps: ApprovalScope, mission_id: string): ChatApprovalMessage[] {
  if (!deps.approvals) return [];
  const list = deps.approvals.messages();
  const of = approvalMissions(deps, list);
  return list.filter((m) => of.get(m.approval.request_id) === mission_id);
}

/**
 * R194: "stop" typed in a chat closes the open approvals that chat shows (R113k): never another mission's, and from the Overlord chat none
 * of any mission's. With no mission's approval waiting, the Overlord chat's stop closes everything (cancelAll also ends waits no chat lists).
 */
function cancelForChat(deps: AssistApiDeps, mission_id: string | undefined): void {
  if (!deps.approvals) return;
  const pending = (list: ChatApprovalMessage[]) => list.filter((m) => m.approval.state === "pending");
  const mine = pending(approvalsForChat(deps, mission_id));
  if (!mission_id && mine.length === pending(deps.approvals.messages()).length) {
    deps.approvals.cancelAll();
    return;
  }
  for (const m of mine) deps.approvals.cancel(m.approval.request_id);
}

/**
 * The mission whose chat a message was typed in, as GET lists it: the one the page names, or the side panel's selected one. A machine
 * picked in Talk to on another page is not the selected mission's chat.
 */
function typedIn(b: Record<string, unknown>, selected: { id: string } | null | undefined): string | undefined {
  return typeof b.mission_id === "string" ? b.mission_id : b.screen === "browser" ? selected?.id : undefined;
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

const SCREENS: readonly string[] = [...MISSION_PAGES, "team"];

// R203-C: confirm-card lines from before a mission's New chat. chat_actions.ts has no clear, so GET leaves them out.
const closedLines = new WeakMap<object, Set<string>>(); // per chat engine, as defaultActions
function closedLinesOf(deps: AssistApiDeps): Set<string> {
  let s = closedLines.get(deps.assist);
  if (!s) closedLines.set(deps.assist, (s = new Set()));
  return s;
}

/** R203-C: the lines of several chats as one: each msg_id once, oldest first. */
function oneHistory<T extends { msg_id: string; at: string }>(lists: readonly T[][]): T[] {
  const byId = new Map(lists.flat().map((m) => [m.msg_id, m]));
  return [...byId.values()].sort((x, y) => String(x.at).localeCompare(String(y.at)));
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
      // R202: New chat starts without the old approve / deny lines; R203-C: of all three pages when it is a mission's chat
      const shared = !!missionId && MISSION_PAGES.includes(screen);
      for (const page of shared ? MISSION_PAGES : [screen]) {
        const key = chatKey(page, missionId);
        wordChatsOf(deps).delete(key);
        if (shared) for (const line of actionsOf(deps).messages(key)) closedLinesOf(deps).add(line.msg_id);
      }
      if (deps.assist.newChatInfo) {
        const info = await deps.assist.newChatInfo(screen, missionId);
        void Promise.resolve(deps.assist.warm?.(screen, missionId, info.session_id)).catch(() => undefined);
        send(res, 200, info);
      } else {
        const session_id = await deps.assist.newChat(screen, missionId);
        void Promise.resolve(deps.assist.warm?.(screen, missionId, session_id)).catch(() => undefined);
        send(res, 200, { session_id });
      }
    } catch (e) {
      const code = (e as { code?: string }).code ?? "E_INTERNAL";
      send(res, STATUS[code] ?? 500, { error: { code, message: (e as Error).message } });
    }
    return true;
  }
  // R198-A1: the red button (or Keep) of a destructive-words card. Never the model; a typed "yes" never comes here.
  if (url.pathname === "/mission/api/assist/action" && req.method === "POST") {
    try {
      const by = deps.owner(req);
      if (!by) throw new AssistError("E_UNAUTHENTICATED", "login required");
      const b = await readBody(req);
      const id = b.action_id;
      const decision = b.decision;
      if (typeof id !== "string" || !id) throw new AssistError("E_BAD_REQUEST", "action_id is required");
      if (decision !== "confirm" && decision !== "keep") throw new AssistError("E_BAD_REQUEST", "decision must be confirm or keep");
      const out = await actionsOf(deps).decide(id, decision, by.replace(/^human:/, ""));
      if (!out) send(res, 404, { error: { code: "E_NOT_FOUND", message: "That question is not here any more. Nothing was done." } });
      else send(res, out.closed ? 409 : 200, out);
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
      if (command === "stop") cancelForChat(deps, typedIn(b, mission));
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
  // R200 F5 (docs/ux/v112/r200-chat-speed.md section 3, F5): the reply as it is written; the page asks every 250 ms while it waits.
  // `since` is the last `seq` it got: `say` (the whole text so far) comes only when there is something newer.
  if (url.pathname === "/mission/api/assist/partial" && req.method === "GET") {
    try {
      if (!deps.owner(req)) throw new AssistError("E_UNAUTHENTICATED", "login required");
      const sid = url.searchParams.get("session_id") || undefined;
      const asked = url.searchParams.get("screen") as AssistScreen | null;
      if (!sid && !asked) throw new AssistError("E_BAD_REQUEST", "session_id or screen is required");
      // the same chat as GET /mission/api/assist: the side panel follows the selected mission
      const screen = asked ?? "operate";
      const missionId = url.searchParams.get("mission_id") || (screen === "browser" ? deps.selectedMission?.()?.id : undefined);
      const since = Number(url.searchParams.get("since")) || 0;
      send(res, 200, deps.assist.partial ? await deps.assist.partial(screen, missionId, sid, since) : { active: false, seq: 0, say: "" });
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
      // R203-C: without a screen the history key would be "assist-null-<mission>", a chat nobody writes to
      if (!SCREENS.includes(screen)) throw new AssistError("E_BAD_REQUEST", "screen is required");
      const asked = url.searchParams.get("mission_id") || undefined;
      const sid = url.searchParams.get("session_id")?.trim() || undefined;
      // The side panel (screen browser) works in the selected mission's context and history.
      const mission = screen === "browser" && !asked ? deps.selectedMission?.() ?? null : null;
      // R203-C: one mission, one history on every page. After New chat a page names its session: still the shared chat. Any other
      // named session is shown alone.
      const chatMission = asked ?? mission?.id;
      const merged = !!chatMission && MISSION_PAGES.includes(screen) && (!sid || (await deps.assist.sharedSession?.(chatMission, sid)) === true);
      const pages = merged ? MISSION_PAGES : [screen];
      const histories = await Promise.all(
        pages.map((page) => {
          const read = () => deps.assist.history(page, chatMission, merged ? undefined : sid);
          // R200: a chat GET warms one agent session, the asked page's
          return page !== screen && deps.assist.readOnly ? deps.assist.readOnly(read) : read();
        }),
      );
      const messages = merged ? oneHistory(histories) : histories[0]!;
      void Promise.resolve(deps.assist.warm?.(screen, asked ?? mission?.id, sid)).catch(() => undefined);
      // Approvals the agent waits on are chat messages too (Approve / Deny); oldest first among the history.
      // R194 (v1.1.1 D14): a mission's approvals only in that mission's chat; the Overlord chat shows none of any mission's
      // R198-A1: the destructive-words lines of this chat (its own only, R194) sit among the history by time
      // R202: so do the owner's approve / deny words and what was said back
      const actionLines = pages.flatMap((page) => {
        const key = chatKey(page, chatMission);
        return [...actionsOf(deps).messages(key).filter((line) => !closedLinesOf(deps).has(line.msg_id)), ...(wordChatsOf(deps).get(key) ?? [])];
      });
      const withApprovals0 = deps.approvals || actionLines.length
        ? [...messages, ...(deps.approvals ? approvalsForChat(deps, asked ?? mission?.id) : []), ...(actionLines as typeof messages)].sort((x, y) => String(x.at).localeCompare(String(y.at)))
        : messages;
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
      if (deps.approvals && typeof b.text === "string" && STOP_WORD.test(b.text)) cancelForChat(deps, typedIn(b, mission));
      // R202: "approve" / "yes" / "deny", typed or said, answers the one card that waits in this chat; no agent turn
      if (deps.approvals && typeof b.text === "string" && approvalWordOf(b.text)) {
        const chat = typedIn(b, mission);
        const say = await answerByWords(deps.approvals, approvalsForChat(deps, chat), b.text, by.replace(/^human:/, ""));
        if (say) {
          const msg_id = keepWordLines(deps, chatKey(b.screen, chat), b.text.trim(), say);
          send(res, 200, { msg_id, say, patch: null, ...(b.screen === "browser" ? { mission: mission ?? (typeof b.mission_id === "string" ? { id: b.mission_id } : null) } : {}) });
          return true;
        }
      }
      // R198-A1: destructive words are answered here, before the model (so they work while it is down): a confirm card or one plain line
      if (typeof b.text === "string") {
        const acted = await actionsOf(deps).handle({ text: b.text, chat: chatKey(b.screen, typedIn(b, mission)), by: by.replace(/^human:/, "") });
        if (acted) {
          const r = acted.reply;
          send(res, 200, { msg_id: r.msg_id, say: r.text, patch: null, ...(r.confirm ? { confirm: r.confirm } : {}), ...(b.screen === "browser" ? { mission: mission ?? (typeof b.mission_id === "string" ? { id: b.mission_id } : null) } : {}) });
          return true;
        }
      }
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
