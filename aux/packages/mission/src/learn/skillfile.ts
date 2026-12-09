// SKILL.md of a learned skill (R72): frontmatter the skills store and driversForApp already read (name, description,
// version, app_origins, app_kind), plus `learned: true`, the app name and the spoken name, and a body with the steps in
// words (for an agent that reads the skill) and as JSON (for a replay). Typed secrets are never in the file.
// Matches the driver skill shape in @trellis/skills driver.ts (E16-S07, E16-S20).
// v1.1.0 C3 (docs/78-v110-design.md 1 M5 "Format"): the readers here take both the old top-level keys and the Agent Skills
// form (learned, read_ops, ... under `metadata`; metadata wins, skills/src/spec.ts liftMetadata); buildSkillText writes the
// new form by default since v1.1.0 C3b (`form: "legacy"` writes the old top-level lines).

import { directWords } from "./direct.ts";
import { checkWords } from "./objective.ts";
import { applySkillBlanks } from "./params.ts";
import { testAdvice, testWords } from "./skilltest.ts";
import { toolStepWords, toolWords } from "./tool_way.ts";
import { liftMetadata, toSpecForm } from "../../../skills/src/spec.ts";
import { parseYaml } from "../../../skills/src/yaml.ts";
import { LearnError, type LearnedApp, type LearnedSkillData, type LearnedSkillInfo, type LearnStep, type MadeBy, type SkillShareFields, type SkillTest, type StoredSkill } from "./types.ts";

export const LEARNED_PREFIX = "learned-";
const NAME_MAX = 64;
export const JSON_FENCE = "```json trellis-learned";

export function slug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Skill id (the directory and frontmatter name; SKILL_NAME_RE of the store): learned-<app>-<spoken name>. */
export function skillId(app: LearnedApp, name: string): string {
  const a = slug(app.name) || slug(hostOf(app.origin)) || "app";
  const n = slug(name) || "skill";
  const room = NAME_MAX - LEARNED_PREFIX.length - 1;
  const aMax = Math.max(8, Math.min(a.length, Math.floor(room / 3)));
  const aa = a.slice(0, aMax).replace(/-+$/, "");
  const nn = n.slice(0, room - aa.length).replace(/-+$/, "");
  return `${LEARNED_PREFIX}${aa}-${nn}`;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return origin;
  }
}

export function titleOf(app: LearnedApp, name: string): string {
  return `${app.name}: ${name}`;
}

const q = (s: string): string => JSON.stringify(s);
/** The inside of a JSON string: how a text reads in the quoted frontmatter value. */
const esc = (s: string): string => JSON.stringify(s).slice(1, -1);

function targetWords(t: { role: string; name: string }): string {
  return t.name ? `${t.role || "element"} "${t.name}"` : "the element at the recorded spot";
}

export function stepWords(s: LearnStep): string {
  switch (s.kind) {
    case "click":
      return `Click ${targetWords(s.target)}${s.clicks && s.clicks > 1 ? ` (${s.clicks} times)` : ""}`;
    case "select":
      return `Choose ${targetWords(s.target)}`;
    case "type":
      if (s.secret) return `Type a secret value${s.target?.name ? ` into "${s.target.name}"` : ""} (not stored; ask the owner)`;
      return `Type ${q(s.text ?? "")}${s.target?.name ? ` into "${s.target.name}"` : ""}`;
    case "key":
      return `Press ${[...(s.modifiers ?? []), s.key].join("+")}`;
    case "scroll":
      return `Scroll ${s.dy > 0 ? "down" : s.dy < 0 ? "up" : s.dx > 0 ? "right" : "left"} by ${Math.round(Math.abs(s.dy || s.dx))} px`;
    case "navigate":
      return `Go to ${s.url}`;
  }
}

const descPrefix = (data: Pick<LearnedSkillData, "made_by">): string =>
  data.made_by === "source" ? "Read from the app's code" : "Learned by watching the owner";

/**
 * `id` keeps the folder name a skill already has (a renamed or shared skill is not named after its spoken name). The Agent
 * Skills form (v1.1.0 C3; the default since C3b): the same text with the Kheira keys under `metadata`, the body byte-identical.
 * `form: "legacy"` writes the old top-level lines.
 */
export function buildSkillText(data: LearnedSkillData, opts: { version?: string; id?: string; form?: "legacy" | "spec" } = {}): string {
  const text = legacyText(data, opts);
  return opts.form === "legacy" ? text : toSpecForm(text).text;
}

