// Destructive chat words (docs/ux/v112/r198-spec.md section 3, section 6 findings 2.4 and 2.5; inventory in
// docs/design/2026-12-11-r198-chat-words.md), matched by a FIXED GRAMMAR in code, never by a model:
//   archive, clean up, delete, delete archived, restore mission, restart agents, remove machine.
// A match never acts. It answers a confirm card in the chat it was typed in, naming the exact target and its run count; only a click
// on the card's red button (POST /mission/api/assist/action, api.ts) acts. A typed "yes" is ordinary chat and never decides a card.
// A sentence the grammar half-reads (unknown name, two missions with one name, a running mission) gets one plain line and never acts.
// Stop is not here: it acts at once (api.ts STOP_WORD).
import { chatHintsReply } from "./chat_hints.ts";
//
// Source: the pending-confirm store is ported from Hermes Agent approval/slash_confirm.py (MIT, Nous Research): one pending confirm
// per chat, a newer one supersedes the older, it is popped BEFORE its action runs so a double click cannot run it twice, and a stale
// one is refused. Changed here: no typed answer resolves it (Hermes' text adapters accept /approve; the owner rule here is a click),
// the action is fixed by the card (not a handler closure), and the limit is the chat approvals' own (APPROVAL_LIMIT_MS, 15 minutes).
// The mission lookup (exact name or id, never a "contains" guess for a destructive act) follows aux-node/src/missions.ts
// handleRerunRequests.
//
// The words for everything else the buttons did (open / close app, start /
// stop learn, memory search, new chat, steps on / off, show plan / audit / findings / rules, per-minion mode, terminal filter / machine /
// command, clear finished / show older tasks, full screen and see-through). pageActionOf reads them with the same kind of fixed
// rules (no model; the model only gets words no rule reads). None of them removes anything, so none needs a confirm card here: the reply
// carries {page_action, args} and the one dispatcher in static/chat-cards.mjs runs it through the page's own control (the same checks and
// approvals as the button; mode toward fewer checks asks first there). The panel keeps only msg_id and say of the POST answer
// (assist-panel.mjs insertAnswer) and never updates a known line on a poll, so the action, and a1's confirm card, also ride in the
// reply's msg_id (replyId / replyIdPayload). Grammar shape reused from this file's chatActionOf (polite head/tail, word cap, negation guard).
import { APPROVAL_LIMIT_MS } from "./approvals.ts";

export type ChatActionVerb = "archive" | "cleanup" | "delete" | "delete_archived" | "restore" | "restart_agents" | "remove_machine";

/**
 * What the grammar read. `target`: "this" (the mission of the chat it was typed in) or the name as typed. `sure`: the words name what
 * they are about (the word "mission", "archived", "agents", "machine"): such words never go to a model. An unsure one ("delete notes.txt")
 * is ours only when its name is a known mission.
 */
export interface ChatActionWords {
  verb: ChatActionVerb;
  target?: string;
  machine?: string;
  older_than_days?: number;
  sure: boolean;
}

