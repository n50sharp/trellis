// R31 (v0.10.4) + R47 (v0.10.6): Cheng's four default rules, in every Trellis agent's system prompt (right after the persona,
// inside the frozen prefix). The owner's copy lives in <aux state>/rules.md; {{name}} is the agent's own name from
// the Welcome page (<state>/welcome.json, field "name"). Rule 4 is also enforced in code for chat replies (applyNamePrefix).
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_AGENT_NAME = "Kheira";
export const NAME_TOKEN = "{{name}}";
export const RULES_FILE = "rules.md";

export const DEFAULT_RULES_TEXT = `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "${NAME_TOKEN}: " (once only; never address the owner by name at the start).
`;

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
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return renderRules(DEFAULT_RULES_TEXT, readAgentName(stateDir));
  }
  return renderRules(text, readAgentName(stateDir));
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
 * R149: drops the agent's own name at the start of a reply, as the model writes it. Case does not matter, and the model may write the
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
 * Rule 4 in code: "<Name>: " in front of text shown to the owner, once.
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
