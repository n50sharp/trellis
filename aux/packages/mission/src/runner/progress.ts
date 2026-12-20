// Progress and result text for mission tasks (specs/009-missions/spec.md scenario 3, decision 3:
// minion progress is the existing task.progress, the end is task.result with a result_ref blob).
// v1.4.0 cu10 (docs/v1.4.0/cu0-computer-use-design.md section 7): desktop_act is told by its verb (desktopActWords), so its words are
// receipts in the run's action record (step_loop.ts actionRecordOf) like a pane act's.

import type { AgentStep } from "./types.ts";
import { clip as clipText } from "../util/text.ts";

export const PROGRESS_MAX = 200;

/** One plain-words progress line for an agent step, at most 200 characters. */
export function progressLine(step: AgentStep, n: number): string {
  const tools = step.tools && step.tools.length > 0 ? ` (${step.tools.join(", ")})` : "";
  const text = `step ${n}: ${step.summary.replace(/\s+/g, " ").trim()}${tools}`;
  return clip(text);
}

export function clip(text: string, max = PROGRESS_MAX): string {
  return clipText(text, max);
}

/** The longest action line and step result line the mission chat gets (readable, never a page dump). */
export const ACTION_MAX = 240;
export const RESULT_MAX = 400;

/**
 * Text made fit for the mission chat: no fenced blocks, no <untrusted ...> wrappers, no JSON object or array dumps, one
 * line, at most `max` characters. A stored summary JSON gives its summary.
 */
export function plainText(raw: string | undefined, max = RESULT_MAX): string {
  let t = (raw ?? "").trim();
  try {
    const j = JSON.parse(t) as unknown;
    if (j && typeof j === "object") t = typeof (j as { summary?: unknown }).summary === "string" ? String((j as { summary: string }).summary) : "";
  } catch { /* plain text */ }
  t = t
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/<\/?untrusted[^>]*>/gi, " ")
    .replace(/\s*\bstep done\s*:[\s*_]*(?:yes|no)\b\.?/gi, " ")
    .replace(/\{[^{}]*"[^"]*"\s*:[^{}]*\}/g, " ") // an inline JSON object
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^step done\s*:/i.test(l) && !/^step \d+:/i.test(l))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return clip(t, max);
}

/** The longest step answer the mission chat gets (k62b): the agent's own reply with its Markdown, cut at a line end. */
export const RESULT_TEXT_MAX = 1500;

/**
 * k62b: the agent's step answer for the mission chat with its Markdown kept (line breaks, a table, a list), the same reply style
 * as the Overlord chat. Cut out as in plainText: fenced blocks (pane text), <untrusted> wrappers, JSON dumps, the "Step done"
 * line and "step N:" trace lines. An answer over `max` characters is cut at the last line end that fits, with a "…" line after it.
 * (plainText stays for the one-line status lines.)
 */
export function resultText(raw: string | undefined, max = RESULT_TEXT_MAX): string {
  let t = (raw ?? "").trim();
  try {
    const j = JSON.parse(t) as unknown;
    if (j && typeof j === "object") t = typeof (j as { summary?: unknown }).summary === "string" ? String((j as { summary: string }).summary) : "";
  } catch { /* plain text */ }
  t = t
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/<\/?untrusted[^>]*>/gi, " ")
    .replace(/[ \t]*\bstep done\s*:[\s*_]*(?:yes|no)\b\.?/gi, "")
    .replace(/\{[^{}]*"[^"]*"\s*:[^{}]*\}/g, " ") // an inline JSON object
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => !/^\s*step \d+:/i.test(l) && !/^\s*step done\s*:/i.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (t.length <= max) return t;
  const cut = t.lastIndexOf("\n", max);
  if (cut <= 0) return clip(t, max); // one long line: nothing to cut at
  return `${t.slice(0, cut).trimEnd()}\n…`;
}

const q = (v: unknown, max = 60): string => `"${clip(String(v).replace(/\s+/g, " ").trim(), max)}"`;
const strOf = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

/** The inputs of a skill or app command in plain words: `a=1, b="x"` (at most 6, each short), or "" when none. */
export function inputsWords(inputs: unknown): string {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) return "";
  const parts = Object.entries(inputs as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .slice(0, 6)
    .map(([k, v]) => `${k}=${typeof v === "string" ? q(v, 40) : clip(typeof v === "object" ? JSON.stringify(v) : String(v), 40)}`);
  return parts.join(", ");
}

