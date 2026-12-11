// Minion side of the setup flow (card T218; shared contract of Sprint 16, spec 015 flow).
// A minion keeps ONE local setup record (<state>/welcome.json, the file the Welcome step already writes, same
// atomic tmp+rename), answers GET /mission/api/flow and POST /mission/api/flow/{finish,reset} in the contract's shape
// with role "minion", and serves the join page, the assigned-task list and the Agent Chat of the minion page.
// Steps on a minion: welcome -> join -> operate. Secrets never go in the record (the AI key stays in the vault).
// R205-C (research/v1.1-memory-skills/07-r205-one-agent-per-minion.md sections 2.4 and 3): a mission's chat on this page is a view of
// that mission's agent session in the ledger (missionSessionReader and missionLines below), so it is kept across restarts.
import type { ChatStep } from "../assist/steps.ts";
import { minionCanvas } from "../canvasstate/minion.ts";
import type { ToolFeed } from "../terminal/toolfeed.ts";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWriteJsonSync } from "../../../tools/src/atomic_file.ts";
import { CoreError, missionSessionId } from "@trellis/aux-sdk";
import { cleanReply } from "../../../agent-runtime/src/reply_clean.ts";
import { createWelcome, type IsolationController, type Welcome } from "../welcome/index.ts";
import { nodeContextMeter, type ContextMeterPort } from "../web/context_meter.ts";
import { sendStaticFile, sendStaticText } from "../web/static_send.ts";
import { MODE_RULES, type Mode } from "../trust/modes.ts";
import { runApprovals as nodeRunApprovals, type RunApprovals } from "../trust/run_approvals.ts";
import { runApprovalMessage } from "../assist/approvals.ts";
import type { TalkEntry } from "../assist/assist.ts";
import { missionsOf, type WorkLine, type WorkTask } from "../chat/task_context.ts";
import type { ChatCommandResult } from "../assist/commands.ts";
import { createVoiceServer, type VoiceServer } from "../voice/server.ts";

export type JoinStateName = "none" | "pending" | "joined";
export interface JoinInfo {
  state: JoinStateName;
  overlord?: string;
}
export interface MinionNousInfo {
  state: string;
  line: string;
}
export interface JoinView extends JoinInfo {
  /** The join line the owner pasted on this machine (never a secret store: the file is 0600 and loopback-only). */
  line?: string;
}

export type MinionFlowStep = "welcome" | "join" | "operate";

export interface MinionFlow {
  login: string;
  role: "minion";
  step: MinionFlowStep;
  setup_complete: boolean;
  welcome_done: boolean;
  mission_id: null;
  team: { size: number; joined: number };
  machines_online: number;
  join: JoinInfo;
}

export interface SetupRecord {
  name: string;
  provider: string;
  model: string;
  by: string;
  at: string;
  setup_complete: boolean;
  completed_at: string;
  role: "overlord" | "minion";
}

export interface MinionTask {
  task_id: string;
  title: string;
  state: "queued" | "running" | "done" | "blocked";
  mission_id?: string;
  assigned_at?: string;
}

export interface ChatMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  at: string;
  /** R80: an approval message (assist/approvals.ts ChatApproval): the page draws Approve / Deny inside it. */
  approval?: object;
  /** R123: a /btw side note (the question or its answer); the page draws it apart from the running task. */
  side?: boolean;
  /** R124: what the agent did to give this reply, step by step; the page folds it into one "N steps" line. */
  steps?: ChatStep[];
}

export interface MinionChat {
  history(): ChatMessage[];
  /** One owner message in; the agent's answer out. Throws a CoreError E_UNAVAILABLE when no agent can answer. */
  ask(text: string): Promise<string>;
  /** New chat: forget the shown history and start a fresh agent session; returns the new session id. */
  reset?(): string;
  /** D101: the id of the chat session now shown (it changes with New chat); the poll tells every window, so each starts empty too. */
  session?(): string;
  /** R109: true while the agent answers something this page does not wait on itself (shown as "Thinking…" in the chat). */
  working?(): boolean;
  /** R124: the step lines of the turn running now (assist/steps.ts); GET assist carries them while `working`. */
  steps?(): ChatStep[];
  /** R123: /stop, /steer and /btw. Never waits behind the running turn; the line it returns is already in `history()`. */
  command?(name: "stop" | "steer" | "btw", text: string, by: string): Promise<ChatCommandResult & { msg_id?: string }>;
  // R181: `ask` of a message sent while the agent still answers waits for its turn (one at a time, in order); it is never refused.
}

export interface MinionUiDeps {
  stateDir: string;
  configDir?: string;
  /** Join state from the minion's fleet state (core fleet.status). */
  join: () => Promise<JoinInfo>;
  /** R191: Nous state + owner-facing line from the minion's fleet.status. */
  nous?: () => Promise<MinionNousInfo | null | undefined>;
  tasks?: () => Promise<MinionTask[]>;
  /** R83: one audit row (e.g. minion_tasks_cleared {count}). Default: a line in <stateDir>/minion-audit.jsonl (the core ledger's kind list is closed). */
  audit?: (kind: string, payload: Record<string, unknown>) => void | Promise<void>;
  chat?: MinionChat | null;
  login?: () => string;
  now?: () => Date;
  welcome?: Welcome;
  agents?: string[];
  /** D5: the node's context meter behind GET /mission/api/context; default: the node's own (nodeContextMeter). */
  contextMeter?: ContextMeterPort;
  /** D6: the live model list of a provider (models_catalog.ts); absent -> /mission/api/welcome/models answers 404. */
  models?: {
    list(provider: string, opts?: { refresh?: boolean }): Promise<unknown>;
    info?(provider: string, model: string): { context_window?: number; max_output?: number } | undefined;
  };
  /** R30: store/rotate a provider key in the core vault & upsert its egress profile. */
  /** R38: this machine's agent tool calls for the Terminal panel (GET /mission/api/terminal/calls, POST .../calls/<id>/decide). */
  toolFeed?: ToolFeed;
  providerSetup?: {
    get(provider?: string): Promise<{ provider: string; base_url?: string; key_set: boolean }>;
    post(body: Record<string, unknown>): Promise<{ ok: boolean; key_set: boolean }>;
  };
  /** R33 card 5: node isolation status & switch persistence. */
  isolation?: IsolationController;
  /** D52d: where terminal.mjs/css, context-meter.mjs and minion-operate.html are read from; default: the package's static/ dir. */
  staticDir?: string;
  /** R73: the Apprentice approvals of this node and the mode it last learnt; default: the node's own (trust/run_approvals.ts). */
  runApprovals?: RunApprovals;
  /** R77: this machine's voice route (status and browser files here; the socket upgrade is minion_pages.ts); default: a new one on the node's voice pack folder. */
  voice?: VoiceServer;
  /** R165: the lines this machine's runner sent for its tasks (chat/task_context.ts WorkRecorder.lines); Agent Chat of this page and the add-on's side panel list them. */
  workLines?: () => ReadonlyArray<{ id: string; at: string; text: string; mission_id?: string }>;
  /**
   * v1.1.1 D20 (R196): a chat per mission on this page. `missionWork` is this machine's tasks with their mission (chat/task_context.ts
   * WorkTask; machineWork merged with the task list), `missionFeed` the overlord's orders + the runner's lines + outcomes, each with its
   * mission (WorkRecorder.feed), `steer` this machine's runner steer (minion_agents.ts steerLocal). Without `missionWork` the page has no
   * mission chats (one chat, as before).
   */
  missionWork?: () => readonly WorkTask[] | Promise<readonly WorkTask[]>;
  missionFeed?: () => ReadonlyArray<WorkLine>;
  steer?: (p: { task_id: string; text: string; by: string }) => Promise<unknown>;
  /** R205-C: this node's ledger. A mission chat is read from it, and the words typed on this page are kept in it. */
  missionLedger?: MissionLedger;
}