function legacyText(data: LearnedSkillData, opts: { version?: string; id?: string }): string {
  const title = titleOf(data.app, data.name);
  const description = data.made_by === "source"
    ? `${descPrefix(data)}: ${title}. Runs on ${data.app.origin}.`
    : `${descPrefix(data)}: ${title}. Steps are replayed on ${data.app.origin}; targets are found by role and name first.`;
  const words = data.steps.length === 0 && data.tool ? data.tool.steps.map((s, i) => `${i + 1}. ${toolStepWords(s)}`).join("\n") : data.steps.map((s, i) => `${i + 1}. ${stepWords(s)}`).join("\n");
  const runLine = `Run it by name ("${data.name}") with the learn API (POST /mission/api/learn/run), or do the steps below with pane_act: pane_snapshot first, click each target by its name (text), type, press and scroll as listed.`;
  return [
    "---",
    `name: ${opts.id ?? skillIdOf(data)}`,
    `description: ${q(description)}`,
    `version: ${opts.version ?? "0.1.0"}`,
    "learned: true",
    `app_name: ${q(data.app.name)}`,
    `spoken_name: ${q(data.name)}`,
    "app_origins:",
    `  - ${q(data.app.origin)}`,
    "app_kind: web",
    `read_ops: ${data.read_ops?.length ? JSON.stringify(data.read_ops) : "[]"}`,
    "---",
    "",
    `# ${title}`,
    "",
    runLine,
    "",
    ...(data.goal ? [...goalLines(data.goal), ""] : []),
    ...(data.inputs?.length ? [`Inputs: ${data.inputs.map((i) => `${i.name} (example: ${q(i.example)})`).join(", ")}`, ""] : []),
    ...(data.tool ? [toolLine(data.tool), ""] : []),
    ...(data.direct ? [`Direct way: ${directWords(data.direct)}. A run does this first (it changes only that part of the current address), checks the end state on the page, and uses the steps below only if the end state does not show within 5 seconds.`, ""] : []),
    ...(versionLine(data) ? [versionLine(data)!, ""] : []),
    ...(data.test ? [testLine(data.test), ""] : []),
    ...(data.aliases?.length ? [aliasLine(data.aliases), ""] : []),
    "## Steps",
    "",
    words || "(no steps)",
    "",
    "## Machine steps",
    "",
    JSON_FENCE,
    JSON.stringify(data),
    "```",
    "",
  ].join("\n");
}

/** The goal part of the skill file: the goal, its end state or done-check, and what to do when a step cannot be matched. */
function goalLines(g: NonNullable<LearnedSkillData["goal"]>): string[] {
  return [
    `Goal: ${g.text}`,
    ...(g.end ? [`End state to confirm: "${g.end.label}" shows on the page (read the page by role and name with pane_snapshot).`] : []),
    // R115: the done-check of an objective found by exploring (not a switch): the test run and any agent check it the same way
    ...(g.check && !g.end ? [`Done when: ${checkWords(g.check)} (read the page by role and name with pane_snapshot).`] : []),
    "If a step cannot be matched, the run stops with needs_agent: finish the goal yourself with pane_snapshot and pane_act, then say whether the end state is confirmed.",
  ];
}

/** R116: the line that says the skill uses the app's own tool first, and which steps look and which change. */
export function toolLine(way: NonNullable<LearnedSkillData["tool"]>): string {
  return `Tool way: ${toolWords(way)}. A run does this first (same site only, no sign-in sent); a step that changes something asks the owner before it is called.${way.steps.length > 0 ? ` Steps: ${way.steps.map((s) => `${s.tool} [${s.kind}]`).join(", ")}.` : ""}`;
}

/** D97: the line that says the steps were repaired by the agent (version 2 and up), and where the replaced version is kept. */
function versionLine(d: LearnedSkillData): string | undefined {
  const v = d.steps_version;
  if (!v || v < 2) return undefined;
  return `Steps version: ${v}.${d.repaired ? ` Updated ${d.repaired.at.slice(0, 10)} by the agent: ${d.repaired.why}.` : ""} The steps before are kept in references/steps-v${v - 1}.json.`;
}

const stepList = (d: LearnedSkillData): string => (d.steps.length === 0 && d.tool ? d.tool.steps.map((s, i) => `${i + 1}. ${toolStepWords(s)}`).join("\n") : d.steps.map((s, i) => `${i + 1}. ${stepWords(s)}`).join("\n")) || "(no steps)";

