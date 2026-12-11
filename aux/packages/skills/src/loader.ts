// SKILL.md loader and prompt skill index (card T032 item 1).
// Implements docs/spec/03-architecture.md A6 (skills loaded unchanged, name and description in the prompt, bodies
// on demand), story E02-S02, and schema/v1/aux-api.json `transport.agent_files` (skills in $HOME/skills/<name>/,
// archive $HOME/skills/.archive/, backups $HOME/skills/.backup/) and `skills.list` result shape.
//
// Loading never writes: the user's files stay byte-identical. A skill without a frontmatter `version` gets its
// version from the counter file `<skills dir>/.versions.json`, which only the skill tools write.
//
// v1.1.0 C3 (docs/78-v110-design.md 1 M5 "Format"): Kheira's own keys (learned, pinned, version, ...) may sit at the top
// (old form) or under `metadata` (Agent Skills form). parseSkillText reads both through spec.ts liftMetadata, metadata
// winning, so `frontmatter["learned"]` etc. mean the same for every caller and every Hermes skill loads unchanged.

import fsp from "node:fs/promises";
import path from "node:path";
import { parseYaml, splitFrontmatter, type YamlValue } from "./yaml.ts";
import { liftMetadata } from "./spec.ts";
import { readUsage, usageFile } from "./usage.ts";

// The Agent Skills format API (v1.1.0 C3), exported from here because index.ts re-exports this file.
export { DESCRIPTION_MAX, KHEIRA_KEYS, NAME_MAX, SPEC_KEYS, SpecFormError, liftMetadata, specOk, toSpecForm, validateSkill, type SkillProblem } from "./spec.ts";

export interface Skill {
  name: string;
  description: string;
  /** Frontmatter `version`, else the `.versions.json` counter as a string, else null. */
  version: string | null;
  /** Frontmatter `pinned: true` or listed in `<skills dir>/.pinned`. Pinned skills are never archived. */
  pinned: boolean;
  /** Absolute path of the skill directory. */
  path: string;
  /** Files under the skill directory, relative, `/`-separated, sorted (SKILL.md included). */
  files: string[];
  /** The whole frontmatter, unknown keys kept; Kheira keys under `metadata` also set at the top (metadata wins; spec.ts liftMetadata). */
  frontmatter: { [k: string]: YamlValue };
  /** True when the skill comes from the node's shared skills folder (set by SkillStore; listed first in the index). */
  shared?: boolean;
  /** R141: a learned skill's last test run on this machine (its "Test run:" line); absent for any other skill. */
  learnedStatus?: LearnedTestStatus;
  /** v1.1.2 M11: true when this workflow skill is still a candidate (shown with `(new)` in the skill index). */
  candidate?: boolean;
}

/** R141: what the last test run of a learned skill on this machine said. */
export type LearnedTestStatus = "working" | "not working yet" | "untested";

/** R141: the "Test run:" line of a learned skill's SKILL.md (written by @trellis/mission learn/skillfile.ts); none = untested. */
export function learnedTestStatus(body: string): LearnedTestStatus {
  const said = /^Test run: (working|not working yet)\b/m.exec(body)?.[1];
  return said === "working" || said === "not working yet" ? said : "untested";
}

/**
 * R141 (Cheng: "a lot of skills that I not sure it working ... without causing confusion to the agents"): a learned skill is offered to
 * agents (skill index, skills_list, the learned skills of the owner's app) only when its last test run on this machine worked. Untested and
 * not-working ones stay on the Learned skills page, marked, and are tested there. Every other skill (including M11 candidates) is offered.
 */
export function offeredToAgents(s: { frontmatter?: { [k: string]: YamlValue }; learnedStatus?: LearnedTestStatus; candidate?: boolean }): boolean {
  if (s.frontmatter?.["learned"] !== true) return true;
  return s.learnedStatus === "working";
}

/**
 * v1.1.2 M11 (06-v1.1.2-design.md decision 4): true when a skill is an unkept workflow candidate (explicit flag / usage sidecar,
 * or frontmatter `metadata.candidate: true` / `metadata.state: candidate` when loaded without a sidecar).
 */
export function isCandidateSkill(s: { candidate?: boolean; frontmatter?: { [k: string]: YamlValue } }): boolean {
  if (typeof s.candidate === "boolean") return s.candidate;
  const fm = s.frontmatter;
  if (!fm) return false;
  const meta = fm["metadata"] && typeof fm["metadata"] === "object" && !Array.isArray(fm["metadata"]) ? (fm["metadata"] as Record<string, unknown>) : undefined;
  const state = meta?.["state"] ?? fm["state"];
  const cand = meta?.["candidate"] ?? fm["candidate"];
  return cand === true || state === "candidate";
}