/** Longer than this is a message to the agent, not a command. */
const MAX_WORDS = 8;
/** A question or a negation is never a command: "don't delete changi", "why did it archive?", "should I delete it?". */
const NEVER = /\b(?:don'?t|do\s+not|never|not|no|why|what|how|when|should|whether|if)\b/i;
const POLITE_HEAD = /^(?:(?:hey\s+)?kheira[,:]?\s+)?(?:(?:please|pls|kindly|can\s+you|could\s+you|would\s+you)\s+)*/i;
const POLITE_TAIL = /\s+(?:please|now|for\s+me)$/i;

const VERB: Record<string, "archive" | "delete" | "restore"> = { archive: "archive", delete: "delete", remove: "delete", restore: "restore", unarchive: "restore", "bring back": "restore" };
const DAYS: Record<string, number> = { day: 1, week: 7, month: 30 };

/** The destructive words in a chat message, or undefined when it is anything else. */
export function chatActionOf(text: unknown): ChatActionWords | undefined {
  if (typeof text !== "string") return undefined;
  let t = text.trim().replace(/\s+/g, " ");
  if (!t || t.length > 160 || NEVER.test(t)) return undefined;
  t = t.replace(/[.!?]+$/, "").trim().replace(POLITE_HEAD, "").replace(POLITE_TAIL, "").trim();
  if (!t || t.split(" ").length > MAX_WORDS) return undefined;
  let m: RegExpExecArray | null;
  if (/^(?:delete|remove|clear|empty)\s+(?:all\s+)?(?:of\s+)?(?:the\s+|my\s+)?(?:archived(?:\s+missions?)?|archive)$/i.test(t)) return { verb: "delete_archived", sure: true };
  if (/^(?:clean\s*up|tidy\s*up)\s+(?:all\s+)?(?:the\s+|my\s+)?(?:old\s+)?missions$/i.test(t)) return { verb: "cleanup", sure: true };
  if (/^archive\s+(?:all\s+)?(?:the\s+|my\s+)?(?:old|ended|finished)\s+missions$/i.test(t)) return { verb: "cleanup", sure: true };
  if ((m = /^archive\s+(?:all\s+)?(?:the\s+|my\s+)?missions\s+older\s+than\s+(a|an|one|\d+)\s+(day|week|month)s?$/i.exec(t))) {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : 1;
    return { verb: "cleanup", older_than_days: n * DAYS[m[2]!.toLowerCase()]!, sure: true };
  }
  if ((m = /^restart\s+(?:all\s+)?(?:the\s+)?(?:agents?|aux)(?:\s+on\s+(?:the\s+)?(.+))?$/i.exec(t))) {
    const on = m[1]?.trim();
    return on && !/^(?:this\s+machine|here)$/i.test(on) ? { verb: "restart_agents", machine: on, sure: true } : { verb: "restart_agents", sure: true };
  }
  if ((m = /^(?:remove|delete|forget)\s+(?:the\s+)?machine\s+(.+)$/i.exec(t)) || (m = /^(?:remove|delete)\s+(.+?)\s+from\s+(?:the\s+)?(?:team|fleet)$/i.exec(t))) {
    return { verb: "remove_machine", machine: m[1]!.trim(), sure: true };
  }
  if ((m = /^(archive|delete|remove|restore|unarchive|bring\s+back)\s+(?:this|that|the|the\s+current)\s+mission$/i.exec(t))) return { verb: VERB[norm(m[1]!)]!, target: "this", sure: true };
  if ((m = /^(archive|delete|remove|restore|unarchive|bring\s+back)\s+(?:the\s+)?mission\s+(.+)$/i.exec(t)) || (m = /^(archive|delete|remove|restore|unarchive|bring\s+back)\s+(?:the\s+)?(.+?)\s+mission$/i.exec(t))) {
    return { verb: VERB[norm(m[1]!)]!, target: unquote(m[2]!), sure: true };
  }
  if ((m = /^(archive|delete|restore|unarchive)\s+(?:the\s+)?(.+)$/i.exec(t))) return { verb: VERB[norm(m[1]!)]!, target: unquote(m[2]!), sure: false };
  return undefined;
}

function norm(v: string): string {
  return v.toLowerCase().replace(/\s+/g, " ");
}

/** What a page does for chat words (static/chat-cards.mjs runPageAction runs each one). */
export type PageAction =
  | "open_app" | "close_app" | "learn_start" | "learn_stop" | "learn_list" | "memory_search" | "new_chat" | "steps" | "show" | "hide_drawer"
  | "minion_mode" | "terminal_filter" | "terminal_machine" | "terminal_run" | "terminal_clear" | "tasks_clear" | "tasks_older"
  | "full_screen" | "see_through";

export type PageActionArgs = Record<string, string | boolean | null>;

export interface PageActionWords {
  page_action: PageAction;
  args: PageActionArgs;
  /** The plain line the chat answers at once; the page adds what came of it under it. */
  say: string;
}

/** A negation is never a command ("don't show the plan"). Questions are allowed here: "what do you remember about Changi?" */
const PAGE_NEVER = /\b(?:don'?t|do\s+not|never|not)\b/i;
const PAGE_MAX_WORDS = 12;
/** One-word desktop programs "open <word>" may start without naming a machine; any other bare word goes to the model (a mission? an app?). */
const KNOWN_PROGRAMS = new Set(["notepad", "calc", "calculator", "mspaint", "paint", "wordpad", "explorer", "cmd", "powershell", "excel", "winword", "word", "outlook", "chrome", "msedge", "edge", "firefox", "code", "notepad++"]);
/** Words that name a part of Kheira, never an app: "open the plan" is the drawer, "open memory" the memory. */
const NOT_AN_APP = new Set(["the", "a", "an", "my", "it", "this", "that", "app", "plan", "audit", "findings", "rules", "memory", "terminal", "chat", "mission", "settings", "menu", "drawer", "steps"]);
const MODE_OF: Record<string, string> = { apprentice: "advisor", advisor: "advisor", operator: "operator", supervisor: "supervisor" };
const MODE_WORD: Record<string, string> = { advisor: "Apprentice", operator: "Operator", supervisor: "Supervisor" };
const DRAWER_WORD: Record<string, string> = { plan: "plan", "mission plan": "plan", audit: "audit", "audit log": "audit", findings: "findings", rules: "rules" };
const MACHINE = "([A-Za-z0-9][\\w.-]*)";

/** "... in/inside/within/on [the] [Kheira['s]] canvas / Kheira": Kheira's own browser, not the owner's. static/open-app.mjs reads the same words. */
const IN_CANVAS = /(?:,\s*)?\s+(?:in|inside|within|on)\s+(?:the\s+)?(?:kheira(?:'s)?\s+canvas|kheira|canvas)\b(?:\s*,?\s*(?:please|not\s+(?:in\s+)?(?:a\s+)?browser\w*))?/i;
/** A web address said without http(s)://, known by its ending (so "report.pdf" is not one). */
const BARE_HOST = /^(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|ai|co|sg|gov|edu|uk)(?:[:/]\S*)?$/i;

function appOf(raw: string): string | undefined {
  const v = raw.trim();
  if (/^https?:\/\/\S+$/i.test(v)) return v;
  if (/^["'“‘].+["'”’]$/.test(v)) return unquote(v);
  if (/^[\w.+-]+$/.test(v) && !NOT_AN_APP.has(v.toLowerCase())) return v;
  return undefined;
}

/** The page words in a chat message, or undefined when it is anything else (the model answers it as before). */
export function pageActionOf(text: unknown, openApps?: readonly string[]): PageActionWords | undefined {
  if (typeof text !== "string") return undefined;
  let t = text.trim().replace(/\s+/g, " ");
  if (!t || t.length > 200 || PAGE_NEVER.test(t.replace(IN_CANVAS, ""))) return undefined;
  t = t.replace(/[.!?]+$/, "").trim().replace(POLITE_HEAD, "").replace(POLITE_TAIL, "").trim();
  if (!t || t.split(" ").length > PAGE_MAX_WORDS) return undefined;
  const r = (page_action: PageAction, args: PageActionArgs, say: string): PageActionWords => ({ page_action, args, say });
  let m: RegExpExecArray | null;

  // New chat (O45)
  if (/^(?:start\s+)?(?:a\s+)?(?:new|fresh)\s+chat$|^start\s+(?:over|again)$|^clear\s+(?:the\s+)?chat$/i.test(t)) return r("new_chat", {}, "Starting a new chat.");
  // Steps on / off (O44)
  if ((m = /^(hide|show)\s+(?:the\s+|all\s+)?steps$/i.exec(t))) return r("steps", { on: m[1]!.toLowerCase() === "show" }, m[1]!.toLowerCase() === "show" ? "Showing the steps." : "Hiding the steps.");
  if ((m = /^(?:turn\s+)?(?:the\s+)?steps\s+(on|off)$/i.exec(t)) || (m = /^turn\s+(on|off)\s+(?:the\s+)?steps$/i.exec(t))) {
    const on = m[1]!.toLowerCase() === "on";
    return r("steps", { on }, on ? "Showing the steps." : "Hiding the steps.");
  }
  // Plan & alerts drawer: plan, audit, findings, rules
  if ((m = /^(?:show|open|see)\s+(?:me\s+)?(?:the\s+)?(plan|mission\s+plan|audit(?:\s+log)?|findings|rules)(?:\s+(?:tab|list))?$/i.exec(t))) {
    const what = DRAWER_WORD[norm(m[1]!)]!;
    return r("show", { what }, `Showing the ${what}.`);
  }
  if (/^(?:hide|close)\s+(?:the\s+)?(?:plan|mission\s+plan|audit|findings|rules|drawer|plan\s*(?:&|and)\s*alerts)$/i.test(t)) return r("hide_drawer", {}, "Closing Plan & alerts.");
  // Memory: the answer is the Memory list, opened on the search
  if ((m = /^(?:what\s+)?(?:do\s+)?you\s+remember(?:\s+(?:anything\s+)?about\s+(.+))?$/i.exec(t)) || (m = /^what\s+do\s+you\s+remember(?:\s+(?:anything\s+)?about\s+(.+))?$/i.exec(t))) {
    const query = unquote(m[1] ?? "");
    return r("memory_search", { query }, query ? `Looking in my memory for "${query}".` : "Opening my memory.");
  }
  if ((m = /^(?:search|look\s+in)\s+(?:the\s+|your\s+|my\s+)?memory\s+for\s+(.+)$/i.exec(t)) || (m = /^memory\s+search\s+(.+)$/i.exec(t))) {
    const query = unquote(m[1]!);
    return r("memory_search", { query }, `Looking in my memory for "${query}".`);
  }
  if (/^(?:show|open)\s+(?:the\s+|your\s+|my\s+)?memory$/i.test(t)) return r("memory_search", { query: "" }, "Opening my memory.");
  // The learned skills list, to read it (K15): never starts a watch. "in Kheira" / "on the canvas" may follow.
  if (/^(?:(?:show|open|list|review|see|view)\s+(?:me\s+)?(?:(?:the\s+)?list\s+of\s+)?(?:(?:all|the|my)\s+)*(?:(?:learned|learnt)\s+)?skills(?:\s+list)?|list\s+of\s+(?:my\s+)?skills|(?:my\s+)?(?:learned|learnt)\s+skills)$/i.test(t.replace(IN_CANVAS, ""))) {
    return r("learn_list", {}, "Opening your learned skills.");
  }
  // Watch/Learn. Bare "stop watching" stays a chat watch job's stop word (api.ts STOP_WORD).
  if ((m = /^watch\s+me(?:\s+do)?(?:\s+(.+))?$/i.exec(t))) {
    const name = m[1] ? unquote(m[1]) : "";
    return r("learn_start", name ? { name } : {}, name ? `Watching you do "${name}".` : "Watching you now.");
  }
  if (/^(?:start\s+)?(?:watching|learning|recording)(?:\s+me)?$|^start\s+(?:watch\s*\/\s*learn|watch|learn)$/i.test(t)) return r("learn_start", {}, "Watching you now.");
  if (/^(?:stop|end|finish)\s+(?:learning|recording|watching\s+me|watch\s*\/\s*learn)$/i.test(t)) return r("learn_stop", {}, "Stopping the watch.");
  // Terminal (O39 / O43): a command only between backticks, so where it ends is never a guess; it still waits for Run
  if ((m = new RegExp(`^run\\s+(?:the\\s+command\\s+)?\`([^\`]+)\`(?:\\s+on\\s+(?:the\\s+)?${MACHINE})?$`, "i").exec(t))) {
    const command = m[1]!.trim();
    if (!command) return undefined;
    return r("terminal_run", { command, ...(m[2] ? { machine: m[2] } : {}) }, `Putting \`${command}\` in the terminal${m[2] ? ` for ${m[2]}` : ""}. It runs only after you press Run.`);
  }
  if (/^show\s+(?:only\s+)?(?:the\s+)?commands(?:\s+only)?$/i.test(t)) return r("terminal_filter", { filter: "commands" }, "Showing commands only in the terminal.");
  if (/^show\s+(?:all|every)\s+(?:the\s+)?(?:tool\s+)?calls?$/i.test(t)) return r("terminal_filter", { filter: "all" }, "Showing every tool call in the terminal.");
  if ((m = new RegExp(`^(?:show\\s+)?(?:me\\s+)?(?:the\\s+)?terminal\\s+(?:of|on|for)\\s+(?:the\\s+)?${MACHINE}$`, "i").exec(t))) return r("terminal_machine", { machine: m[1]! }, `Showing the terminal of ${m[1]}.`);
  if (/^clear\s+(?:the\s+)?terminal$/i.test(t)) return r("terminal_clear", {}, "Clearing the terminal list. The calls stay in the history.");
  // A machine's Assigned tasks (minion page)
  if (/^(?:clear|hide)\s+(?:the\s+|all\s+)?(?:finished|done|ended)(?:\s+tasks)?$/i.test(t)) return r("tasks_clear", {}, "Hiding the finished tasks.");
  if (/^show\s+(?:the\s+)?older(?:\s+tasks)?$/i.test(t)) return r("tasks_older", {}, "Showing the older tasks.");
  // Full screen and see-through
  if (/^(?:exit|leave|close|quit|turn\s+off)\s+(?:the\s+)?full\s*-?\s*screen(?:\s+mode)?$/i.test(t)) return r("full_screen", { on: false }, "Full screen off.");
  if ((m = /^(?:go\s+|turn\s+on\s+|switch\s+to\s+)?full\s*-?\s*screen(?:\s+mode)?(?:\s+(on|off))?$/i.exec(t))) {
    const on = (m[1] ?? "on").toLowerCase() === "on";
    return r("full_screen", { on }, on ? "Full screen on." : "Full screen off.");
  }
  if ((m = /^(?:make\s+(?:it|kheira|the\s+chat)\s+)?(more|less)\s+(see[\s-]?through|transparent|solid|opaque)$/i.exec(t))) {
    const clear = /see|transparent/i.test(m[2]!);
    const more = m[1]!.toLowerCase() === "more" ? clear : !clear;
    return r("see_through", { more }, more ? "More see-through." : "Less see-through.");
  }
  // Per-minion mode (O25): toward fewer checks the page asks first
  if ((m = new RegExp(`^${MACHINE}\\s+only\\s*[:,-]?\\s*(apprentice|advisor|operator|supervisor)(?:\\s+mode)?$`, "i").exec(t))
    || (m = new RegExp(`^(?:set|put|switch|make)\\s+${MACHINE}\\s+(?:to|in|into|as)\\s+(?:an?\\s+)?(apprentice|advisor|operator|supervisor)(?:\\s+mode)?$`, "i").exec(t))) {
    if (NOT_AN_APP.has(m[1]!.toLowerCase())) return undefined;
    const mode = MODE_OF[m[2]!.toLowerCase()]!;
    return r("minion_mode", { machine: m[1]!, mode }, `${m[1]} only: ${MODE_WORD[mode]}.`);
  }
  if ((m = new RegExp(`^(?:set\\s+|put\\s+)?${MACHINE}\\s+back\\s+(?:to|on)\\s+(?:the\\s+)?mission(?:'s)?\\s+mode$`, "i").exec(t))) {
    if (NOT_AN_APP.has(m[1]!.toLowerCase())) return undefined;
    return r("minion_mode", { machine: m[1]!, mode: null }, `${m[1]} back to the mission's mode.`);
  }
  // Open / close app
  // v1.3.2 oa1 (docs/v1.3.2/oa0-open-app-chat.md): words naming the Open app form itself open it with no app ("app" is in NOT_AN_APP,
  // so without this rule they fell to the model). static/chat-cards.mjs open_app with app "" only shows the form.
  if (/^open\s+(?:the\s+|an?\s+)?apps?$|^(?:open|show)\s+(?:me\s+)?(?:the\s+)?open\s+app\s+(?:panel|form)$/i.test(t)) return r("open_app", { app: "" }, "Opening the Open app form.");
  if (IN_CANVAS.test(t) && (m = new RegExp(`^open\\s+(\\S+)(?:\\s+on\\s+(?:the\\s+)?(?:machine\\s+)?${MACHINE})?$`, "i").exec(t.replace(IN_CANVAS, "")))) {
    const said = m[1]!;
    const url = /^https?:\/\//i.test(said) ? said : BARE_HOST.test(said) ? `https://${said}` : undefined;
    if (url) return r("open_app", { app: `${url} in the canvas`, ...(m[2] ? { machine: m[2] } : {}) }, `Opening ${url} in the canvas${m[2] ? ` on ${m[2]}` : ""}.`);
  }
  if (/^close(?:\s+(?:it|this|that|(?:the\s+)?app(?:\s+in\s+(?:the\s+)?canvas)?))?$/i.test(t)) return r("close_app", {}, "Closing the app in the canvas.");
  if ((m = /^close\s+(.+)$/i.exec(t))) {
    const raw = m[1]!.trim();
    const app = appOf(raw);
    if (app && !/^mission\b/i.test(raw)) {
      if (openApps && openApps.length > 0) {
        const lower = app.toLowerCase();
        const matches = openApps.filter((a) => a.toLowerCase() === lower || a.toLowerCase().includes(lower));
        if (matches.length === 1) return r("close_app", {}, "Closing the app in the canvas.");
      } else if (KNOWN_PROGRAMS.has(app.toLowerCase()) || /\.exe$/i.test(app)) {
        return r("close_app", {}, "Closing the app in the canvas.");
      }
    }
  }
  if ((m = new RegExp(`^open\\s+(.+?)\\s+on\\s+(?:the\\s+)?(?:machine\\s+)?(.+)$`, "i").exec(t))) {
    const raw = m[1]!.trim();
    const app = BARE_HOST.test(raw) ? `https://${raw}` : appOf(raw);
    const machine = m[2]!.trim();
    if (app) return r("open_app", { app, machine }, `Opening ${app} on ${machine}.`);
  }
  if ((m = /^open\s+(.+)$/i.exec(t))) {
    const raw = m[1]!.trim();
    const app = appOf(raw);
    // a bare word is ours only when it is a known program: "open Changi" may mean a mission
    if (app && (/^https?:\/\//i.test(app) || /^["'“‘]/.test(raw) || /\.exe$/i.test(app) || KNOWN_PROGRAMS.has(app.toLowerCase()))) return r("open_app", { app }, `Opening ${app}.`);
  }
  return undefined;
}

/** What a reply's msg_id carries: "act-<id>~p~<base64url {page_action,args}>" or "act-<id>~c~<base64url card>". */
export function replyId(id: string, payload?: { page_action: PageAction; args: PageActionArgs } | { confirm: ChatActionCard }): string {
  if (!payload) return `act-${id}`;
  const kind = "confirm" in payload ? "c" : "p";
  const body = "confirm" in payload ? payload.confirm : { page_action: payload.page_action, args: payload.args };
  return `act-${id}~${kind}~${Buffer.from(JSON.stringify(body), "utf8").toString("base64url")}`;
}

/** The page action or confirm card a reply id carries (chat-cards.mjs reads the same format); undefined: none, or a broken id. */
export function replyIdPayload(msgId: string): { page_action: PageAction; args: PageActionArgs } | { confirm: ChatActionCard } | undefined {
  const m = /^act-[^~]*~([pc])~([A-Za-z0-9_-]+)$/.exec(msgId);
  if (!m) return undefined;
  try {
    const body = JSON.parse(Buffer.from(m[2]!, "base64url").toString("utf8")) as Record<string, unknown>;
    if (m[1] === "c") return body && typeof body.action_id === "string" ? { confirm: body as unknown as ChatActionCard } : undefined;
    return typeof body?.page_action === "string" ? { page_action: body.page_action as PageAction, args: (body.args ?? {}) as PageActionArgs } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The answer to page words with no store behind it, for a chat route that is not api.ts (the minion page's own POST
 * /mission/api/assist in aux-node wire_ui_minion.ts): {msg_id, say, page_action, args}, or undefined for any other words.
 */
export function pageActionReply(text: unknown, newId: () => string = () => `pa_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, openApps?: readonly string[]): { msg_id: string; say: string; page_action: PageAction; args: PageActionArgs } | undefined {
  const w = pageActionOf(text, openApps);
  if (!w) return undefined;
  return { msg_id: replyId(newId(), { page_action: w.page_action, args: w.args }), say: w.say, page_action: w.page_action, args: w.args };
}
function unquote(v: string): string {
  return v.trim().replace(/^["'“‘](.*)["'”’]$/, "$1").trim();
}

/** One mission as the chat sees it. `runs`: how many times it ran; `nodes`: the machines its current run works on. */
export interface ChatActionMission {
  id: string;
  name: string;
  archived?: boolean;
  state?: string;
  runs: number;
  created_at?: string | number;
  nodes?: string[];
}

/** What the words act on. Wired by the node (setChatActionHost); a missing action answers a plain line, never a guess. */
export interface ChatActionHost {
  /** Every mission, archived ones too. */
  missions(): readonly ChatActionMission[] | Promise<readonly ChatActionMission[]>;
  machines?(): ReadonlyArray<{ node: string; name: string }> | Promise<ReadonlyArray<{ node: string; name: string }>>;
  archive?(id: string, by: string): unknown;
  restore?(id: string, by: string): unknown;
  delete?(id: string, by: string): unknown;
  /** Archives every mission that is not running, except `keep` (MissionWebService.cleanupMissions). */
  cleanup?(keep: string[], by: string): unknown;
  deleteArchived?(by: string): unknown;
  /** Restarts the agents (aux) of `node`, or of this machine when undefined (POST /ops/restart {target: "aux"}). */
  restartAgents?(node: string | undefined, by: string): unknown;
  removeMachine?(node: string, by: string): unknown;
}

let registered: ChatActionHost | null = null;
/** The node's host for the chat's destructive words (late-bound like agent_chat_route.ts setSelfTaskContext). null: none. */
export function setChatActionHost(h: ChatActionHost | null): void {
  registered = h;
}
/** Drops `h` only while it is still the one set (a later node's host stays). */
export function clearChatActionHost(h: ChatActionHost): void {
  if (registered === h) registered = null;
}

export type ChatActionState = "pending" | "running" | "done" | "kept" | "failed" | "expired" | "replaced";

/** The confirm card a chat message carries (chat-cards.mjs draws it). */
export interface ChatActionCard {
  action_id: string;
  verb: ChatActionVerb;
  target: { kind: "mission" | "missions" | "agents" | "machine"; id?: string; ids?: string[]; name: string };
  runs: number;
  confirm_label: string;
  keep_label: string;
  /** Drawn red: it removes or stops something. Restore is not. */
  danger: boolean;
  state: ChatActionState;
  expires_at: string;
  said?: string;
  decided_by?: string;
  decided_at?: string;
}

export interface ChatActionMessage {
  msg_id: string;
  role: "owner" | "agent";
  text: string;
  at: string;
  confirm?: ChatActionCard;
  /** What the page does for these words (static/chat-cards.mjs runPageAction). */
  page_action?: PageAction;
  args?: PageActionArgs;
}

export interface ChatActionDecision {
  action_id: string;
  state: ChatActionState;
  said: string;
  /** The card was already closed: nothing ran now. */
  closed?: boolean;
}

export interface ChatActions {
  /** The owner's words in `chat` (chatKey). Undefined: neither destructive nor page words (the chat goes on as before, to the model). */
  handle(input: { text: string; chat: string; by: string }): Promise<{ owner: ChatActionMessage; reply: ChatActionMessage } | undefined>;
  /** The lines of one chat, oldest first (never another chat's). */
  messages(chat: string): ChatActionMessage[];
  /** The red button ("confirm") or Keep. Undefined: no such card. */
  decide(action_id: string, decision: "confirm" | "keep", by: string): Promise<ChatActionDecision | undefined>;
}

/** The chat a line belongs to: its screen and its mission ("" = none: the Overlord chat of that screen). */
export function chatKey(screen: unknown, mission: string | undefined): string {
  return `${typeof screen === "string" ? screen : ""}|${mission ?? ""}`;
}
function missionOfChat(chat: string): string | undefined {
  const at = chat.indexOf("|");
  const m = at < 0 ? "" : chat.slice(at + 1);
  return m || undefined;
}

const KEEP_LINES = 20;
const runsWords = (n: number): string => (n === 1 ? "1 run" : `${n} runs`);
const missionsWords = (n: number): string => (n === 1 ? "1 mission" : `${n} missions`);
function namesWords(names: string[]): string {
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}
const NOT_HERE = "I cannot do that from the chat here yet. The menu on the Operation page still does it. Nothing was changed.";
const VERB_WORD: Record<ChatActionVerb, string> = { archive: "archive", cleanup: "archive", delete: "delete", delete_archived: "delete", restore: "restore", restart_agents: "restart the agents on", remove_machine: "remove" };

interface Entry {
  chat: string;
  card: ChatActionCard;
  msg: ChatActionMessage;
  run: (by: string) => Promise<unknown>;
  done: string;
}

export function createChatActions(o: { host?: () => ChatActionHost | null; now?: () => number; newId?: () => string; limitMs?: number } = {}): ChatActions {
  const host = o.host ?? (() => registered);
  const now = o.now ?? Date.now;
  let n = 0;
  const newId = o.newId ?? (() => `ca_${now().toString(36)}${(n++).toString(36)}`);
  const limit = o.limitMs ?? APPROVAL_LIMIT_MS;
  const chats = new Map<string, ChatActionMessage[]>();
  const cards = new Map<string, Entry>();

  const iso = (ms: number): string => new Date(ms).toISOString();
  const push = (chat: string, ...m: ChatActionMessage[]): void => {
    const list = [...(chats.get(chat) ?? []), ...m];
    chats.set(chat, list.slice(-KEEP_LINES));
  };
  const close = (e: Entry, state: ChatActionState, said: string, by?: string): void => {
    e.card.state = state;
    e.card.said = said;
    e.card.decided_at = iso(now());
    if (by) e.card.decided_by = by;
  };
  const expireIfLate = (e: Entry): void => {
    if (e.card.state === "pending" && now() >= Date.parse(e.card.expires_at)) close(e, "expired", "This question ran out of time. Nothing was done.");
  };

  async function reply(words: ChatActionWords, chat: string): Promise<{ text: string; entry?: Pick<Entry, "card" | "run" | "done"> } | undefined> {
    const h = host();
    if (!h) return words.sure ? { text: NOT_HERE } : undefined;
    const missions = [...(await h.missions())];
    const here = missionOfChat(chat);
    const card = (verb: ChatActionVerb, target: ChatActionCard["target"], runs: number, label: string, danger: boolean): ChatActionCard => ({
      action_id: newId(), verb, target, runs, confirm_label: label, keep_label: "Keep", danger, state: "pending", expires_at: iso(now() + limit),
    });

    if (words.verb === "archive" || words.verb === "delete" || words.verb === "restore") {
      const verb = words.verb;
      const act = h[verb];
      let m: ChatActionMission | undefined;
      if (words.target === "this") {
        if (!here) return { text: `Which mission? Say its name, for example: "${verb} Changi". Nothing was changed.` };
        m = missions.find((x) => x.id === here);
        if (!m) return { text: "I could not find this mission any more. Nothing was changed." };
      } else {
        const want = (words.target ?? "").toLowerCase();
        let hits = missions.filter((x) => x.id === words.target || x.name.trim().toLowerCase() === want);
        if (hits.length === 0) return words.sure ? { text: `I found no mission called "${words.target}". Nothing was changed.` } : undefined;
        if (verb === "restore") {
          const archived = hits.filter((x) => x.archived);
          if (archived.length === 0) return { text: `"${hits[0]!.name}" isn't archived, so there is nothing to restore.` };
          hits = archived;
        }
        if (hits.length > 1) return { text: `More than one mission is called "${words.target}". Say it in that mission's own chat: "${verb} this mission". Nothing was changed.` };
        m = hits[0]!;
      }
      if (verb === "archive" && m.archived) return { text: `"${m.name}" is already archived.` };
      if (verb === "restore" && !m.archived) return { text: `"${m.name}" isn't archived, so there is nothing to restore.` };
      if (verb !== "restore" && m.state === "running") return { text: `"${m.name}" is running. Stop it first, then say it again. Nothing was changed.` };
      if (!act) return { text: NOT_HERE };
      const id = m.id;
      const target = { kind: "mission" as const, id, name: m.name };
      if (verb === "delete") {
        return {
          text: m.runs > 0 ? `Delete "${m.name}" and its ${runsWords(m.runs)}? This cannot be undone.` : `Delete "${m.name}" (it never ran)? This cannot be undone.`,
          entry: { card: card("delete", target, m.runs, "Delete", true), run: (by) => Promise.resolve(act.call(h, id, by)), done: `Deleted "${m.name}"${m.runs > 0 ? ` and its ${runsWords(m.runs)}` : ""}.` },
        };
      }
      if (verb === "archive") {
        return {
          text: `Archive "${m.name}" (${runsWords(m.runs)})? It leaves the mission list; you can restore it later.`,
          entry: { card: card("archive", target, m.runs, "Archive", true), run: (by) => Promise.resolve(act.call(h, id, by)), done: `Archived "${m.name}". Say "restore the ${m.name} mission" to bring it back.` },
        };
      }
      return {
        text: `Restore "${m.name}" (${runsWords(m.runs)}) to the mission list?`,
        entry: { card: card("restore", target, m.runs, "Restore", false), run: (by) => Promise.resolve(act.call(h, id, by)), done: `Restored "${m.name}" to the mission list.` },
      };
    }

    if (words.verb === "cleanup") {
      const cut = words.older_than_days !== undefined ? now() - words.older_than_days * 86_400_000 : undefined;
      const born = (x: ChatActionMission): number => (typeof x.created_at === "number" ? x.created_at : Date.parse(String(x.created_at ?? "")));
      const open = missions.filter((x) => !x.archived);
      const gone = open.filter((x) => x.state !== "running" && x.id !== here && (cut === undefined || (Number.isFinite(born(x)) && born(x) < cut)));
      if (gone.length === 0) return { text: "There are no old missions to archive. Nothing was changed." };
      if (!h.cleanup) return { text: NOT_HERE };
      const keep = open.filter((x) => !gone.includes(x)).map((x) => x.id);
      const runs = gone.reduce((s, x) => s + x.runs, 0);
      const names = gone.map((x) => x.name);
      const cleanup = h.cleanup;
      return {
        text: `Archive ${missionsWords(gone.length)} with ${runsWords(runs)}: ${namesWords(names)}? Running missions${here ? " and this one" : ""} stay.`,
        entry: { card: card("cleanup", { kind: "missions", ids: gone.map((x) => x.id), name: names.join(", ") }, runs, "Archive", true), run: (by) => Promise.resolve(cleanup.call(h, keep, by)), done: `Archived ${missionsWords(gone.length)}: ${namesWords(names)}.` },
      };
    }

    if (words.verb === "delete_archived") {
      const gone = missions.filter((x) => x.archived);
      if (gone.length === 0) return { text: "There are no archived missions to delete." };
      if (!h.deleteArchived) return { text: NOT_HERE };
      const runs = gone.reduce((s, x) => s + x.runs, 0);
      const names = gone.map((x) => x.name);
      const del = h.deleteArchived;
      const one = gone.length === 1;
      return {
        text: `Delete the ${one ? "1 archived mission and its" : `${gone.length} archived missions and their`} ${runsWords(runs)}: ${namesWords(names)}? This cannot be undone.`,
        entry: { card: card("delete_archived", { kind: "missions", ids: gone.map((x) => x.id), name: names.join(", ") }, runs, "Delete", true), run: (by) => Promise.resolve(del.call(h, by)), done: `Deleted the ${one ? "archived mission" : `${gone.length} archived missions`}.` },
      };
    }

    // restart_agents and remove_machine name a machine
    const machines = words.machine ? [...((await h.machines?.()) ?? [])] : [];
    const want = words.machine?.toLowerCase();
    const machine = want ? machines.find((x) => x.name.toLowerCase() === want || x.node.toLowerCase() === want) : undefined;
    if (words.verb === "remove_machine") {
      if (!h.removeMachine) return { text: "I cannot remove a machine from the chat: Kheira has no way to remove a joined machine yet. Nothing was changed." };
      if (!machine) return { text: `I know no machine called "${words.machine}". Nothing was changed.` };
      const rm = h.removeMachine;
      return {
        text: `Remove ${machine.name} from the team? Its agent gets no more work.`,
        entry: { card: card("remove_machine", { kind: "machine", id: machine.node, name: machine.name }, 0, "Remove", true), run: (by) => Promise.resolve(rm.call(h, machine.node, by)), done: `Removed ${machine.name} from the team.` },
      };
    }
    if (words.machine && !machine) return { text: `I know no machine called "${words.machine}". Nothing was restarted.` };
    if (!h.restartAgents) return { text: NOT_HERE };
    const running = missions.filter((x) => x.state === "running" && (!machine || (x.nodes ?? []).includes(machine.node))).length;
    const where = machine?.name ?? "this machine";
    const restart = h.restartAgents;
    return {
      text: `Restart the agents on ${where}? ${running === 0 ? "Nothing is running there now." : `${running === 1 ? "1 running mission stops" : `${running} running missions stop`}.`}`,
      entry: { card: card("restart_agents", machine ? { kind: "agents", id: machine.node, name: machine.name } : { kind: "agents", name: where }, running, "Restart", true), run: (by) => Promise.resolve(restart.call(h, machine?.node, by)), done: `Restarting the agents on ${where}. The chat reconnects when they are back.` },
    };
  }

  return {
    async handle({ text, chat, openApps }: { text: string; chat: string; openApps?: readonly string[] }) {
      const words = chatActionOf(text);
      const r = words ? await reply(words, chat) : undefined;
      const t = now();
      if (!r) {
        const hints = chatHintsReply(text);
        if (hints) {
          const id = newId();
          const owner: ChatActionMessage = { msg_id: `actq-${id}`, role: "owner", text: text.trim(), at: iso(t) };
          const msg: ChatActionMessage = { msg_id: replyId(id), role: "agent", text: hints, at: iso(t + 1) };
          push(chat, owner, msg);
          return { owner, reply: msg };
        }
        // Page words (no store entry: the page runs them, the line only records what was said)
        const p = pageActionOf(text, openApps);
        if (!p) return undefined;
        const id = newId();
        const owner: ChatActionMessage = { msg_id: `actq-${id}`, role: "owner", text: text.trim(), at: iso(t) };
        const msg: ChatActionMessage = { msg_id: replyId(id, p), role: "agent", text: p.say, at: iso(t + 1), page_action: p.page_action, args: p.args };
        push(chat, owner, msg);
        return { owner, reply: msg };
      }
      const id = r.entry?.card.action_id ?? newId();
      const owner: ChatActionMessage = { msg_id: `actq-${id}`, role: "owner", text: text.trim(), at: iso(t) };
      // The card rides in the id too (the panel keeps only msg_id and say of the POST answer)
      const msg: ChatActionMessage = { msg_id: replyId(id, r.entry ? { confirm: { ...r.entry.card } } : undefined), role: "agent", text: r.text, at: iso(t + 1), ...(r.entry ? { confirm: r.entry.card } : {}) };
      if (r.entry) {
        // Hermes slash_confirm: a newer confirm in the same chat supersedes the older one
        for (const e of cards.values()) if (e.chat === chat && e.card.state === "pending") close(e, "replaced", "A newer question replaced this one. Nothing was done.");
        cards.set(id, { chat, card: r.entry.card, msg, run: r.entry.run, done: r.entry.done });
      }
      push(chat, owner, msg);
      return { owner, reply: msg };
    },
    messages(chat) {
      const list = chats.get(chat) ?? [];
      for (const m of list) if (m.confirm) { const e = cards.get(m.confirm.action_id); if (e) expireIfLate(e); }
      return list.map((m) => ({ ...m, ...(m.confirm ? { confirm: { ...m.confirm } } : {}) }));
    },
    async decide(action_id, decision, by) {
      const e = cards.get(action_id);
      if (!e) return undefined;
      expireIfLate(e);
      if (e.card.state !== "pending") return { action_id, state: e.card.state, said: e.card.said ?? "This question is closed. Nothing was done.", closed: true };
      if (decision === "keep") {
        close(e, "kept", "Kept. Nothing was changed.", by);
        return { action_id, state: "kept", said: e.card.said! };
      }
      // popped before the action runs (Hermes slash_confirm.resolve): a second click finds it closed and never runs it twice
      e.card.state = "running";
      try {
        await e.run(by);
        close(e, "done", e.done, by);
      } catch (err) {
        const why = String((err as Error)?.message ?? err).replace(/[.\s]+$/, "");
        close(e, "failed", `I could not ${VERB_WORD[e.card.verb]} "${e.card.target.name}": ${why}. Nothing was changed.`, by);
      }
      return { action_id, state: e.card.state, said: e.card.said! };
    },
  };
}