// ---- R205-C: what a mission chat is made of ----

export interface LedgerRow {
  seq?: number;
  kind: string;
  ts?: string;
  session_id?: string | null;
  turn_id?: string | null;
  payload?: Record<string, unknown> | null;
}

/** The node's ledger as the mission chat uses it: ledger.read, and ledger.append for the lines this page keeps itself. */
export interface MissionLedger {
  read(p: { from_seq: number; limit: number; filter: { kinds: string[]; session_id?: string } }): Promise<{ events?: LedgerRow[] } | LedgerRow[] | undefined>;
  append(events: Array<ReturnType<typeof missionChatRecord>>): Promise<unknown>;
}

/**
 * A line this page keeps itself, in the mission's session: the owner's words and the page's answer to them (words the runner answers
 * in code never reach the session), or one line already worded (`line`). Kind follow_up: no agent's history is rebuilt from it, so
 * the agent is not told the words a second time.
 */
export function missionChatRecord(mission_id: string, rec: { id: string; at: string; text?: string; say?: string; by?: string; line?: string }) {
  return { kind: "follow_up", session_id: missionSessionId(mission_id), sensitivity: "internal" as const, payload: { ...rec, mission_chat: true } };
}

const SESSION_KINDS = ["user_msg", "assistant_msg", "steer", "follow_up"];
/** The first words of a talk turn's prompt (runner/run.ts #talkText). */
const TALK_MARK = "The owner is talking to you in this mission's chat";
/** How a talk turn's prompt ends: runner/mission_session.ts ownerWords. */
const OWNER_SAID = /^The owner(?: \([^)\n]*\))? said: /gm;
/** trust/recommend.ts: news for the agent about what was done on the page, not words of the owner. */
const OWNER_DID = "The owner did: ";
const READ_PAGE = 500; // the most ledger.read gives at once
const SHOWN_LINES = 400;
/** One step line as the ledger and the work recorder both have it (written moments apart). */
const SAME_STEP_MS = 15_000;
/** A talk answer and the step line the runner says it as. */
const ECHO_MS = 60_000;
/** Words typed here reach the session later at most this much (behind a long turn). */
const SAME_WORDS_MS = 3_600_000;