/** One pane action in plain words, from the tool's arguments ("clicked \"Live Flights\"", "typed \"Changi\" into e12"). */
function paneActWords(a: Record<string, unknown>, tool?: string): string {
  const target = strOf(a["ref"]) ?? (typeof a["x"] === "number" ? `the point ${a["x"]},${a["y"]}` : undefined);
  switch (a["kind"]) {
    case "click":
      return strOf(a["text"]) ? `clicked ${q(a["text"])}` : `clicked ${target ?? "on the page"}`;
    case "type":
      return `typed ${strOf(a["text"]) ? q(a["text"]) : "text"}${target ? ` into ${target}` : ""}${a["submit"] === true ? " and submitted" : ""}`;
    case "key":
      return `pressed ${strOf(a["key"]) ?? "a key"}`;
    case "scroll":
      return `scrolled ${strOf(a["direction"]) ?? "the page"}`;
    case "navigate":
      return `went to ${strOf(a["url"]) ?? "another address"}`;
    case "select":
      return `picked ${q(a["value"] ?? a["label"] ?? a["index"] ?? "an option")}${target ? ` in ${target}` : ""}`;
    case "wait":
      return "waited for the page";
    case "screenshot":
      return "took a picture of the page";
    case "snapshot":
      return "read the page";
    case "read":
      return `read ${strOf(a["op"]) ? `with the app's op ${q(a["op"])}` : strOf(a["text"]) ? q(a["text"]) : "the app"}`;
    case "batch": {
      const list = Array.isArray(a["actions"]) ? (a["actions"] as Array<Record<string, unknown>>) : [];
      return list.length > 0 ? list.slice(0, 4).map(paneActWords).join(", then ") + (list.length > 4 ? ` (+${list.length - 4} more)` : "") : "did several actions";
    }
    default:
      // A pane_act kind the tool does not have is a malformed call, not something done on the page ("did x on the page")
      if (tool === "pane_act" && strOf(a["kind"])) return `called pane_act with kind ${q(a["kind"], 30)}, which it does not have`;
      return `did ${strOf(a["kind"]) ?? "an action"} on the page`;
  }
}

const pointOf = (v: unknown): string | undefined => {
  const p = v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  return p && typeof p["x"] === "number" && typeof p["y"] === "number" ? `the point ${p["x"]},${p["y"]}` : undefined;
};

/** v1.4.0 cu10: the control a desktop act aimed at, in words: its locator's name (quoted), its ref, its locator's id, or the picture point. */
function desktopTarget(a: Record<string, unknown>): string | undefined {
  const loc = a["locator"] && typeof a["locator"] === "object" ? (a["locator"] as Record<string, unknown>) : {};
  const name = strOf(loc["name"]);
  if (name) return q(name);
  const id = strOf(loc["id"]);
  return strOf(a["ref"]) ?? (id ? `the control ${q(id)}` : undefined) ?? pointOf(a["point"]);
}

/**
 * v1.4.0 cu10 (design 7): one desktop_act in plain words, by its verb ("clicked \"Save\"", "typed \"42\" into e5"). These words are what
 * the run's action record holds the agent's claims to (steps.ts unbackedClaims): invoke and the clicks say "clicked", toggle says
 * "clicked ... to switch it", setvalue and type say "typed", so "I clicked Save" needs an OK act whose words name Save.
 */
function desktopActWords(a: Record<string, unknown>): string {
  const target = desktopTarget(a);
  const on = target ?? "the focused control";
  const into = target ? ` into ${target}` : "";
  switch (a["verb"]) {
    case "invoke":
    case "click":
      return `clicked ${on}`;
    case "double_click":
      return `double-clicked ${on}`;
    case "right_click":
      return `right-clicked ${on}`;
    case "toggle":
      return `clicked ${on} to switch it`;
    case "select":
      return `selected ${on}`;
    case "expand":
      return `expanded ${on}`;
    case "collapse":
      return `collapsed ${on}`;
    case "focus":
      return `focused ${on}`;
    case "setvalue":
      return `typed ${strOf(a["value"]) ? q(a["value"]) : "text"}${into}`;
    case "type":
      return `typed ${strOf(a["text"]) ? q(a["text"]) : "text"}${into}`;
    case "key":
      return `pressed ${strOf(a["key"]) ?? "a key"}${target ? ` in ${target}` : ""}`;
    case "scroll": {
      const dy = typeof a["dy"] === "number" ? a["dy"] : 0;
      const dx = typeof a["dx"] === "number" ? a["dx"] : 0;
      return `scrolled ${dy > 0 ? "down" : dy < 0 ? "up" : dx > 0 ? "right" : "left"}${target ? ` at ${target}` : ""}`;
    }
    case "drag":
      return `dragged from ${on} to ${pointOf(a["to"]) ?? "another point"}`;
    default:
      return strOf(a["verb"]) ? `called desktop_act with verb ${q(a["verb"], 30)}, which it does not have` : "acted on the window";
  }
}

