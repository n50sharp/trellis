// R31 (v0.10.4): Cheng's four default rules, in every Trellis agent's system prompt (right after the persona,
// inside the frozen prefix). The owner's copy lives in <aux state>/rules.md; {{name}} is the agent's own name from
// the Welcome page (<state>/welcome.json, field "name"). Rule 4 is also enforced in code for chat replies (applyNamePrefix).
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_AGENT_NAME = "Trellis";
export const NAME_TOKEN = "{{name}}";
export const RULES_FILE = "rules.md";

export const DEFAULT_RULES_TEXT = `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "${NAME_TOKEN}: ".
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

/** The name typed on the Welcome page; "Trellis" when none was entered yet (or the record is unreadable). */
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

/** Rule 4 in code: "<Name>: " in front of text shown to the owner, once. Empty text and JSON payloads stay as they are. */
export function applyNamePrefix(text: string, name: string): string {
  const n = name.trim() || DEFAULT_AGENT_NAME;
  const t = text.trimStart();
  if (t === "" || looksLikeJson(t)) return text;
  if (t.toLowerCase().startsWith(`${n.toLowerCase()}:`)) return text;
  return `${n}: ${t}`;
}