type SessionRow = { seq: number; at: string; turn: string } & (
  | { is: "record"; id: string; text: string; say: string; line: string }
  /** The owner spoke in this turn; `text` is "" when there is no line of its own to show. */
  | { is: "said"; text: string }
  | { is: "reply"; text: string }
);
interface StepRow {
  seq: number;
  at: string;
  mission_id: string;
  text: string;
  /** The id this line was first shown under (the live line's), kept so it does not come twice when the live one is dropped. */
  shown?: string;
}
type ChatLine = ChatMessage & { mission_line?: true; patch?: null };

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const isoOf = (v: unknown): string => {
  const t = Date.parse(str(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : "";
};
const near = (a: string, b: string, ms: number): boolean => Math.abs(Date.parse(a) - Date.parse(b)) <= ms;
const byTime = (a: { at: string }, b: { at: string }): number => a.at.localeCompare(b.at);

function sessionRow(e: LedgerRow): SessionRow | null {
  const p = e.payload ?? {};
  const base = { seq: e.seq ?? 0, at: isoOf(p.at) || isoOf(e.ts), turn: str(e.turn_id) };
  if (e.kind === "follow_up" && p.mission_chat === true) return { ...base, is: "record", id: str(p.id), text: str(p.text), say: str(p.say), line: str(p.line) };
  if (e.kind === "steer" || e.kind === "follow_up") {
    const text = str(p.text).trim();
    return text && !text.startsWith(OWNER_DID) ? { ...base, is: "said", text } : null;
  }
  const blocks = (Array.isArray(p.content) ? p.content : [{ type: "text", text: p.content }]) as Array<{ type?: string; text?: unknown }>;
  const text = blocks.filter((b) => b?.type === "text").map((b) => str(b.text)).join("\n");
  if (e.kind === "user_msg") {
    // words steered while no turn ran ride in front of the next turn's prompt (agent-runtime loop.ts)
    if (text.startsWith("Follow-up from ")) return { ...base, is: "said", text: "" };
    if (!text.includes(TALK_MARK)) return null; // a step's prompt: the step lines show that
    const said = [...text.matchAll(OWNER_SAID)].at(-1);
    return { ...base, is: "said", text: said ? text.slice(said.index + said[0].length).trim() : "" };
  }
  // a message that calls a tool is the agent mid-work, a "progress" one is the runtime's "still working" line
  if (e.kind !== "assistant_msg" || p.progress === true || blocks.some((b) => b?.type === "toolCall")) return null;
  const reply = cleanReply(text).replace(/\s*\bStep done:\s*(?:yes|no)\b\.?/gi, "").replace(/^\s*CAPABILITY_GAP:\s*/, "I cannot do that here: ").trim();
  return reply ? { ...base, is: "reply", text: reply.slice(0, 2000) } : null;
}

/** Reads the ledger once and then only what is new (as chat/task_context.ts createFindingsFeed does), one read at a time. */
function ledgerTail<T>(ledger: MissionLedger, filter: { kinds: string[]; session_id?: string }, parse: (e: LedgerRow) => T | null, keep: number) {
  let next = 0;
  let busy: Promise<void> | null = null;
  const rows: T[] = [];
  const pull = async (): Promise<void> => {
    for (let page = 0; page < 40; page++) {
      const res = await ledger.read({ from_seq: next, limit: READ_PAGE, filter });
      const got = Array.isArray(res) ? res : (res?.events ?? []);
      for (const e of got) {
        next = Math.max(next, (e.seq ?? 0) + 1);
        const row = parse(e);
        if (row) rows.push(row);
      }
      if (rows.length > keep) rows.splice(0, rows.length - keep);
      if (got.length < READ_PAGE) return;
    }
  };
  /** `any`: the ledger has had an event of this filter. A read that fails leaves what is already here. */
  return async (): Promise<{ rows: T[]; any: boolean }> => {
    busy ??= pull().catch(() => {}).finally(() => {
      busy = null;
    });
    await busy;
    return { rows, any: next > 0 };
  };
}

/** One mission's session rows (all its segments: mission:<id>, mission:<id>:2, ...) and its task.progress lines, from the ledger. */
function missionSessionReader(ledger: MissionLedger) {
  const tails = new Map<string, () => Promise<{ rows: SessionRow[]; any: boolean }>>();
  const session = (id: string) => {
    let tail = tails.get(id);
    if (!tail) tails.set(id, (tail = ledgerTail(ledger, { kinds: SESSION_KINDS, session_id: id }, sessionRow, 600)));
    return tail();
  };
  const steps = ledgerTail<StepRow>(
    ledger,
    { kinds: ["task_progress"] },
    (e) => {
      const p = e.payload ?? {};
      const text = str(p.text).trim().slice(0, 600);
      return text && str(p.mission_id) ? { seq: e.seq ?? 0, at: isoOf(p.at) || isoOf(e.ts), mission_id: str(p.mission_id), text } : null;
    },
    2000,
  );
  return async (mission: string): Promise<{ rows: SessionRow[]; steps: StepRow[] }> => {
    const base = missionSessionId(mission);
    const rows: SessionRow[] = [];
    for (let seg = 1; seg < 100; seg++) {
      const got = await session(seg === 1 ? base : `${base}:${seg}`);
      rows.push(...got.rows);
      if (seg > 1 && !got.any) break;
    }
    return { rows, steps: (await steps()).rows.filter((s) => s.mission_id === mission) };
  };
}

/** The words of a line, without what differs between an answer and the step line it is said as. */
const plainWords = (s: string): string => s.replace(/```[a-z]*\n?/gi, "").replace(/\s+/g, " ").trim().replace(/^Answer: /, "");

/**
 * The lines of one mission's chat: the owner's words, the agent's replies to them, and the step lines (the ledger's, and the ones
 * still in memory, which also hold the overlord's orders and the outcomes). Each thing shows once. Not sorted.
 */
function missionLines(rows: readonly SessionRow[], steps: readonly StepRow[], feed: ReadonlyArray<{ id: string; at: string; text: string }>): ChatLine[] {
  const agentLine = (msg_id: string, text: string, at: string): ChatLine => ({ msg_id, role: "agent", text, patch: null, at, mission_line: true });
  const out: ChatLine[] = [];
  const said = rows.filter((r) => r.is === "said").sort(byTime);
  const inRecord = new Set<SessionRow>();
  for (const r of rows.filter((x) => x.is === "record").sort(byTime)) {
    if (r.line) out.push(agentLine(`agent:${r.id}`, r.line, r.at));
    if (!r.text) continue;
    out.push({ msg_id: `mo-${r.id}`, role: "owner", text: r.text, at: r.at });
    if (r.say) out.push({ msg_id: `ma-${r.id}`, role: "agent", text: r.say, at: new Date(Date.parse(r.at) + 1).toISOString() });
    // the same words also reached the session (steered, or in a talk turn's prompt): this page's own record is the one shown
    const t = Date.parse(r.at);
    const twin = said.find((s) => !inRecord.has(s) && s.text === r.text.trim() && Date.parse(s.at) >= t - 5000 && Date.parse(s.at) <= t + SAME_WORDS_MS);
    if (twin) inRecord.add(twin);
  }
  // words that did not come through this page (the overlord's mission chat)
  for (const s of said) if (s.text && !inRecord.has(s)) out.push({ msg_id: `mo-ledger-${s.seq}`, role: "owner", text: s.text, at: s.at });

  const live = feed.map((l) => agentLine(`agent:${l.id}`, l.text, l.at));
  const unmatched = new Set(live);
  const stepLines = [...live];
  for (const s of steps) {
    const twin = [...unmatched].find((l) => l.text === s.text && near(l.at, s.at, SAME_STEP_MS));
    if (twin) {
      unmatched.delete(twin);
      s.shown = twin.msg_id;
    } else stepLines.push(agentLine(s.shown ?? `agent:ledger-${s.seq}`, s.text, s.at));
  }

  // replies only of turns the owner spoke in: what a step's own turn answers is what its step lines say
  const ownerTurns = new Set(said.map((s) => s.turn).filter(Boolean));
  const echoes = new Set<ChatLine>();
  for (const r of rows) {
    if (r.is !== "reply" || !ownerTurns.has(r.turn)) continue;
    // a talk turn's answer is also said as a step line, with what still waits under it (runner/run.ts #talkReply): that one is shown
    const head = plainWords(r.text).slice(0, 150);
    const echo = stepLines.find((l) => !echoes.has(l) && near(l.at, r.at, ECHO_MS) && plainWords(l.text).startsWith(head));
    if (echo) echoes.add(echo);
    else out.push(agentLine(`agent:reply-${r.seq}`, r.text, r.at));
  }
  // a line this page keeps (the approve / deny words) can still be in memory too, under the same id
  const kept = new Set(out.map((l) => l.msg_id));
  return [...out, ...stepLines.filter((l) => !kept.has(l.msg_id))];
}

/** R196: the Talk to entry of this machine's own chat on a minion page (kind "overlord" of D18's shape: the chat with no mission). */
export const MACHINE_CHAT_NAME = "This machine";
/** The same words as assist.ts UNNAMED_MISSION (not imported: assist.ts is the overlord's whole chat module). */
const UNNAMED_MISSION = "Unnamed mission";

export interface MinionUi {
  flow(): Promise<MinionFlow>;
  finish(): Promise<MinionFlow>;
  reset(confirm: unknown): Promise<MinionFlow>;
  /** Routes /mission/api/* and /ops/setup/provider; true when it answered. */
  handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
}

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_UNAUTHENTICATED: 401, E_NOT_FOUND: 404, E_CONFLICT: 409, E_UNAVAILABLE: 503 };

function err(code: string, message: string): CoreError {
  return new CoreError({ code, message });
}

function readJsonFile(file: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > 64 * 1024) throw err("E_BAD_REQUEST", "request body too large");
    chunks.push(b);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw err("E_BAD_REQUEST", "JSON body must be an object");
}

// R38: the minion page shows the Terminal panel (this machine's agent tool calls). minion_pages.ts, minion-operate.html and
// minion-operate.mjs are not this card's files, so the UI module serves terminal.mjs/css, a mount shim, and the page
// itself with the panel slot and the shim injected (same trick as the context meter module below).
const STATIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../static");
const MINION_TERMINAL_SHIM = `import { mountTerminal } from "./terminal.mjs";
const slot = document.getElementById("terminal-slot");
if (slot) mountTerminal(slot, { apiBase: "/mission/api", callsOnly: true, stopRoute: null });
`;
const TERMINAL_PANEL = `<section id="terminal-panel" class="card panel terminal-panel" aria-label="Terminal"><div id="terminal-slot" class="terminal-slot"></div></section>`;

/** minion-operate.html with the Terminal panel after the last panel of <main> and the shim before </body>. */
export function minionOperateHtml(html: string): string {
  if (html.includes('id="terminal-slot"')) return html;
  const withPanel = html.includes("</main>") ? html.replace("</main>", `${TERMINAL_PANEL}\n    </main>`) : html;
  const shim = `<script type="module" src="./minion-terminal.mjs"></script>`;
  return withPanel.includes("</body>") ? withPanel.replace("</body>", `    ${shim}\n  </body>`) : withPanel + shim;
}

export function createMinionUi(deps: MinionUiDeps): MinionUi {
  const staticDir = deps.staticDir ?? STATIC_DIR;
  const voice = deps.voice ?? createVoiceServer();
  const now = deps.now ?? (() => new Date());
  /** R109: messages of this page being answered right now (GET /mission/api/assist says `working` while it is above 0). */
  let asking = 0;
  // D101: New chat. Approvals asked before it are not part of the new chat: an answered one never comes back, one still waiting stays.
  let chatSince = "";
  let chatSession = "minion-page";
  const login = deps.login ?? (() => {
    try {
      return os.userInfo().username;
    } catch {
      return "";
    }
  });
  const welcomeFile = path.join(deps.stateDir, "welcome.json");
  const joinFile = path.join(deps.stateDir, "minion-join.json");
  const welcome = deps.welcome ?? createWelcome({
    stateDir: deps.stateDir,
    configDir: deps.configDir,
    now,
    ...(deps.models?.info ? { modelInfo: (provider, model) => deps.models!.info!(provider, model) } : {}),
    ...(deps.agents ? { agents: deps.agents } : {}),
  });

  // R83: "Clear finished" on the task list. Kept in this node's own state: a "cleared before" time and the ids of the tasks that
  // were still running or waiting at that moment (they show even when they finish later). The ledger is never touched.
  const clearedFile = path.join(deps.stateDir, "minion-tasks-cleared.json");
  const FINISHED: ReadonlySet<string> = new Set(["done", "blocked"]);
  const readCleared = (): { before: number; keep: Set<string> } => {
    const r = readJsonFile(clearedFile);
    const before = typeof r?.cleared_before === "string" ? Date.parse(r.cleared_before) : NaN;
    const keep = new Set(Array.isArray(r?.keep) ? (r!.keep as unknown[]).filter((x): x is string => typeof x === "string") : []);
    return { before: Number.isFinite(before) ? before : 0, keep };
  };
  const isHidden = (t: MinionTask, c: { before: number; keep: Set<string> }): boolean => {
    if (!FINISHED.has(t.state) || c.keep.has(t.task_id) || c.before === 0) return false;
    const at = t.assigned_at ? Date.parse(t.assigned_at) : NaN;
    return !Number.isFinite(at) || at < c.before;
  };
  const visibleTasks = async (): Promise<MinionTask[]> => {
    const all = deps.tasks ? await deps.tasks() : [];
    const c = readCleared();
    return c.before === 0 ? all : all.filter((t) => !isHidden(t, c));
  };
  // ---- R196: the missions this machine got work for, and each one's chat ----
  const readMission = deps.missionLedger ? missionSessionReader(deps.missionLedger) : undefined;
  // New chat in a mission chat only hides what is there: the time per mission, kept in this node's state. The session goes on.
  const hiddenFile = path.join(deps.stateDir, "minion-mission-chats.json");
  const hiddenBefore = (mission: string): string => str(readJsonFile(hiddenFile)?.[mission]);
  const missionChatId = (mission: string, hidden: string): string => `minion-mission-${mission}${hidden ? `-${Date.parse(hidden)}` : ""}`;
  const missionWork = async (): Promise<WorkTask[]> => {
    if (!deps.missionWork) return [];
    try {
      return [...(await deps.missionWork())];
    } catch {
      return [];
    }
  };
  /** The open missions (not done): each gets a chat; a finished one leaves the list and its lines go back to this machine's chat. */
  const openMissions = async (): Promise<Array<{ mission_id: string; name: string; state: string; waiting: boolean }>> => {
    const ra = deps.runApprovals ?? nodeRunApprovals;
    return missionsOf(await missionWork())
      .filter((m) => m.state !== "done")
      .map((m) => ({ mission_id: m.mission_id, name: (m.name ?? "").trim() || UNNAMED_MISSION, state: m.state, waiting: ra.pending(m.mission_id).length > 0 }));
  };
  /** The mission of an approval message: its own field, else the run approval it shows. */
  const approvalMission = (x: { approval?: object }): string | undefined => {
    const a = x.approval as { mission_id?: unknown; request_id?: unknown } | undefined;
    if (typeof a?.mission_id === "string" && a.mission_id) return a.mission_id;
    return typeof a?.request_id === "string" ? (deps.runApprovals ?? nodeRunApprovals).get(a.request_id)?.mission_id : undefined;
  };
  const isLive = (at: string | undefined): boolean => {
    const t = at ? Date.parse(at) : NaN;
    return Number.isFinite(t) && now().getTime() - t < 150_000;
  };
  /** GET /mission/api/assist?mission_id=: that mission's session (R205-C), its step lines and its approvals, nothing else. */
  const missionChat = async (mission: string): Promise<Record<string, unknown>> => {
    const cut = hiddenBefore(mission);
    const kept = readMission ? await readMission(mission) : { rows: [], steps: [] };
    const ra = deps.runApprovals ?? nodeRunApprovals;
    const keep = (x: ChatMessage): boolean => !x.approval || (x.approval as { state?: string }).state === "pending" || x.at >= cut;
    const hist = (deps.chat?.history() ?? []).filter((x) => x.approval && approvalMission(x) === mission && keep(x));
    const seen = new Set(hist.map((x) => (x.approval as { request_id?: string }).request_id));
    const runs = ra.list(mission).filter((r) => !seen.has(r.id)).map(runApprovalMessage).filter(keep);
    const feed = (deps.missionFeed?.() ?? deps.workLines?.() ?? []).filter((l) => l.mission_id === mission);
    const lines = missionLines(kept.rows, kept.steps, feed).filter((l) => l.at > cut).sort(byTime).slice(-SHOWN_LINES);
    const messages = [...hist, ...runs, ...lines].sort(byTime);
    const live = isLive(lines.filter((l) => l.mission_line).at(-1)?.at);
    return { messages, session_id: missionChatId(mission, cut), ...(live ? { live: true } : {}) };
  };
  /**
   * POST /mission/api/assist with mission_id: the words go to that mission's agent here (this machine's runner steer): through its
   * running task, else (R205-B) its latest one, and the agent answers in the mission's chat. A mission this machine never had: 404.
   */
  const steerMission = async (mission: string, text: string): Promise<{ msg_id: string; say: string; patch: null }> => {
    const mine = (await missionWork()).filter((t) => t.mission_id === mission);
    if (mine.length === 0) throw err("E_NOT_FOUND", "This machine has had no work for that mission, so nothing was sent.");
    const newest = [...mine].sort((a, b) => String(b.assigned_at ?? "").localeCompare(String(a.assigned_at ?? "")));
    const running = newest.find((t) => t.state === "running");
    // none running: the latest task that started here; one still queued only when there is no other (the runner keeps the words for it)
    const run = running ?? newest.find((t) => t.state !== "queued") ?? newest[0]!;
    if (!deps.steer) throw err("E_UNAVAILABLE", "This machine cannot pass words to a mission's agent yet.");
    const at = now().toISOString(); // the owner's line comes before what the runner says back
    const by = `human:${deps.login?.() ?? "owner"}`;
    const got = await deps.steer({ task_id: run.task_id, text, by });
    // "kept": the runner has not received that task. A queued one takes the words when it starts; any other never will.
    if (got === "kept" && !running && run.state !== "queued") throw err("E_UNAVAILABLE", "That mission's task never started on this machine, so there is no agent to answer.");
    const title = (run.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || "the task";
    const say = running ? `Sent to "${title}" on this machine.` : got === "kept" ? `Kept for "${title}": its agent gets your words when it starts.` : "Sent to this mission's agent on this machine. Its answer shows here.";
    const id = randomUUID();
    try {
      await deps.missionLedger?.append([missionChatRecord(mission, { id, at, text, say, by })]);
    } catch (e) {
      // the words have reached the agent; only this page's copy of them is lost
      console.warn(`minion page: the words in mission ${mission}'s chat were not saved: ${(e as Error).message}`);
    }
    return { msg_id: `ma-${id}`, say, patch: null };
  };

  const audit = async (kind: string, payload: Record<string, unknown>): Promise<void> => {
    if (deps.audit) return void (await deps.audit(kind, payload));
    fs.mkdirSync(deps.stateDir, { recursive: true });
    fs.appendFileSync(path.join(deps.stateDir, "minion-audit.jsonl"), JSON.stringify({ kind, ...payload, by: "owner", at: now().toISOString() }) + "\n", { mode: 0o600 });
  };
  const clearFinished = async (): Promise<{ cleared: number }> => {
    const all = deps.tasks ? await deps.tasks() : [];
    const c = readCleared();
    const at = now();
    const cleared = all.filter((t) => FINISHED.has(t.state) && !isHidden(t, c)).length;
    // Tasks still working at this moment stay visible for good, also after they finish.
    const keep = new Set<string>(all.filter((t) => !FINISHED.has(t.state)).map((t) => t.task_id));
    atomicWriteJsonSync(clearedFile, { cleared_before: at.toISOString(), keep: [...keep] }, { newline: true });
    if (cleared > 0) await audit("minion_tasks_cleared", { count: cleared });
    return { cleared };
  };

  const readRecord = (): Partial<SetupRecord> | null => readJsonFile(welcomeFile) as Partial<SetupRecord> | null;
  const welcomeDone = (r: Partial<SetupRecord> | null): boolean => typeof r?.name === "string" && r.name.trim() !== "";
  const readLine = (): string => {
    const r = readJsonFile(joinFile);
    return typeof r?.line === "string" ? r.line : "";
  };

  const joinView = async (): Promise<JoinView> => {
    let info: JoinInfo = { state: "none" };
    try {
      info = await deps.join();
    } catch {
      /* core not reachable: the pasted line, if any, still counts as pending */
    }
    const line = readLine();
    if (info.state === "none" && line) info = { ...info, state: "pending" };
    return { ...info, ...(line ? { line } : {}) };
  };

  const flow = async (): Promise<MinionFlow> => {
    const rec = readRecord();
    const done = welcomeDone(rec);
    const complete = done && rec?.setup_complete === true;
    const jv = await joinView();
    const join: JoinInfo = { state: jv.state, ...(jv.overlord ? { overlord: jv.overlord } : {}) };
    // Once setup is complete the step is ALWAYS operate: an offline overlord never sends the owner back into setup.
    // Before that, the Finish button lives on the join page, so the step after Welcome stays join until Finish.
    const step: MinionFlowStep = complete ? "operate" : !done ? "welcome" : "join";
    return {
      login: login(),
      role: "minion",
      step,
      setup_complete: complete,
      welcome_done: done,
      mission_id: null,
      team: { size: 0, joined: 0 },
      machines_online: join.state === "joined" ? 1 : 0,
      join,
    };
  };

  /** Writes welcome.json again with the setup fields (the Welcome save rewrites the file without them). */
  const mergeRecord = (extra: Partial<SetupRecord>): void => {
    const cur = readJsonFile(welcomeFile);
    if (!cur) return;
    atomicWriteJsonSync(welcomeFile, { ...cur, ...extra }, { newline: true });
  };

  const finish = async (): Promise<MinionFlow> => {
    const rec = readRecord();
    if (!welcomeDone(rec)) throw err("E_CONFLICT", "finish the Welcome step first");
    const jv = await joinView();
    if (jv.state !== "joined") throw err("E_CONFLICT", "join the overlord first");
    if (rec?.setup_complete !== true) mergeRecord({ setup_complete: true, completed_at: now().toISOString(), role: "minion" });
    return flow();
  };

  const reset = async (confirm: unknown): Promise<MinionFlow> => {
    if (confirm !== "reset") throw err("E_BAD_REQUEST", 'send {"confirm":"reset"} to start setup again');
    // Clears setup_complete and the welcome record; the join (core state and the pasted line) stays.
    fs.rmSync(welcomeFile, { force: true });
    return flow();
  };

  const saveWelcome = async (body: Record<string, unknown>, by: string) => {
    const prior = readRecord();
    const out = await welcome.save({ name: String(body.name ?? ""), provider: String(body.provider ?? ""), model: String(body.model ?? ""), by });
    mergeRecord({
      role: "minion",
      setup_complete: prior?.setup_complete === true,
      completed_at: typeof prior?.completed_at === "string" ? prior.completed_at : "",
    });
    return out;
  };

  const saveJoinLine = (body: Record<string, unknown>): void => {
    const line = typeof body.line === "string" ? body.line.trim() : "";
    if (!line) throw err("E_BAD_REQUEST", "paste the join line from the overlord's Team page");
    if (line.length > 2000 || /[\r\n\0]/.test(line)) throw err("E_BAD_REQUEST", "the join line is one line of at most 2000 characters");
    atomicWriteJsonSync(joinFile, { line, at: now().toISOString() }, { newline: true, mode: 0o600 });
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    const m = req.method ?? "GET";
    // D5: the meter line's module, served here because the page whitelist of minion_pages.ts is not this card's file
    // D52d: this and the files below go through the shared sender (ETag + 304, gzip, Cache-Control: no-cache), not no-store.
    if ((p === "/mission/static/context-meter.mjs" || p === "/mission/context-meter.mjs") && (m === "GET" || m === "HEAD")) {
      if (!sendStaticFile(req, res, path.join(staticDir, "context-meter.mjs"), "text/javascript; charset=utf-8")) json(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
      return true;
    }
    if ((m === "GET" || m === "HEAD") && /^\/mission\/static\/(terminal\.mjs|terminal\.css|minion-terminal\.mjs|operate\.html|minion-operate\.html|voice\.mjs|voice-player\.mjs|voice\.css)$/.test(p)) {
      const name = p.slice("/mission/static/".length);
      // the Operation page stays behind setup: before setup_complete the page server redirects to the current step
      if (name.endsWith(".html") && !(await flow()).setup_complete) return false;
      const type = name.endsWith(".css") ? "text/css; charset=utf-8" : name.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript; charset=utf-8";
      let sent = true;
      if (name === "minion-terminal.mjs") sendStaticText(req, res, name, MINION_TERMINAL_SHIM, type, { minGzipBytes: 0 });
      else if (name.endsWith(".html")) sent = sendStaticFile(req, res, path.join(staticDir, "minion-operate.html"), type, { transform: minionOperateHtml, variant: "minion-operate" });
      else sent = sendStaticFile(req, res, path.join(staticDir, name), type);
      if (!sent) json(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
      return true;
    }
    // R77: GET /mission/api/voice/status and /mission/api/voice/assets/<name> (the page's Host and Origin were checked by minion_pages.ts)
    if (p === "/mission/api/voice/status" || p.startsWith("/mission/api/voice/assets/")) return voice.http(req, res);
    if (!p.startsWith("/mission/api/") && p !== "/ops/setup/provider") return false;
    try {
      const by = `human:${login()}`;
      if (p === "/mission/api/flow" && m === "GET") return json(res, 200, await flow()), true;
      if (p === "/mission/api/flow/finish" && m === "POST") return json(res, 200, await finish()), true;
      if (p === "/mission/api/flow/reset" && m === "POST") return json(res, 200, await reset((await readBody(req)).confirm)), true;
      if (p === "/mission/api/welcome" && m === "GET") {
        const w = await welcome.get();
        const isolation = deps.isolation ? await deps.isolation.get().catch(() => undefined) : undefined;
        const nous = deps.nous ? await deps.nous().catch(() => undefined) : undefined;
        return json(res, 200, { ...w, ...(isolation ? { isolation } : {}), ...(nous ? { nous } : {}) }), true;
      }
      if (p === "/mission/api/welcome" && m === "PUT") return json(res, 200, await saveWelcome(await readBody(req), by)), true;
      if (p === "/mission/api/welcome/isolation" && m === "PUT") {
        if (!deps.isolation) throw err("E_NOT_FOUND", "isolation setting is not available on this node");
        const b = await readBody(req);
        return json(res, 200, await deps.isolation.set(String(b.mode ?? ""), by)), true;
      }
      if (p === "/mission/api/welcome/models" && m === "GET") {
        if (!deps.models) throw err("E_NOT_FOUND", "no model list on this node");
        const u = new URL(req.url ?? "/", "http://x");
        const refresh = u.searchParams.get("refresh") === "1";
        const provider = u.searchParams.get("provider") ?? "";
        const catalog = await deps.models.list(provider, { refresh });
        if (welcome.reconcileLiveModels && catalog && typeof catalog === "object") {
          try {
            await welcome.reconcileLiveModels(
              provider,
              catalog as { source?: string; models?: Array<{ id: string; label?: string; context_window?: number; max_output?: number }> },
            );
          } catch {
            /* reconciliation is best effort; serving the list stays primary */
          }
        }
        return json(res, 200, catalog), true;
      }
      if (p === "/mission/api/join" && m === "GET") return json(res, 200, await joinView()), true;
      if (p === "/mission/api/join" && m === "POST") {
        saveJoinLine(await readBody(req));
        return json(res, 200, await joinView()), true;
      }
      if (p === "/mission/api/context") {
        if (m !== "GET") throw err("E_BAD_REQUEST", "method not allowed");
        const key = new URL(req.url ?? "/", "http://x").searchParams.get("mission")?.trim() ?? "";
        const u = await (deps.contextMeter ?? nodeContextMeter()).usage(key || "minion");
        if (!u) throw err("E_NOT_FOUND", "no agent session on this machine yet");
        return json(res, 200, { used: u.used, budget: u.budget, window: u.window, model: u.model }), true;
      }
      if (p === "/mission/api/minion/canvas") {
        if (m === "POST") {
          const b = await readBody(req);
          if (typeof b.key !== "string" || b.key.length > 600) throw err("E_BAD_REQUEST", "key must be a string");
          minionCanvas.setMain(b.key);
        } else if (m !== "GET") throw err("E_BAD_REQUEST", "method not allowed");
        return json(res, 200, minionCanvas.get()), true;
      }
      // R73: the mode is chosen on the overlord; this page only SHOWS it (read-only, no POST), plus the Apprentice approvals.
      if (p === "/mission/api/minion/mode" && m === "GET") {
        const cur = (deps.runApprovals ?? nodeRunApprovals).currentMode();
        const rules = cur ? MODE_RULES[cur.mode as Mode] : undefined;
        return json(res, 200, rules ? { mode: cur!.mode, label: rules.label, mission_id: cur!.mission_id, rule: rules.minion, run_approval: rules.run_approval } : { mode: null, label: "", rule: "No mission has set a mode on this machine yet.", run_approval: false }), true;
      }
      if (p === "/mission/api/minion/run-approvals" && m === "GET") {
        return json(res, 200, { approvals: (deps.runApprovals ?? nodeRunApprovals).list() }), true;
      }
      const runDecide = /^\/mission\/api\/minion\/run-approvals\/([^/]+)$/.exec(p);
      if (runDecide && m === "POST") {
        const decision = (await readBody(req)).decision;
        if (decision !== "approve" && decision !== "deny") throw err("E_BAD_REQUEST", "decision must be approve or deny");
        const id = decodeURIComponent(runDecide[1]!);
        const ra = deps.runApprovals ?? nodeRunApprovals;
        if (!ra.decide(id, decision, deps.login?.() ?? "owner")) throw err("E_CONFLICT", "That approval is not waiting any more.");
        return json(res, 200, { ok: true, approval: ra.get(id) }), true;
      }
      if (p === "/mission/api/minion/tasks" && m === "GET") {
        return json(res, 200, { tasks: await visibleTasks() }), true;
      }
      // R196: the open missions this machine got work for (each has its own chat on this page)
      if (p === "/mission/api/minion/missions" && m === "GET") {
        return json(res, 200, { missions: await openMissions() }), true;
      }
      // R196: Talk to in D18's shape: this machine's own chat (kind overlord: the chat with no mission), then one entry per open mission
      if (p === "/mission/api/assist/talk" && m === "GET") {
        const talk: TalkEntry[] = [
          { kind: "overlord", name: MACHINE_CHAT_NAME },
          ...(await openMissions()).map((x): TalkEntry => ({ kind: "mission", name: x.name, mission_id: x.mission_id, state: x.state, ...(x.waiting ? { waiting: true } : {}) })),
        ];
        return json(res, 200, { talk, targets: [], offline: [] }), true;
      }
      if (p === "/mission/api/minion/tasks/clear") {
        if (m !== "POST") throw err("E_BAD_REQUEST", "method not allowed");
        return json(res, 200, await clearFinished()), true;
      }
      if (p === "/mission/api/terminal/calls" && m === "GET") {
        if (!deps.toolFeed) throw err("E_NOT_FOUND", "no tool-call feed on this node");
        await deps.toolFeed.refresh().catch(() => false);
        const q = new URL(req.url ?? "/", "http://x").searchParams;
        const lite = q.get("lite") === "1" || q.get("lite") === "true";
        return json(res, 200, { calls: deps.toolFeed.list({ mission: q.get("mission") || undefined, node: q.get("node") || undefined, after: q.get("after") || undefined, lite }) }), true;
      }
      const callOne = /^\/mission\/api\/terminal\/calls\/([^/]+)$/.exec(p);
      if (callOne && m === "GET") {
        if (!deps.toolFeed) throw err("E_NOT_FOUND", "no tool-call feed on this node");
        await deps.toolFeed.refresh().catch(() => false);
        const call = deps.toolFeed.get(decodeURIComponent(callOne[1]!));
        if (!call) throw err("E_NOT_FOUND", "no such tool call");
        const q = new URL(req.url ?? "/", "http://x").searchParams;
        const lite = q.get("lite") === "1" || q.get("lite") === "true";
        if (lite) {
          const { result: _result, ...rest } = call;
          return json(res, 200, { call: rest }), true;
        }
        return json(res, 200, { call }), true;
      }
      const callDecide = /^\/mission\/api\/terminal\/calls\/([^/]+)\/decide$/.exec(p);
      if (callDecide && m === "POST") {
        if (!deps.toolFeed) throw err("E_NOT_FOUND", "no tool-call feed on this node");
        return json(res, 200, await deps.toolFeed.decide(decodeURIComponent(callDecide[1]!), (await readBody(req)).decision as "approve" | "deny")), true;
      }
      // R80: the Apprentice run approvals and the Learn API approval are Agent Chat messages (Approve / Deny inside), not a panel.
      // Ones the chat history already lists (it merges the node's ChatApprovals) are not listed twice.
      if (p === "/mission/api/assist" && m === "GET") {
        const asked = new URL(req.url ?? "/", "http://x").searchParams.get("mission_id")?.trim() ?? "";
        if (asked) return json(res, 200, await missionChat(asked)), true;
        // R194 + R196: a mission that has its own chat here keeps its lines and approvals there, never in this machine's own chat
        const own = deps.missionWork ? new Set((await openMissions()).map((x) => x.mission_id)) : new Set<string>();
        const notMission = (x: ChatMessage): boolean => !x.approval || own.size === 0 || !own.has(approvalMission(x) ?? "");
        // D101: an approval from before New chat shows only while it still waits; the history and the run approvals alike
        const current = (x: ChatMessage): boolean => !x.approval || (x.approval as { state?: string }).state === "pending" || x.at >= chatSince;
        const have = (deps.chat?.history() ?? []).filter((x) => current(x) && notMission(x));
        const seen = new Set(have.map((x) => x.msg_id));
        const runs = (deps.runApprovals ?? nodeRunApprovals).list().filter((r) => !own.has(r.mission_id)).map(runApprovalMessage).filter((x) => !seen.has(x.msg_id) && current(x));
        // R109: `working` makes the shared Agent Chat panel draw its "Thinking…" line (a message of this page, or of another window, is being answered)
        const working = asking > 0 || deps.chat?.working?.() === true;
        const session_id = deps.chat?.session?.() ?? chatSession;
        // R124: the live step lines ride on this poll (no route of their own)
        const liveSteps = working ? deps.chat?.steps?.() ?? [] : [];
        // R165: what the runner says about this machine's tasks (a step starts, the skill or command it ran, what came of it), as chat lines;
        // after New chat only the lines from then on, and "live" while the newest is recent so the panel asks again soon
        const taskLines = (deps.workLines?.() ?? []).filter((l) => l.at > chatSince && !seen.has(`agent:${l.id}`) && !(l.mission_id && own.has(l.mission_id)));
        const lineMsgs = taskLines.map((l) => ({ msg_id: `agent:${l.id}`, role: "agent" as const, text: l.text, patch: null, at: l.at, mission_line: true }));
        const newest = taskLines.length ? Date.parse(taskLines[taskLines.length - 1]!.at) : NaN;
        const live = Number.isFinite(newest) && now().getTime() - newest < 150_000;
        const all0 = runs.length === 0 && lineMsgs.length === 0 ? have : [...have, ...runs, ...lineMsgs].sort((a, b) => a.at.localeCompare(b.at));
        return json(res, 200, { messages: all0, ...(live ? { live: true } : {}), session_id, ...(working ? { working: true } : {}), ...(liveSteps.length ? { steps: liveSteps } : {}) }), true;
      }
      // R80: Approve / Deny of a run approval message (a page without agent control; with it, minion_pages answers this route first).
      if (p === "/mission/api/assist/approval" && m === "POST") {
        const b = await readBody(req);
        const id = typeof b.request_id === "string" ? b.request_id : "";
        if (b.decision !== "approve" && b.decision !== "deny") throw err("E_BAD_REQUEST", "decision must be approve or deny");
        const ra = deps.runApprovals ?? nodeRunApprovals;
        const row = ra.get(id);
        if (!row) throw err("E_NOT_FOUND", "no such approval in this chat");
        if (row.state !== "pending" || !ra.decide(id, b.decision, login())) throw err("E_CONFLICT", `this approval is already ${row.state}`);
        const done = ra.get(id)!;
        return json(res, 200, { request_id: id, state: done.state, ...(done.decided_by ? { decided_by: done.decided_by } : {}), ...(done.decided_at ? { decided_at: done.decided_at } : {}) }), true;
      }
      if (p === "/mission/api/assist/new" && m === "POST") {
        // R196: New chat in a mission chat starts that chat empty; R205-C: it only hides the older lines, the mission's session goes on
        const nb = await readBody(req);
        const nm = typeof nb.mission_id === "string" ? nb.mission_id.trim() : "";
        if (nm) {
          const at = now().toISOString();
          atomicWriteJsonSync(hiddenFile, { ...readJsonFile(hiddenFile), [nm]: at }, { newline: true });
          return json(res, 200, { session_id: missionChatId(nm, at) }), true;
        }
        if (!deps.chat?.reset) throw err("E_NOT_FOUND", "New chat is not supported on this page.");
        chatSession = deps.chat.reset();
        chatSince = now().toISOString();
        return json(res, 200, { session_id: chatSession }), true;
      }
      // R123: /stop, /steer and /btw of Agent Chat (the page and the add-on's side panel). Their own request, answered at once.
      if (p === "/mission/api/assist/command" && m === "POST") {
        const b = await readBody(req);
        const name = b.command;
        if (name !== "stop" && name !== "steer" && name !== "btw") throw err("E_BAD_REQUEST", "command must be stop, steer or btw");
        if (!deps.chat?.command) throw err("E_UNAVAILABLE", "Chat commands are not available on this page yet.");
        if (name === "stop") {
          // every open run approval of this page closes as stopped (the chat's own approvals close inside chat.command)
          const ra = deps.runApprovals ?? nodeRunApprovals;
          for (const r of ra.pending()) ra.cancelTask(r.task_id);
        }
        const out = await deps.chat.command(name, typeof b.text === "string" ? b.text : "", login().replace(/^human:/, ""));
        return json(res, 200, { ...out, msg_id: out.msg_id ?? `m-${Date.now()}` }), true;
      }
      if (p === "/mission/api/assist" && m === "POST") {
        const body = await readBody(req);
        const text = String(body.text ?? "").trim();
        if (!text) throw err("E_BAD_REQUEST", "text is required");
        // R196: words typed in a mission chat steer that mission's running task on this machine (never this machine's own agent chat)
        const toMission = typeof body.mission_id === "string" ? body.mission_id.trim() : "";
        if (toMission && deps.missionWork) return json(res, 200, await steerMission(toMission, text)), true;
        if (!deps.chat) throw err("E_UNAVAILABLE", "No agent is running on this machine yet.");
        asking++;
        let say: string;
        try {
          say = await deps.chat.ask(text);
        } finally {
          asking--;
        }
        // D85: return the history row's msg_id so the panel's poll matches the POST reply instead of adding it twice.
        const hist = deps.chat.history();
        let msgId = `m-${Date.now()}`;
        let steps: ChatStep[] = [];
        for (let i = hist.length - 1; i >= 0; i--) {
          const row = hist[i]!;
          if (row.role === "agent" && row.text === say && !row.approval) {
            msgId = row.msg_id;
            steps = row.steps ?? [];
            break;
          }
        }
        return json(res, 200, { msg_id: msgId, say, patch: null, ...(steps.length ? { steps } : {}) }), true;
      }
      if (p === "/ops/setup/provider" && m === "GET") {
        const reqProvider = new URL(req.url ?? "/", "http://x").searchParams.get("provider")?.trim() ?? "";
        const provider = reqProvider || (await welcome.get().catch(() => ({ provider: "" }))).provider || "";
        if (deps.providerSetup) return json(res, 200, await deps.providerSetup.get(provider)), true;
        return json(res, 200, { provider, key_set: false }), true;
      }
      if (p === "/ops/setup/provider" && m === "POST") {
        const b = await readBody(req);
        if (deps.providerSetup) {
          const out = await deps.providerSetup.post(b);
          return json(res, 200, { ok: Boolean(out.ok), key_set: Boolean(out.key_set) }), true;
        }
        if (typeof b.key === "string" && b.key.trim() !== "") throw err("E_UNAVAILABLE", "The AI key cannot be stored without a core connection.");
        return json(res, 200, { ok: true, key_set: false }), true;
      }
      json(res, 404, { error: { code: "E_NOT_FOUND", message: "not found" } });
      return true;
    } catch (e) {
      const code = (e as { code?: string }).code ?? "E_INTERNAL";
      json(res, STATUS[code] ?? 500, { error: { code, message: (e as Error).message } });
      return true;
    }
  };

  return { flow, finish, reset, handle };
}
