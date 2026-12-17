// Cheng's default rules (1 to 3, plus 5: use learned skills), in every Trellis agent's system prompt (right after the persona,
// inside the frozen prefix). The owner's copy lives in <aux state>/rules.md; {{name}} is the agent's own name from
// the Welcome page (<state>/welcome.json, field "name"). The name in front of a chat reply is added in code (applyNamePrefix).
import fs from "node:fs";
import path from "node:path";
import { REPLY_STYLE, REPLY_STYLE_MARK } from "./reply_style.ts";

export const DEFAULT_AGENT_NAME = "Kheira";
export const NAME_TOKEN = "{{name}}";
export const RULES_FILE = "rules.md";

// Rules 1 to 3 of rules.md. How a reply looks is REPLY_STYLE (reply_style.ts), added in code.
const OWN_RULES_TEXT = `Rules for every reply:
1. Least attention, most value: do the work and check it.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. Technical detail only when the owner asks for it.
`;

// Rule 5 is in every agent's system prompt (overlord, the mission agent, every minion agent), next to the owner's rules.
export const SKILL_RULE = `5. Use learned skills: before you work a page or app step, check the learned skills of that app (the skill list or skill tool you have) and use a working skill that fits the step. If none fits, do the step yourself. Always say in the chat which skill you used, or that none fit.`;

const FOUR_RULES_TEXT = `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "${NAME_TOKEN}: " (once only; never address the owner by name at the start).
`;

// Every earlier default text of rules.md (the git history of this file has them). A rules.md that equals one of them was never edited by the owner, so the exact-match upgrade applies to it.
const OLDER_FOUR_RULES_TEXTS: readonly string[] = [
  `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "${NAME_TOKEN}: ".
`,
  `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "${NAME_TOKEN}: ".
`,
  FOUR_RULES_TEXT,
  `${FOUR_RULES_TEXT}${SKILL_RULE}\n`,
];

export const DEFAULT_RULES_TEXT = `${OWN_RULES_TEXT}${SKILL_RULE}\n`;

// Built in, always on. Added in
// code after the owner's rules.md whatever its text (edited, emptied, or delivered in the profile), so it cannot be edited out.
export const NEVER_FABRICATE_RULE = `Never fabricate (built in, always on): never say a step, action, search or mission is done, found, tracked, confirmed or working unless a tool result or the fresh page in this turn shows it. Never invent machines, aircraft, numbers, data or progress. If you did not do it or could not check it, say plainly "not done" or "not verified" and what you checked. About a mission, answer only from that mission's own record and live lines; never from other missions or machines it does not use.`;

// v131d (docs/101-v131d-dsml-tool-call-as-text.md): a long session history degrades the model into writing tool calls
// as DSML text instead of real toolCalls (first failure at 885,477 chars / 323 messages; 0/271 replies below it).
// From that measured size up, every request's system prompt carries this reminder again, so the model does not need a
// manual /new chat to emit real tool calls.
export const HISTORY_DEGRADE_CHARS = 885_477;

export const TOOL_CALL_FORMAT_MARK = "Tool-call format reminder";

export const TOOL_CALL_FORMAT_REMINDER = `${TOOL_CALL_FORMAT_MARK} (added automatically because this session's history is long): write every tool call as a real tool call of the tool interface, never as text. Never put tool-call markup such as DSML, <tool_calls>, <invoke> or fullwidth-pipe blocks in a reply: text that looks like a call does nothing. If a tool is needed, emit the structured call; if it cannot be emitted, say in plain words what is blocked.`;

/**
 * The system prompt for the next request: the session's own prompt, with the tool-call format reminder added once the
 * history is at or above HISTORY_DEGRADE_CHARS (or the caller's own threshold). Never adds a second copy.
 */
export function withToolCallFormatReminder(systemPrompt: string, historyChars: number, threshold: number = HISTORY_DEGRADE_CHARS): string {
  if (!(historyChars >= threshold)) return systemPrompt;
  if (systemPrompt.includes(TOOL_CALL_FORMAT_MARK)) return systemPrompt;
  return `${systemPrompt}\n\n${TOOL_CALL_FORMAT_REMINDER}`;
}

const NEVER_FABRICATE_MARK = "Never fabricate";
const SKILL_RULE_MARK = "Use learned skills";

/** True for a rules.md text that is one of the shipped defaults (any version), line endings and trailing blank lines ignored: never edited by the owner. */
export function isUneditedDefault(text: string): boolean {
  const norm = (t: string) => t.replace(/\r\n?/g, "\n").trimEnd();
  const t = norm(text);
  return [...OLDER_FOUR_RULES_TEXTS, DEFAULT_RULES_TEXT].some((d) => norm(d) === t);
}

/** The owner's rules text plus the built-in rules (rule 5, never fabricate, reply style), each added only when the text does not already carry it (no duplicate). */
export function withBuiltInRules(text: string): string {
  const parts = [text.trim() ? text.replace(/\s*[\r\n]+$/, "") : ""]; // a trailing space on the owner's last line stays (a profile rule may end in "Ada: ")
  if (!text.includes(SKILL_RULE_MARK)) parts.push(SKILL_RULE);
  if (!text.includes(NEVER_FABRICATE_MARK)) parts.push(NEVER_FABRICATE_RULE);
  if (!text.includes(REPLY_STYLE_MARK)) parts.push(REPLY_STYLE);
  return parts.filter(Boolean).join("\n");
}

