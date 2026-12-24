// The helper's prompts (moved out of assist.ts, v1.2.0 N23): the context of a turn and the one retry after a form answer
// that could not be read.
// CC6 (docs/v1.3.0/k62-overlord-vs-minion.md 5.2): on operate and browser the note (assistNote) is the context of ONE native
// turn (chat/chat_turn.ts) and the owner's words follow it; the mission and team screens keep the JSON form patch (assistPrompt).
import { formatCanvasContext, type OperateCanvasContext } from "./context.ts";
import { PLAIN_REPLY } from "../chat/plain_reply.ts";
import { HANDOFF_HELP, PANE_HELP } from "../../../aux-node/src/agent_profiles.ts";
import type { AssistMessage, AssistScreen, BrowserTab, CanvasPane } from "./assist.ts";

const HISTORY_TURNS = 6;
const PAGE_CHARS = 6000;

const SYSTEM: Record<AssistScreen, string> = {
  mission:
    "You help the owner fill in the mission setup form. Suggest an objective, sub_objectives (strings), roles ({name, does}) and systems (strings: a web app origin or a desktop app name).",
  team: "You help the owner size and name the team of agents. Suggest a size (number) and members ({name}).",
  operate:
    "You answer the owner's questions about the selected mission from the mission below (its objective, steps and progress). When the owner asks you to run or start it, work through its steps in order.",
  browser:
    "You work in the owner's own browser, in the tabs he attached for you (listed below as Attached browser tabs; they are logged in as him). Answer from the tab and act on it with your pane tools. Never type a password, card number or one-time code: ask the owner to.",
};

/** The form patch each screen answers; operate and browser answer in plain words and have none. */
const SHAPE: Record<AssistScreen, string> = {
  mission: '{"objective"?: string, "sub_objectives"?: [string], "roles"?: [{"name": string, "does": string}], "systems"?: [string]}',
  team: '{"size"?: number, "members"?: [{"name": string}]}',
  operate: "null",
  browser: "null",
};

export interface PromptExtras {
  /** Which machine's tab this mission's chat may read and act on, and whether it was read in this turn. */
  tabRule?: string;
  /** The selected mission's brief (objective, steps, task states): what the helper runs from. */
  brief?: string;
  /** Machine lines for the hand-off rule ("effibit01 (online)"). */
  machines?: string[];
  /** Machines the mission or the owner names: hand these steps over. */
  named?: string[];
  /** The machines block (formatMachinesBlock); the prompt starts with it. */
  machinesBlock?: string;
  /** The overlord-assist system prompt holds PLAIN_REPLY, PANE_HELP and HANDOFF_HELP: the message leaves them out. */
  rulesInSystem?: boolean;
}

/** The prompt of a JSON-answer turn: the note, the owner's words and the answer shape (the form patch of mission and team). */
export function assistPrompt(screen: AssistScreen, text: string, form: unknown, snapshot?: unknown, canvas?: CanvasPane[], context?: unknown, history?: AssistMessage[], pageText?: string, tabs?: BrowserTab[], extras?: PromptExtras): string {
  return [
    assistNote(screen, form, snapshot, canvas, context, history, pageText, tabs, extras),
    "",
    `Owner: ${text}`,
    "",
    'Answer with JSON only, no prose: {"say": "<your reply to the owner>", "patch": null | <partial form>}',
    `patch shape for this screen: ${SHAPE[screen]}`,
  ].join("\n");
}

/** What the helper is told about the screen, the mission, the machines and the chat so far; the owner's words are not in it. */
export function assistNote(screen: AssistScreen, form: unknown, snapshot?: unknown, canvas?: CanvasPane[], context?: unknown, history?: AssistMessage[], pageText?: string, tabs?: BrowserTab[], extras?: PromptExtras): string {
  const lines = [
    ...(extras?.machinesBlock ? [extras.machinesBlock, ""] : []),
    "You are the overlord assistant.",
    ...(extras?.rulesInSystem ? [] : [PLAIN_REPLY, PANE_HELP]),
    SYSTEM[screen],
    ...(screen === "operate" || screen === "browser" ? ['A page you open with pane_open goes to the owner\'s own browser. Only when the owner says "in the canvas", "in canvas", "in Kheira", or similar (in/inside/within/on [the] [Kheira\'s] canvas), pass real_browser false and canvas main.'] : []),
    "",
    `Current form values: ${JSON.stringify(form ?? {})}`,
  ];
  if (extras?.machines?.length) {
    lines.push("", ...(extras.rulesInSystem ? [] : [HANDOFF_HELP]), `Machines of this fleet: ${extras.machines.join(", ")}.`);
    if (extras.named?.length) lines.push(`The mission or the owner names the agent of: ${extras.named.join(", ")}. Hand those steps to that agent with take_work.`);
  }
  if (extras?.brief) lines.push("", "The selected mission (from the Operation page):", extras.brief.slice(0, 12000), "");
  if (screen === "operate") {
    if (snapshot !== undefined && !(typeof snapshot === "object" && snapshot !== null && Object.keys(snapshot as object).length === 0)) lines.push(`Mission snapshot: ${JSON.stringify(snapshot)}`);
    else if (!extras?.brief) lines.push("No mission is selected: say so and ask the owner to select one on the Operation page.");
    lines.push(formatCanvasContext(context as OperateCanvasContext | undefined));
    if (pageText) lines.push("The main canvas pane, read just now (snapshot; the refs work for a click or typing now):", pageText.slice(0, PAGE_CHARS));
  }
  if (tabs?.length) {
    lines.push(
      "Attached browser tabs (the owner's own browser; to act on one give its pane_id to your pane tools):",
      ...tabs.map((t) => `  node ${t.node} pane ${t.pane_id}${t.title ? ` title ${JSON.stringify(t.title.slice(0, 120))}` : ""}${t.url ? ` ${t.url.slice(0, 200)}` : ""}`),
    );
  } else if (screen === "browser" || screen === "operate") {
    lines.push("No browser tab is attached (Menu, Connect my browser, then attach a tab in the extension).");
  }
  if (screen === "browser" && pageText) lines.push("The newest attached tab, read just now (snapshot; the refs work for a click or typing now):", pageText.slice(0, PAGE_CHARS));
  if (canvas?.length) lines.push("Canvas panes (what the owner sees now):", ...canvas.map((c) => `  node ${c.node} pane ${c.pane_id}${c.app ? ` app ${c.app}` : ""}${c.url ? ` ${c.url}` : ""}`));
  if (extras?.tabRule) lines.push("", extras.tabRule);
  if (history?.length) {
    lines.push("", "Conversation so far, oldest first (each turn starts a new session, this is all you remember):");
    for (const m of history.slice(-HISTORY_TURNS)) lines.push(`${m.role === "owner" ? "Owner" : "You"}: ${m.text.slice(0, 500).replace(/\s+/g, " ")}`);
  }
  return lines.join("\n");
}

/** The retry asks again in the form's answer shape and never quotes the unreadable text back. */
export function retryPrompt(ownerText: string): string {
  return [
    "Your last answer could not be read.",
    `Owner: ${ownerText}`,
    'Answer again with ONE JSON object only, and stop right after its closing brace: {"say": "<your reply to the owner>", "patch": null | <partial form>}',
  ].join("\n");
}