/**
 * D97: the skill file after a repair: the machine steps and the step list replaced, the end state line and the version and test run
 * lines brought up to date, the old direct way (an address change that no longer reached the goal) taken out. Throws when the file does
 * not hold the machine steps of `from` (it changed meanwhile), so the caller leaves the skill as it is.
 */
export function repairedText(text: string, from: LearnedSkillData, to: LearnedSkillData): string {
  const once = (t: string, a: string, b: string): string | undefined => {
    const i = t.indexOf(a);
    return i < 0 || t.indexOf(a, i + 1) >= 0 ? undefined : t.slice(0, i) + b + t.slice(i + a.length);
  };
  let t = once(text, JSON.stringify(from), JSON.stringify(to));
  if (t === undefined) throw new Error("the skill file changed while the agent worked");
  t = once(t, `## Steps\n\n${stepList(from)}\n\n## Machine steps`, `## Steps\n\n${stepList(to)}\n\n## Machine steps`) ?? t;
  if (from.goal?.end && to.goal?.end && from.goal.end.label !== to.goal.end.label) {
    t = once(t, `End state to confirm: "${from.goal.end.label}" shows`, `End state to confirm: "${to.goal.end.label}" shows`) ?? t;
  }
  // R115: the goal lines follow the new goal (an updated objective has a new done-check)
  if (from.goal && to.goal && goalLines(from.goal).join("\n") !== goalLines(to.goal).join("\n")) t = once(t, goalLines(from.goal).join("\n"), goalLines(to.goal).join("\n")) ?? t;
  t = t.replace(/^Tool way: .*\n\n/m, "").replace(/^Direct way: .*\n\n/m, "").replace(/^Steps version: .*\n\n/m, "").replace(/^Test run: .*\n\n/m, "");
  const lines = [to.tool ? toolLine(to.tool) : undefined, versionLine(to), to.test ? testLine(to.test) : undefined].filter((x): x is string => !!x).map((x) => `${x}\n\n`).join("");
  return once(t, "## Steps\n", `${lines}## Steps\n`) ?? t;
}

/** D102: the line that says what else the skill is called (the names of the duplicates merged into it). */
function aliasLine(a: string[]): string {
  return `Also called: ${a.join("; ")}.`;
}

/** D102: the exact pieces to patch to give a skill its other names (JSON block and the "Also called" line). */
export function aliasPatches(data: LearnedSkillData, aliases: string[]): Array<{ from: string; to: string }> {
  const next: LearnedSkillData = { ...data, aliases };
  return [
    { from: JSON.stringify(data), to: JSON.stringify(next) },
    data.aliases?.length ? { from: `${aliasLine(data.aliases)}\n`, to: `${aliasLine(aliases)}\n` } : { from: "## Steps\n", to: `${aliasLine(aliases)}\n\n## Steps\n` },
  ];
}

/** D102: the exact pieces to patch to file a skill under another app name (the title, the app name line, the description and the JSON). */
export function refilePatches(data: LearnedSkillData, appName: string): Array<{ from: string; to: string }> {
  const next: LearnedSkillData = { ...data, app: { ...data.app, name: appName } };
  const oldTitle = titleOf(data.app, data.name);
  const newTitle = titleOf(next.app, data.name);
  return [
    { from: `app_name: ${q(data.app.name)}`, to: `app_name: ${q(appName)}` },
    { from: `# ${oldTitle}\n`, to: `# ${newTitle}\n` },
    { from: `${descPrefix(data)}: ${esc(oldTitle)}.`, to: `${descPrefix(data)}: ${esc(newTitle)}.` },
    { from: JSON.stringify(data), to: JSON.stringify(next) },
  ];
}

/** D96: the line of the skill file that says how its test run went and what an agent may do with it. */
function testLine(t: SkillTest): string {
  return `Test run: ${testWords(t)}. ${testAdvice(t)}`;
}

/** D96: the exact pieces to patch to record a test result (the machine steps, and the Test run line). */
export function testPatches(data: LearnedSkillData, test: SkillTest): Array<{ from: string; to: string }> {
  const next: LearnedSkillData = { ...data, test };
  return [
    { from: JSON.stringify(data), to: JSON.stringify(next) },
    data.test ? { from: `${testLine(data.test)}\n`, to: `${testLine(test)}\n` } : { from: "## Steps\n", to: `${testLine(test)}\n\n## Steps\n` },
  ];
}

