// T107 step 2: progress and result text for mission tasks (specs/009-missions/spec.md scenario 3, decision 3:
// minion progress is the existing task.progress, the end is task.result with a result_ref blob).

import type { AgentStep } from "./types.ts";

export const PROGRESS_MAX = 200;

/** One plain-words progress line for an agent step, at most 200 characters. */
export function progressLine(step: AgentStep, n: number): string {
  const tools = step.tools && step.tools.length > 0 ? ` (${step.tools.join(", ")})` : "";
  const text = `step ${n}: ${step.summary.replace(/\s+/g, " ").trim()}${tools}`;
  return clip(text);
}

export function clip(text: string, max = PROGRESS_MAX): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

/** R148: the longest action line and step result line the mission chat gets (readable, never a page dump). */
export const ACTION_MAX = 240;
export const RESULT_MAX = 400;

/**
 * R148: text made fit for the mission chat: no fenced blocks, no <untrusted ...> wrappers, no JSON object or array dumps, one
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

const q = (v: unknown, max = 60): string => `"${clip(String(v).replace(/\s+/g, " ").trim(), max)}"`;
const strOf = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

/** R148: the inputs of a skill or app command in plain words: `a=1, b="x"` (at most 6, each short), or "" when none. */
export function inputsWords(inputs: unknown): string {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) return "";
  const parts = Object.entries(inputs as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .slice(0, 6)
    .map(([k, v]) => `${k}=${typeof v === "string" ? q(v, 40) : clip(typeof v === "object" ? JSON.stringify(v) : String(v), 40)}`);
  return parts.join(", ");
}

/** R148: one pane action in plain words, from the tool's arguments ("clicked \"Live Flights\"", "typed \"Changi\" into e12"). */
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
      // R174: a pane_act kind the tool does not have is a malformed call, not something done on the page ("did x on the page")
      if (tool === "pane_act" && strOf(a["kind"])) return `called pane_act with kind ${q(a["kind"], 30)}, which it does not have`;
      return `did ${strOf(a["kind"]) ?? "an action"} on the page`;
  }
}

/** R148: what one tool call of a mission step did, in plain words, from its name and arguments (what it clicked, typed, ran). */
export function actionWords(tool: string, args?: Record<string, unknown>): string {
  const a = args ?? {};
  let words: string;
  switch (tool) {
    case "pane_act":
      words = paneActWords(a, "pane_act");
      break;
    case "pane_snapshot":
    case "desktop_snapshot":
      words = "read the page";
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
      words = paneActWords(a);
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

/** R148: what came of one tool call, in plain words: "ok: <what the result says first>" or "failed: <why>"; never a page dump. */
export function outcomeWords(tool: string, ok: boolean | undefined, summary: string | undefined): string {
  const lines = (summary ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const err = lines.find((l) => /^error\b/i.test(l));
  // the pane tools' result starts with "step N kind: <what happened> (result ok)"; the page text after it is not for the chat
  const head = (lines[0] ?? "").replace(/^step \d+ \w+:\s*/i, "");
  // R174: a call the tool's schema refused ("Validation failed for tool ...:" then "- kind: expected one of [...]"): the reason is the next line
  const why = /^validation failed for tool\b/i.test(head) ? lines.find((l) => /^-\s*\S/.test(l))?.replace(/^-\s*/, "") : undefined;
  if (ok === false && why) return `failed: the call was not valid: ${plainText(why, 160)}`;
  if (ok === false) return `failed: ${plainText(err ?? head, 120) || "no reason given"}`;
  if (tool === "pane_snapshot" || tool === "desktop_snapshot") return "ok";
  const nothing = lines.find((l) => /^nothing happened/i.test(l));
  if (nothing) return plainText(nothing, 120);
  const said = plainText(head, 140);
  return said ? `ok: ${said}` : "ok";
}

/** R148: the chat line for one action of a planned step: "Step 3 of 7 · clicked \"Live Flights\" -> ok: ...". */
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
  /** R68: the panes a clean-up step closed. */
  closed?: string[];
  /** R112d: what each planned once step ended with (way used, confirmed or not, short page evidence), for the report. */
  step_results?: unknown[];
}

/** The summary JSON stored as the task.result blob. */
export function resultJson(s: ResultSummary): string {
  return JSON.stringify(s);
}
