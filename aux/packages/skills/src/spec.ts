// Agent Skills format for SKILL.md (v1.1.0 card C3; docs/78-v110-design.md section 1 M5 "Format", section 2 C3).
//
// Sources (reuse first):
// - Hermes Agent tools/skill_manager_tool.py (MIT, Nous Research): _validate_name / _check_identifier (MAX_NAME_LENGTH 64,
//   name required), _validate_frontmatter (front matter must open with ---, close, be a mapping, carry name and description,
//   MAX_DESCRIPTION_LENGTH 1024, and have instructions after it). Ported to TypeScript as validateSkill below.
// - agentskills.io specification (Apache-2.0): the top-level fields (name, description, license, compatibility, allowed-tools,
//   metadata), the name rule (lowercase a-z, 0-9 and single hyphens, not at the start or end, equal to the folder),
//   compatibility up to 500 characters, file references one level deep from SKILL.md, SKILL.md under 500 lines.
//
// Kheira's own keys (learned, pinned, version, ...) belong under `metadata`. The reader (loader.ts parseSkillText) takes both
// forms through liftMetadata, metadata winning, so every old skill and every Hermes skill loads unchanged. toSpecForm is the
// one-off migration of a SKILL.md into the new form: it moves those keys line by line, so the body and every other line stay
// byte-identical (the R141 "Test run:" status and the learned skill's content_sha live in the body).

import path from "node:path";
import { parseYaml, splitFrontmatter, type YamlValue } from "./yaml.ts";

type FrontMatter = { [k: string]: YamlValue };

/**
 * Kheira's top-level keys that move under `metadata` (design M5 list, plus app_name and app_kind, which learned, explore and
 * app-driver skills also write at the top). `stale` is not here: it leaves the file for the state sidecar (card C5).
 */
export const KHEIRA_KEYS: readonly string[] = ["learned", "pinned", "version", "explore_method", "spoken_name", "read_ops", "platforms", "app_origins", "app_name", "app_kind"];

/** The top-level fields of the Agent Skills format. */
export const SPEC_KEYS: readonly string[] = ["name", "description", "license", "compatibility", "allowed-tools", "metadata"];