/** Same state dir the aux node uses (transport.aux_state): override, env TRELLIS_AUX_STATE, per-OS default. */
export function resolveRulesStateDir(override?: string): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;
  const fromEnv = process.env.TRELLIS_AUX_STATE?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform === "win32") {
    return path.join(process.env.ProgramData?.trim() || "C:\\ProgramData", "Trellis", "aux", "state");
  }
  return "/var/lib/trellis/aux/state";
}

/** The name typed on the Welcome page; "Kheira" when none was entered yet (or the record is unreadable). */
export function readAgentName(stateDir?: string): string {
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(resolveRulesStateDir(stateDir), "welcome.json"), "utf8")) as { name?: unknown };
    const n = typeof rec.name === "string" ? rec.name.trim() : "";
    return n || DEFAULT_AGENT_NAME;
  } catch {
    return DEFAULT_AGENT_NAME;
  }
}

/** Creates <state>/rules.md with the default text when it is missing. Never overwrites (owner edits win, empty stays empty). */
export function ensureRulesFile(stateDir?: string): string {
  const dir = resolveRulesStateDir(stateDir);
  const file = path.join(dir, RULES_FILE);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, DEFAULT_RULES_TEXT, { flag: "wx", mode: 0o644 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    // A file that still holds an earlier default text (any version) was never edited: it gets the current rules (an edited file is never touched)
    try {
      const cur = fs.readFileSync(file, "utf8");
      if (cur !== DEFAULT_RULES_TEXT && isUneditedDefault(cur)) fs.writeFileSync(file, DEFAULT_RULES_TEXT, { mode: 0o644 });
    } catch {
      /* the rules are read as they are */
    }
  }
  return file;
}

export function renderRules(text: string, name: string): string {
  return text.split(NAME_TOKEN).join(name).trim();
}

/** The rules for the system prompt: the owner's rules.md (default text when the file does not exist), name filled in; "" = no rules. */
export function loadRules(stateDir?: string): string {
  const dir = resolveRulesStateDir(stateDir);
  let text = DEFAULT_RULES_TEXT;
  try {
    text = fs.readFileSync(path.join(dir, RULES_FILE), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return renderRules(withBuiltInRules(DEFAULT_RULES_TEXT), readAgentName(stateDir));
  }
  // An unedited file from any earlier default is read as the current default (the node's ensureRulesFile also rewrites it)
  if (isUneditedDefault(text)) text = DEFAULT_RULES_TEXT;
  // The built-in rules follow whatever the file says
  return renderRules(withBuiltInRules(text), readAgentName(stateDir));
}

/** True for text that is a JSON payload (object/array, optionally fenced): never prefixed. */
export function looksLikeJson(text: string): boolean {
  return /^(```(json)?\s*)?[\[{]/i.test(text.trimStart());
}

const DEFAULT_OWNER_NAMES = ["ngom", "cheng"];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeOwnerNames(extra?: string | readonly string[]): string[] {
  const out = new Set<string>(DEFAULT_OWNER_NAMES);
  const rawList = typeof extra === "string" ? [extra] : extra ?? [];
  for (const item of rawList) {
    const cleaned = item.trim().replace(/^human:/i, "").trim();
    if (!cleaned) continue;
    out.add(cleaned);
    const at = cleaned.indexOf("@");
    if (at > 0) out.add(cleaned.slice(0, at));
  }
  return [...out].filter((x) => x.length > 0).sort((a, b) => b.length - a.length);
}

/**
 * Drops the agent's own name at the start of a reply, as the model writes it. Case does not matter, and the model may write the
 * SAVED name with a doubled run cut down to fewer letters: Ryzen's Welcome name was "Ooverlord" while the model wrote "overlord:", so
 * an exact match left BOTH ("Ooverlord: overlord: OK"). One direction only: a leading "<token>:" is the name when the saved name,
 * with some of its doubled runs shortened, can produce it ("Ooverlord" -> "overlord"). A real word that merely has MORE doubles
 * than the name ("Book:" for "Bok", "All:" for "Al") is not the name and stays.
 */
function stripAgentName(text: string, name: string): string {
  const exact = new RegExp(`^${escapeRegExp(name)}:\\s*`, "i");
  if (exact.test(text)) return text.replace(exact, "");
  const m = /^([^\s:]{1,64}):\s*/u.exec(text);
  if (!m) return text;
  const runs = [...name.toLowerCase().matchAll(/(.)\1*/gsu)].map((r) => `${escapeRegExp(r[1]!)}{1,${r[0].length}}`);
  return new RegExp(`^${runs.join("")}$`, "iu").test(m[1]!) ? text.slice(m[0].length) : text;
}

/**
 * "<Name>: " in front of text shown to the owner, once.
 * Strips any repeated leading "<Name>:" and any leading owner address ("ngom:", "Cheng,", or ownerNames)
 * while leaving empty text, JSON payloads, and the rest of the reply untouched.
 */
export function applyNamePrefix(text: string, name: string, ownerNames?: string | readonly string[]): string {
  const n = name.trim() || DEFAULT_AGENT_NAME;
  let t = text.trimStart();
  if (t === "" || looksLikeJson(t)) return text;
  const owners = normalizeOwnerNames(ownerNames);
  const ownerRe = owners.length > 0 ? new RegExp(`^(?:${owners.map(escapeRegExp).join("|")})[:,]\\s*`, "i") : null;
  for (;;) {
    const afterAgent = stripAgentName(t, n);
    const afterOwner = ownerRe ? afterAgent.replace(ownerRe, "") : afterAgent;
    if (afterOwner === t) break;
    t = afterOwner;
  }
  return t ? `${n}: ${t}` : `${n}:`;
}