export interface InvalidSkill {
  path: string;
  reason: string;
}

export interface LoadResult {
  skills: Skill[];
  invalid: InvalidSkill[];
}

export const SKILL_FILE = "SKILL.md";
export const ARCHIVE_DIR = ".archive";
export const BACKUP_DIR = ".backup";
export const PIN_FILE = ".pinned";
export const VERSIONS_FILE = ".versions.json";
/**
 * Sub-directories of a skill that `write_file` may write (Hermes and Agent Skills layout). `ops` (R75-3) holds the learned
 * app ops of an app-driver skill: ops/<op>.json. A file there is not trusted because it was written: loadAppOps (ops.ts)
 * checks every op again when the skill is loaded (own host, no writes, no secrets, injection scan).
 */
export const SKILL_SUBDIRS = ["scripts", "references", "templates", "assets", "ops"] as const;
/** Category directories (Hermes `skills/<category>/<name>/`) are followed this many levels deep. */
const MAX_DEPTH = 2;

/** The parsed SKILL.md: frontmatter object (old and metadata form read alike, liftMetadata) and body. Throws with a reason when invalid. */
export function parseSkillText(text: string): { frontmatter: { [k: string]: YamlValue }; head: string; body: string; name: string; description: string } {
  const split = splitFrontmatter(text);
  if (!split) throw new Error("SKILL.md has no YAML frontmatter (--- ... ---)");
  let fm: { [k: string]: YamlValue };
  try {
    fm = liftMetadata(parseYaml(split.yaml));
  } catch (err) {
    throw new Error(`frontmatter: ${(err as Error).message}`);
  }
  const name = fm["name"];
  const description = fm["description"];
  if (typeof name !== "string" || name.trim() === "") throw new Error("frontmatter needs a non-empty string `name`");
  if (typeof description !== "string" || description.trim() === "") throw new Error("frontmatter needs a non-empty string `description`");
  return { frontmatter: fm, head: split.head, body: split.body, name: name.trim(), description };
}

/** Names in `<skills dir>/.pinned` (one per line, `#` comments). */
export async function readPinList(dir: string): Promise<Set<string>> {
  let text: string;
  try {
    text = await fsp.readFile(path.join(dir, PIN_FILE), "utf8");
  } catch {
    return new Set();
  }
  return new Set(
    text
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*/, "").trim())
      .filter(Boolean),
  );
}

export async function readVersions(dir: string): Promise<Record<string, number>> {
  try {
    const v = JSON.parse(await fsp.readFile(path.join(dir, VERSIONS_FILE), "utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const out: Record<string, number> = {};
      for (const [k, n] of Object.entries(v)) if (typeof n === "number" && Number.isInteger(n) && n >= 0) out[k] = n;
      return out;
    }
  } catch {
    // absent or broken: no counters
  }
  return {};
}

function fmVersion(fm: { [k: string]: YamlValue }): string | null {
  const v = fm["version"];
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  if (typeof v === "number") return String(v);
  return null;
}

async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, rel: string): Promise<void> {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  }
  await walk(root, "");
  return out.sort(cmp);
}

/** Code-unit comparison: the same order on every machine and locale. */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reads one skill directory. Throws with a reason when it is not a valid skill. */
export async function loadSkillDir(skillDir: string, pins?: Set<string>, versions?: Record<string, number>): Promise<Skill> {
  const text = await fsp.readFile(path.join(skillDir, SKILL_FILE), "utf8");
  const p = parseSkillText(text);
  const counter = versions?.[p.name];
  return {
    name: p.name,
    description: p.description,
    version: fmVersion(p.frontmatter) ?? (counter !== undefined ? String(counter) : null),
    pinned: p.frontmatter["pinned"] === true || (pins?.has(p.name) ?? false),
    path: skillDir,
    files: await listFiles(skillDir),
    frontmatter: p.frontmatter,
    ...(p.frontmatter["learned"] === true ? { learnedStatus: learnedTestStatus(p.body) } : {}),
    ...(isCandidateSkill({ frontmatter: p.frontmatter }) ? { candidate: true } : {}),
  };
}

/**
 * Loads every skill under `dir` (`<dir>/<name>/SKILL.md`, or one category level deeper as in Hermes).
 * `enabled` (profile `skills[]`): when non-empty, only those names are returned. Directories starting with `.`
 * (`.archive`, `.backup`) are ignored. Invalid skills and duplicate names are reported in `invalid`, never thrown.
 */