export const NAME_MAX = 64;
export const DESCRIPTION_MAX = 1024;
export const COMPATIBILITY_MAX = 500;
export const SKILL_MD_MAX_LINES = 500;
/** agentskills.io: lowercase letters, digits and single hyphens, not at the start or the end. */
const SPEC_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isMap(v: YamlValue | undefined): v is FrontMatter {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * The front matter as Kheira reads it: each Kheira key found under `metadata` is also set at the top, over a top-level key of
 * the same name (metadata wins). `metadata` itself and every other key stay as written. Returns `fm` itself when nothing moves.
 */
export function liftMetadata(fm: FrontMatter): FrontMatter {
  const meta = fm["metadata"];
  if (!isMap(meta)) return fm;
  let out: FrontMatter | null = null;
  for (const k of KHEIRA_KEYS) {
    if (!Object.hasOwn(meta, k)) continue;
    out ??= { ...fm };
    out[k] = meta[k]!;
  }
  return out ?? fm;
}

export interface SkillProblem {
  /** error: the skill does not follow the format; warning: worth fixing, still fine. */
  level: "error" | "warning";
  /** The front-matter key or part of the file: name, description, frontmatter, body, references, lines, or a top-level key. */
  field: string;
  /** Plain words for the owner and the agent. */
  message: string;
}

export function specOk(problems: readonly SkillProblem[]): boolean {
  return problems.every((p) => p.level !== "error");
}

/** Code points, as Hermes len() counts them. */
const chars = (s: string): number => [...s].length;

/** Relative file links in the body (`[text](target)`), without a scheme, an anchor-only link or an absolute path. */
function fileLinks(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g)) {
    const t = m[1]!.replace(/[#?].*$/, "");
    if (t === "" || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("/")) continue;
    out.push(t);
  }
  return out;
}

/**
 * Checks one SKILL.md against the Agent Skills format. `folder` (or the basename of `path`, the skill directory) is the folder
 * name the skill's `name` must equal. Pure and synchronous; never throws.
 */
export function validateSkill(skill: { text: string; folder?: string; path?: string }): SkillProblem[] {
  const out: SkillProblem[] = [];
  const err = (field: string, message: string) => out.push({ level: "error", field, message });
  const warn = (field: string, message: string) => out.push({ level: "warning", field, message });

  const split = splitFrontmatter(skill.text.replace(/^﻿/, ""));
  if (!split) {
    err("frontmatter", "SKILL.md must start with front matter between two --- lines (name and description).");
    return out;
  }
  let fm: FrontMatter;
  try {
    fm = parseYaml(split.yaml);
  } catch (e) {
    err("frontmatter", `the front matter cannot be read: ${(e as Error).message}`);
    return out;
  }
  const folder = skill.folder ?? (skill.path ? path.basename(path.basename(skill.path) === "SKILL.md" ? path.dirname(skill.path) : skill.path) : undefined);

  const name = fm["name"];
  if (typeof name !== "string" || name.trim() === "") err("name", "the skill needs a name.");
  else {
    if (chars(name) > NAME_MAX) err("name", `the name is longer than ${NAME_MAX} characters.`);
    else if (!SPEC_NAME_RE.test(name)) err("name", `the name ${JSON.stringify(name)} may use only a-z, 0-9 and single hyphens, not at the start or the end.`);
    if (folder !== undefined && name !== folder) err("name", `the name ${JSON.stringify(name)} differs from its folder ${JSON.stringify(folder)}.`);
  }

  const description = fm["description"];
  if (typeof description !== "string" || description.trim() === "") err("description", "the skill needs a description (what it does and when to use it).");
  else if (chars(description) > DESCRIPTION_MAX) err("description", `the description is longer than ${DESCRIPTION_MAX} characters (${chars(description)}).`);

  const compat = fm["compatibility"];
  if (compat !== undefined && (typeof compat !== "string" || chars(compat) > COMPATIBILITY_MAX)) err("compatibility", `compatibility must be text of at most ${COMPATIBILITY_MAX} characters.`);
  if (fm["metadata"] !== undefined && fm["metadata"] !== null && !isMap(fm["metadata"])) err("metadata", "metadata must be a map of keys and values.");
  if (fm["allowed-tools"] !== undefined && typeof fm["allowed-tools"] !== "string") warn("allowed-tools", "allowed-tools is usually one line of tool names separated by spaces.");

  for (const k of Object.keys(fm)) {
    if (SPEC_KEYS.includes(k)) continue;
    if (KHEIRA_KEYS.includes(k)) err(k, `${k} is a Kheira key at the top of the front matter (old form); it belongs under metadata.`);
    else warn(k, `${k} is not an Agent Skills field; keep it under metadata.`);
  }

  if (split.body.trim() === "") err("body", "SKILL.md has no instructions after the front matter.");
  for (const link of fileLinks(split.body)) {
    const segs = link.replace(/^\.\//, "").split("/").filter((s) => s !== "" && s !== ".");
    if (segs.includes("..")) warn("references", `the link ${link} points outside the skill folder.`);
    else if (segs.length > 2) err("references", `the link ${link} is more than one level deep; keep files one level down, like references/guide.md.`);
  }

  const lines = skill.text.split("\n").length - (skill.text.endsWith("\n") ? 1 : 0);
  if (lines > SKILL_MD_MAX_LINES) warn("lines", `SKILL.md has ${lines} lines; keep it under ${SKILL_MD_MAX_LINES} and move details to references/.`);
  return out;
}

export class SpecFormError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpecFormError";
  }
}

interface Entry {
  /** Top-level key, or null for a top-level comment or the lines before the first key. */
  key: string | null;
  lines: string[];
}

const KEY_RE = /^(?:"([^"]*)"|'([^']*)'|([^\s#'"\-][^:]*?|-[^\s:][^:]*?))[ \t]*:(?:[ \t]|$)/;

/** Splits front-matter YAML lines into top-level entries: a key line and every indented, list or blank line after it. */
function entries(lines: string[]): Entry[] {
  const out: Entry[] = [];
  for (const line of lines) {
    const top = line !== "" && line[0] !== " " && line[0] !== "\t";
    if (top && line.startsWith("#")) {
      out.push({ key: null, lines: [line] });
      continue;
    }
    if (top && !/^-(?:[ \t]|$)/.test(line)) {
      const m = KEY_RE.exec(line);
      if (m) {
        out.push({ key: m[1] ?? m[2] ?? m[3]!, lines: [line] });
        continue;
      }
    }
    if (out.length === 0) out.push({ key: null, lines: [] });
    out[out.length - 1]!.lines.push(line);
  }
  return out;
}

/** Indent of the first child line of a block entry (spaces), or null when it has none. */
function childIndent(e: Entry): number | null {
  for (const l of e.lines.slice(1)) {
    if (l.trim() === "" || l.trimStart().startsWith("#")) continue;
    return l.length - l.trimStart().length;
  }
  return null;
}