function skillIdOf(d: LearnedSkillData): string {
  return skillId(d.app, d.name);
}

/** v1.1.0 C3: the front matter read the way the skills loader reads it (metadata wins); null when it is not readable YAML. */
function frontOf(fm: string): { [k: string]: unknown } | null {
  try {
    return liftMetadata(parseYaml(fm));
  } catch {
    return null;
  }
}

/** `learned: true` at the top (old form) or under metadata (Agent Skills form). */
function isLearned(fm: string): boolean {
  const front = frontOf(fm);
  return front ? front["learned"] === true : /^learned:\s*true\s*$/m.test(fm);
}

/** read_ops under metadata (Agent Skills form), else the top-level line (old form, read as before). */
function readOpsOf(fm: string): unknown[] {
  const meta = frontOf(fm)?.["metadata"];
  const ops = meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>)["read_ops"] : undefined;
  return Array.isArray(ops) ? ops : extractReadOps(fm);
}

function extractReadOps(fm: string): unknown[] {
  const lines = fm.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^read_ops:\s*(.*)$/.exec(lines[i]!);
    if (!m) continue;
    const inline = m[1]!.trim();
    if (inline.startsWith("[")) {
      try {
        const parsed = JSON.parse(inline);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // fall through to simple comma split
      }
      const inner = inline.slice(1, inline.endsWith("]") ? -1 : inline.length).trim();
      if (!inner) return [];
      return inner.split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    }
    if (inline !== "") return [];
    const out: unknown[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^\s+-\s+(.+)$/.exec(lines[j]!);
      if (!item) break;
      const val = item[1]!.trim();
      try {
        out.push(JSON.parse(val));
      } catch {
        out.push(val.replace(/^["']|["']$/g, ""));
      }
    }
    return out;
  }
  return [];
}

/** The text of the machine-steps JSON block of a learned SKILL.md; null when there is none. */
export function skillJson(text: string): string | null {
  const f = text.indexOf(JSON_FENCE);
  if (f < 0) return null;
  const start = text.indexOf("\n", f) + 1;
  const end = text.indexOf("\n```", start);
  return end < 0 ? null : text.slice(start, end);
}

export const MADE_BY: readonly MadeBy[] = ["explore", "watch", "learn_api", "source", "repair"];

/** R134: the sharing fields of a skill that are well formed (a bad or hand-edited value is left out, never passed on). */
export function shareFields(d: Record<string, unknown> | LearnedSkillData): SkillShareFields {
  const { uid, content_sha, made_on, made_by } = d as Record<string, unknown>;
  return {
    ...(typeof uid === "string" && /^[0-9a-f]{32}$/.test(uid) ? { uid } : {}),
    ...(typeof content_sha === "string" && /^[0-9a-f]{64}$/.test(content_sha) ? { content_sha } : {}),
    ...(typeof made_on === "string" && /^[^\u0000-\u001f]{1,100}$/.test(made_on) ? { made_on } : {}),
    ...(MADE_BY.includes(made_by as MadeBy) ? { made_by: made_by as MadeBy } : {}),
  };
}

/** R134: the exact piece to patch to stamp an existing skill with its sharing fields. */
export function sharePatches(data: LearnedSkillData, fields: SkillShareFields): Array<{ from: string; to: string }> {
  return [{ from: JSON.stringify(data), to: JSON.stringify({ ...data, ...fields }) }];
}

/** Reads a learned skill file; null when the text is not one (no `learned: true` or no JSON block). */
export function parseSkillText(s: StoredSkill): { info: LearnedSkillInfo; data: LearnedSkillData } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s.text);
  if (!m || !isLearned(m[1]!)) return null;
  const json = skillJson(s.text);
  if (json === null) return null;
  let data: LearnedSkillData;
  try {
    data = JSON.parse(json) as LearnedSkillData;
  } catch {
    return null;
  }
  if (!data || data.v !== 1 || !Array.isArray(data.steps) || !data.app || typeof data.name !== "string") return null;
  // R112b: existing skills saved before blanks existed get their blanks the first time they are loaded (no re-record)
  if (data.inputs === undefined) data = applySkillBlanks(data);
  const info: LearnedSkillInfo = {
    id: s.id,
    title: titleOf(data.app, data.name),
    name: data.name,
    app: data.app,
    steps: data.steps.length,
    read_ops: readOpsOf(m[1]!),
    ...(data.inputs?.length ? { inputs: data.inputs } : {}),
    ...(data.test ? { test: data.test } : {}),
    ...(data.aliases?.length ? { aliases: data.aliases } : {}),
    ...(data.tool ? { uses_tool: true, tool_words: toolWords(data.tool) } : {}),
    test_words: testWords(data.test),
    ...shareFields(data),
    ...(s.updated_at ? { updated_at: s.updated_at } : {}),
  };
  return { info, data };
}