export async function loadSkills(dir: string, enabled?: readonly string[]): Promise<LoadResult> {
  const skills: Skill[] = [];
  const invalid: InvalidSkill[] = [];
  const pins = await readPinList(dir);
  const versions = await readVersions(dir);
  const usage = await readUsage(usageFile(dir));
  const want = enabled && enabled.length > 0 ? new Set(enabled) : null;
  const seen = new Map<string, string>();

  async function scan(d: string, depth: number): Promise<void> {
    let entries;
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch (err: any) {
      if (err?.code === "ENOENT" && depth === 0) return; // no skills dir yet
      invalid.push({ path: d, reason: `cannot read directory: ${err?.message ?? err}` });
      return;
    }
    entries.sort((a, b) => cmp(a.name, b.name));
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const sub = path.join(d, e.name);
      let hasSkill = false;
      try {
        hasSkill = (await fsp.stat(path.join(sub, SKILL_FILE))).isFile();
      } catch {
        hasSkill = false;
      }
      if (!hasSkill) {
        if (depth + 1 < MAX_DEPTH) await scan(sub, depth + 1);
        continue;
      }
      try {
        const s = await loadSkillDir(sub, pins, versions);
        const u = usage[s.name];
        if (u !== undefined) s.candidate = u.state === "candidate";
        const prev = seen.get(s.name);
        if (prev) {
          invalid.push({ path: sub, reason: `duplicate skill name ${JSON.stringify(s.name)} (first at ${prev})` });
          continue;
        }
        seen.set(s.name, sub);
        if (want && !want.has(s.name)) continue;
        skills.push(s);
      } catch (err) {
        invalid.push({ path: sub, reason: (err as Error).message });
      }
    }
  }
  await scan(dir, 0);
  skills.sort((a, b) => cmp(a.name, b.name));
  return { skills, invalid };
}

/** One line of description text: whitespace runs (including newlines of folded blocks) become one space. */
function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * The skill index for the stable prompt prefix: only name and description per skill, sorted by name, so the
 * bytes do not change unless a skill's name or description does (ADR-005 cached prefix). Empty string when
 * there are no skills.
 */
export function skillIndex(all: readonly (Pick<Skill, "name" | "description" | "shared"> & Partial<Pick<Skill, "frontmatter" | "learnedStatus" | "candidate">>)[]): string {
  // R141: a learned skill that is untested or not working is not offered (offeredToAgents)
  const skills = all.filter(offeredToAgents);
  if (skills.length === 0) return "";
  // Shared skills (one folder per node) first, then the agent's own; each group sorted by name.
  const sorted = [...skills].sort((a, b) => Number(!!b.shared) - Number(!!a.shared) || cmp(a.name, b.name));
  const lines = sorted.map((s) => `- ${oneLine(s.name)}${isCandidateSkill(s) ? " (new)" : ""}: ${oneLine(s.description)}`);
  return `<skills>\nSkills you can load by name before a task they fit (only name and description shown here):\n${lines.join("\n")}\n${SKILLS_GUIDANCE}\n</skills>`;
}

/**
 * Short rules at the end of the skills index block (Hermes build_skills_system_prompt and memory guidance).
 * Part of the frozen prompt prefix, so keep it constant text.
 */
export const SKILLS_GUIDANCE = [
  "Rules for skills and memory:",
  "- Before a task, scan the skills above. If one matches even partly, open it with skill_view and follow it.",
  "- After a hard task (several tries, a fix that needed discovery, or a workflow worth repeating), save the steps with skill_manage (create, or patch an existing skill). Skills you create are shared with the other agents on this node.",
  "- Save durable facts (how this machine or project works) with memory. Save the owner's preferences and how they like things done with notes.",
].join("\n");

/** One row of the `skills.list` result (schema/v1/aux-api.json). */
export interface SkillListRow {
  name: string;
  description: string;
  version: string | null;
  pinned: boolean;
  state: "active" | "archived";
  path: string;
}

/** Rows for aux.v1 / bus `skills.list`: active skills (honouring `enabled`) then archived ones. */
export async function skillsListRows(dir: string, enabled?: readonly string[]): Promise<SkillListRow[]> {
  const { skills } = await loadSkills(dir, enabled);
  const rows: SkillListRow[] = skills.map((s) => ({ name: s.name, description: s.description, version: s.version, pinned: s.pinned, state: "active", path: s.path }));
  const archiveRoot = path.join(dir, ARCHIVE_DIR);
  let entries: string[] = [];
  try {
    entries = (await fsp.readdir(archiveRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort(cmp);
  } catch {
    entries = [];
  }
  for (const e of entries) {
    try {
      const s = await loadSkillDir(path.join(archiveRoot, e));
      rows.push({ name: s.name, description: s.description, version: s.version, pinned: false, state: "archived", path: s.path });
    } catch {
      // a broken archived skill is not listed
    }
  }
  return rows;
}