/** What one tool call of a mission step did, in plain words, from its name and arguments (what it clicked, typed, ran). */
export function actionWords(tool: string, args?: Record<string, unknown>): string {
  const a = args ?? {};
  let words: string;
  switch (tool) {
    case "pane_act":
      words = paneActWords(a, "pane_act");
      break;
    case "pane_snapshot":
      words = "read the page";
      break;
    case "desktop_snapshot":
      words = "read the window";
      break;
    case "pane_open":
      words = `opened ${strOf(a["url"]) ?? strOf(a["app"]) ?? "the app"}`;
      break;
    case "app_op": {
      const inputs = inputsWords(a["args"] ?? a["inputs"]);
      words = strOf(a["op"]) ? `ran the app command ${q(a["op"])}${inputs ? ` with ${inputs}` : ""}` : "listed the app's commands";
      break;
    }
    case "desktop_act":
      words = desktopActWords(a);
      break;
    case "terminal":
      words = `ran the command ${q(a["command"] ?? a["cmd"] ?? "", 80)}`;
      break;
    case "mission_finding":
      words = `noted a finding${strOf(a["text"]) ? `: ${q(a["text"], 80)}` : ""}`;
      break;
    default: {
      const name = strOf(a["name"]) ?? strOf(a["skill"]);
      words = name ? `used ${tool} ${q(name)}` : `used ${tool}`;
    }
  }
  const intent = strOf(a["intent"]);
  return intent ? `${clip(intent, 120)} (${words})` : words;
}

/** What came of one tool call, in plain words: "ok: <what the result says first>" or "failed: <why>"; never a page dump. */
export function outcomeWords(tool: string, ok: boolean | undefined, summary: string | undefined): string {
  const lines = (summary ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const err = lines.find((l) => /^error\b/i.test(l));
  // the pane tools' result starts with "step N kind: <what happened> (result ok)"; the page text after it is not for the chat
  const head = (lines[0] ?? "").replace(/^step \d+ \w+:\s*/i, "");
  // A call the tool's schema refused ("Validation failed for tool ...:" then "- kind: expected one of [...]"): the reason is the next line
  const why = /^validation failed for tool\b/i.test(head) ? lines.find((l) => /^-\s*\S/.test(l))?.replace(/^-\s*/, "") : undefined;
  if (ok === false && why) return `failed: the call was not valid: ${plainText(why, 160)}`;
  // cu10: a desktop act's answer starts "verdict: <word>." (tools app_op.ts): the verdict, then the first sentence of what it did or why not
  const verdict = tool === "desktop_act" ? /^verdict:\s*([\w-]+)\.\s*/i.exec(head) : null;
  if (verdict) {
    const rest = head.slice(verdict[0].length);
    const said = plainText(ok === false ? rest : rest.split(/\.\s/)[0]!.replace(/\.$/, ""), 120);
    const word = verdict[1]!.toLowerCase() === "failed" ? [] : [verdict[1]]; // "failed: failed" says nothing twice
    return [ok === false ? "failed" : "ok", ...word, ...(said ? [said] : [])].join(": ");
  }
  if (ok === false) return `failed: ${plainText(err ?? head, 120) || "no reason given"}`;
  if (tool === "pane_snapshot" || tool === "desktop_snapshot") return "ok";
  const nothing = lines.find((l) => /^nothing happened/i.test(l));
  if (nothing) return plainText(nothing, 120);
  const said = plainText(head, 140);
  return said ? `ok: ${said}` : "ok";
}

/** The chat line for one action of a planned step: "Step 3 of 7 · clicked \"Live Flights\" -> ok: ...". */
export function actionLine(head: string, step: AgentStep): string {
  const tool = step.tools?.[0] ?? "tool";
  if (!step.action) {
    // an agent port that does not name the action: its own words for the step, without the page text after them
    const said = plainText(step.summary.replace(/^\s*step \d+\s*[:.\-–]\s*/i, "").split("\n")[0], 160);
    return clip(`${head} · ${said || tool}${step.ok === false ? " -> failed" : ""}`, ACTION_MAX);
  }
  const outcome = step.outcome ?? outcomeWords(tool, step.ok, step.summary);
  return clip(`${head} · ${step.action} -> ${outcome}`, ACTION_MAX);
}

export interface ResultSummary {
  mission_id: string;
  task_id: string;
  app_id: string;
  pane_id: string;
  steps: number;
  summary: string;
  /** The panes a clean-up step closed. */
  closed?: string[];
  /** What each planned once step ended with (way used, confirmed or not, short page evidence), for the report. */
  step_results?: unknown[];
}

/** The summary JSON stored as the task.result blob. */
export function resultJson(s: ResultSummary): string {
  return JSON.stringify(s);
}