/** R112b: patches to persist derived blanks onto a pre-R112b skill's SKILL.md on first load, so disk matches loaded data. */
export function legacyBlankPatches(s: StoredSkill): Array<{ from: string; to: string }> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(s.text);
  if (!m || !isLearned(m[1]!)) return [];
  const f = s.text.indexOf(JSON_FENCE);
  if (f < 0) return [];
  const start = s.text.indexOf("\n", f) + 1;
  const end = s.text.indexOf("\n```", start);
  if (end < 0) return [];
  let raw: LearnedSkillData;
  try {
    raw = JSON.parse(s.text.slice(start, end)) as LearnedSkillData;
  } catch {
    return [];
  }
  if (!raw || raw.v !== 1 || !Array.isArray(raw.steps) || !raw.app || typeof raw.name !== "string" || raw.inputs !== undefined) return [];
  const blanked = applySkillBlanks(raw);
  if (!blanked.inputs?.length) return [];
  const patches: Array<{ from: string; to: string }> = [];
  if (raw.name !== blanked.name) {
    const oldTitle = titleOf(raw.app, raw.name);
    const newTitle = titleOf(blanked.app, blanked.name);
    patches.push(
      { from: `spoken_name: ${q(raw.name)}`, to: `spoken_name: ${q(blanked.name)}` },
      { from: `# ${oldTitle}\n`, to: `# ${newTitle}\n` },
      { from: `${descPrefix(raw)}: ${esc(oldTitle)}.`, to: `${descPrefix(raw)}: ${esc(newTitle)}.` },
      { from: `Run it by name ("${raw.name}")`, to: `Run it by name ("${blanked.name}")` },
    );
    if (raw.goal && blanked.goal && raw.goal.text !== blanked.goal.text) {
      patches.push({ from: `Goal: ${raw.goal.text}\n`, to: `Goal: ${blanked.goal.text}\n` });
    }
  }
  patches.push({ from: JSON.stringify(raw), to: JSON.stringify(blanked) });
  if (!s.text.includes("\nInputs: ")) {
    const inputsLine = `Inputs: ${blanked.inputs.map((i) => `${i.name} (example: ${q(i.example)})`).join(", ")}`;
    patches.push({ from: "## Steps\n", to: `${inputsLine}\n\n## Steps\n` });
  }
  return patches.filter((p) => s.text.split(p.from).length === 2);
}

/** The two exact pieces to patch to rename a learned skill (the store patches one unique string at a time). */
export function renamePatches(data: LearnedSkillData, nextName: string): Array<{ from: string; to: string }> {
  // D94: the goal's words follow the spoken name
  const next: LearnedSkillData = { ...data, name: nextName, ...(data.goal ? { goal: { ...data.goal, text: nextName } } : {}) };
  const oldTitle = titleOf(data.app, data.name);
  const newTitle = titleOf(data.app, nextName);
  return [
    { from: `spoken_name: ${q(data.name)}`, to: `spoken_name: ${q(nextName)}` },
    { from: `# ${oldTitle}\n`, to: `# ${newTitle}\n` },
    { from: JSON.stringify(data), to: JSON.stringify(next) },
    { from: `${descPrefix(data)}: ${esc(oldTitle)}.`, to: `${descPrefix(data)}: ${esc(newTitle)}.` },
    { from: `Run it by name ("${data.name}")`, to: `Run it by name ("${nextName}")` },
    ...(data.goal ? [{ from: `Goal: ${data.goal.text}\n`, to: `Goal: ${nextName}\n` }] : []),
  ];
}

export function cleanName(raw: unknown): string {
  const s = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (s === "") throw new LearnError("E_BAD_REQUEST", "give the skill a name, for example: show cloud layer");
  if (s.length > 80) throw new LearnError("E_BAD_REQUEST", "the skill name is longer than 80 characters");
  if (/[\u0000-\u001f]/.test(s)) throw new LearnError("E_BAD_REQUEST", "the skill name has control characters");
  return s;
}