/** The value Kheira reads for each key of `fm` other than metadata, and metadata's non-Kheira keys: must not change in a rewrite. */
function meaning(fm: FrontMatter): string {
  const lifted = liftMetadata(fm);
  const meta = isMap(fm["metadata"]) ? fm["metadata"] : {};
  const top: FrontMatter = {};
  for (const [k, v] of Object.entries(lifted)) if (k !== "metadata") top[k] = v;
  const rest: FrontMatter = {};
  for (const [k, v] of Object.entries(meta)) if (!KHEIRA_KEYS.includes(k)) rest[k] = v;
  const sort = (o: FrontMatter) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return JSON.stringify([sort(top), sort(rest)]);
}

/**
 * Rewrites the front matter of a SKILL.md text into the Agent Skills form: every top-level Kheira key moves under `metadata`
 * (appended to an existing block `metadata`, or a new `metadata:` at the end). A top-level key that metadata already has is
 * dropped (metadata wins, as the reader does). Every other line, the closing --- and the body stay byte-identical. Returns
 * the text unchanged and `moved: []` when there is nothing to move. Throws SpecFormError when the text has no front matter,
 * the front matter cannot be read, `metadata` is written inline (`{...}`) or is a list, or the result would read differently.
 */
export function toSpecForm(text: string): { text: string; moved: string[] } {
  const split = splitFrontmatter(text);
  if (!split) throw new SpecFormError("SKILL.md has no front matter");
  let before: FrontMatter;
  try {
    before = parseYaml(split.yaml);
  } catch (e) {
    throw new SpecFormError(`the front matter cannot be read: ${(e as Error).message}`);
  }
  const eol = split.yaml.includes("\r\n") ? "\r\n" : "\n";
  const trailing = split.yaml.endsWith(eol) ? eol : "";
  const lines = (trailing ? split.yaml.slice(0, -eol.length) : split.yaml).split(/\r?\n/);
  const all = entries(lines);
  const moving = all.filter((e) => e.key !== null && KHEIRA_KEYS.includes(e.key));
  if (moving.length === 0) return { text, moved: [] };

  const metaAt = all.findIndex((e) => e.key === "metadata");
  const meta = metaAt >= 0 ? all[metaAt]! : null;
  let indent = 2;
  const have = new Set<string>();
  if (meta) {
    const rest = meta.lines[0]!.replace(/^metadata[ \t]*:/, "").replace(/(^|[ \t])#.*$/, "").trim();
    const kids = childIndent(meta);
    if (rest !== "" && !/^(\{\s*\}|null|~)$/.test(rest)) throw new SpecFormError("metadata is written on one line ({...}); write it as a block first");
    if (rest !== "" && kids !== null) throw new SpecFormError("metadata has both a value and a block");
    if (rest !== "") meta.lines[0] = "metadata:";
    if (kids !== null) {
      if (meta.lines.some((l, i) => i > 0 && l.length - l.trimStart().length === kids && /^-(?:[ \t]|$)/.test(l.trimStart()))) throw new SpecFormError("metadata is a list, not a map");
      indent = kids;
    }
    if (isMap(before["metadata"])) for (const k of Object.keys(before["metadata"])) have.add(k);
  }

  const pad = " ".repeat(indent);
  const added: string[] = [];
  const moved: string[] = [];
  for (const e of moving) {
    moved.push(e.key!);
    if (have.has(e.key!)) continue; // metadata wins: the top-level copy goes
    have.add(e.key!);
    for (const l of e.lines) added.push(l === "" ? l : pad + l);
  }
  const kept = all.filter((e) => !moving.includes(e));
  if (meta) {
    // after the last non-blank line of the metadata block (its trailing blank lines stay after it)
    let end = meta.lines.length;
    while (end > 1 && meta.lines[end - 1]!.trim() === "") end--;
    meta.lines.splice(end, 0, ...added);
  } else {
    kept.push({ key: "metadata", lines: ["metadata:", ...added] });
  }
  const yaml = kept.flatMap((e) => e.lines).join(eol) + trailing;

  let after: FrontMatter;
  try {
    after = parseYaml(yaml);
  } catch (e) {
    throw new SpecFormError(`the rewrite would not read back: ${(e as Error).message}`);
  }
  if (meaning(after) !== meaning(before) || Object.keys(after).some((k) => KHEIRA_KEYS.includes(k))) throw new SpecFormError("the rewrite would change what the skill says; left as it is");
  const yamlStart = /^\uFEFF?---[ \t]*\r?\n/.exec(text)![0].length; // splitFrontmatter: head = this fence + yaml + closing fence
  return { text: text.slice(0, yamlStart) + yaml + text.slice(yamlStart + split.yaml.length), moved };
}

