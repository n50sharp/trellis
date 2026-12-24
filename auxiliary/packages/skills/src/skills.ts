// Skill tools, toolset "skills": skills_list, skill_view, skill_manage, and `/skill-name`.
// Implements docs/spec/03-architecture.md A6, stories E02-S02 (body on demand, `/skill-name` as a user message)
// and E02-S03 (create, patch, write_file, archive; pinned skills never archived; archive, never delete; backup
// before a change to more than one file; every write a ledger event first), docs/spec/05-design.md `skill_write`
// payload {skill, op, diff_ref, version} and section 6.1 `ToolSpec` (shape of @trellis/tools registry.ts).
// Writes are scanned for injection (E10-S06, scan.ts) and refused with E_POLICY_FORBID.
//
// Order of every write: validate, scan, compute the new bytes in memory, append `skill_write` (a failed append
// throws before any file changes), back up when more than one file in the skill changes, then write each file
// atomically (temp + rename).
//
// List() keeps its answer until a skills folder or a SKILL.md changes (the agent
// lists the skills on every turn). The change stamp is ported from Hermes agent utils/files.py (MIT): file_signature and
// racy_content_digest, and agent/prompt_builder.py _build_skills_manifest.
//
// The version bump also finds metadata.version, `migrateFormat` moves a
// skill's front matter into the Agent Skills form, and `specForm` makes `create` write that form.

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { obj, str, opt, oneOf } from "@earendil-works/pi-schema";
import { ToolError, smallDiff, type ToolSpec } from "@trellis/tools";
import {
  ARCHIVE_DIR,
  BACKUP_DIR,
  SKILL_FILE,
  SKILL_SUBDIRS,
  VERSIONS_FILE,
  cmp,
  loadSkills,
  offeredToAgents,
  parseSkillText,
  readVersions,
  skillsListRows,
  type Skill,
  type SkillListRow,
} from "./loader.ts";
import { splitFrontmatter } from "./yaml.ts";
import { SpecFormError, toSpecForm } from "./spec.ts";
import { scanText, type ScanResult } from "./scan.ts";
import { readUsage, recordUse, usageFile, type UsageMap } from "./usage.ts";
import { atomicWriteFile, isWindowsReservedName, windowsReservedNameMessage } from "@trellis/aux-sdk";
import { countOccurrences, freshPath, isInside, realpathLoose, stamp, type AppendFn } from "./common.ts";
import { keepBefore, type VersionKeep } from "./versions.ts";

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_FILE_BYTES = 1024 * 1024;

/** Environment variable that names the node-wide shared skills folder (set by aux-node at start). */
export const SHARED_SKILLS_ENV = "TRELLIS_SHARED_SKILLS_DIR";

/** Folder inside an agent home that mirrors the node's shared skills (the agent sandbox cannot read <state>/skills). */
export const SHARED_MIRROR_DIR = "shared-skills";
function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export type SkillOp = "create" | "patch" | "write_file" | "archive";

export interface SkillsOptions {
  /** Agent home; skills live in `<home>/skills`. Default os.homedir() (the core sets HOME for the agent). */
  home?: string;
  /**
   * Shared skills folder (one per node, `<state>/skills`) used by every agent on the node. Listed before the
   * agent's own folder; `skill_manage create` writes here by default. Absent = the agent's own folder only.
   */
  sharedDir?: string;
  /** Core `ledger.append`, called before any file changes. */
  append: AppendFn;
  /** Profile `skills[]`: names offered to the model (empty or absent = all). skill_manage sees every skill. */
  enabled?: readonly string[];
  /** Stores a diff and returns its reference (for example a blob id). Default `sha256:<hex of the diff>`. */
  diffRef?(diff: string): Promise<string>;
  now?(): Date;
  scan?(text: string): ScanResult;
  /**
   * `create` writes the Agent Skills form (Kheira keys under `metadata`, spec.ts toSpecForm). On by default since
   * (every reader of the old top-level lines reads both forms now); `false` keeps the text as given.
   */
  specForm?: boolean;
  /**
   * Keep each skill's before-bytes on every write (versions.ts, under
   * <state>/skill-versions, outside the skills folder). Absent = no version keep.
   */
  versions?: VersionKeep;
  /**
   * A file changed less than this many ms ago is "racily clean" (its timestamp may not have ticked yet): list() then also
   * compares its bytes. Default 2000 (Hermes RACY_MTIME_WINDOW_NS); 0 trusts the timestamps alone (tests).
   */
  racyWindowMs?: number;
}

/** Hermes utils/files.py RACY_MTIME_WINDOW_NS, in ms. */
const RACY_WINDOW_MS = 2000;
/** How deep a skills folder holds skills (loader.ts MAX_DEPTH: `<dir>/<name>/SKILL.md` or one category level deeper). */
const STAMP_DEPTH = 2;

/**
 * The change key of one path, as Hermes file_signature: mtime, size, inode and ctime (an atomic replace changes the inode, and
 * ctime cannot be set back). While the newer of mtime and ctime is inside the racy window a file also gives a digest of its bytes
 * (Hermes racy_content_digest: two same-size writes in one timestamp tick share all four); a folder gives its entry names.
 */
async function pathKey(p: string, racyMs: number, file: boolean): Promise<string> {
  const st = await fsp.stat(p, { bigint: true });
  const key = `${st.mtimeNs}:${st.size}:${st.ino}:${st.ctimeNs}`;
  const newest = st.mtimeNs > st.ctimeNs ? st.mtimeNs : st.ctimeNs;
  if (racyMs <= 0 || BigInt(Date.now()) * 1_000_000n - newest >= BigInt(racyMs) * 1_000_000n) return key;
  if (file) return `${key}:${createHash("sha256").update(await fsp.readFile(p)).digest("hex").slice(0, 32)}`;
  return `${key}:${(await fsp.readdir(p)).sort(cmp).join("/")}`;
}

/**
 * The change stamp of a skills folder, walked as loader.ts loadSkills walks it: every entry name, each folder-level file
 * (pins, version counter), and per skill its folder and SKILL.md keys. Deeper files of a skill are not looked at (a change there shows
 * after the next write through the store or of its SKILL.md).
 */
async function folderStamp(dir: string, racyMs: number, depth = 0, out: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (err: any) {
    out.push(`${dir}!${err?.code ?? "unreadable"}`);
    return out;
  }
  entries.sort((a, b) => cmp(a.name, b.name));
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isFile()) {
      if (depth === 0) out.push(`${p}=${await pathKey(p, racyMs, true).catch(() => "gone")}`);
      continue;
    }
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const skillKey = await pathKey(path.join(p, SKILL_FILE), racyMs, true).catch(() => null);
    if (skillKey === null) {
      out.push(`${p}/`);
      if (depth + 1 < STAMP_DEPTH) await folderStamp(p, racyMs, depth + 1, out);
      continue;
    }
    out.push(`${p}/${SKILL_FILE}=${skillKey}`, `${p}/=${await pathKey(p, racyMs, false).catch(() => "gone")}`);
  }
  return out;
}

export interface ManageArgs {
  action: SkillOp;
  name: string;
  content?: string;
  old_string?: string;
  new_string?: string;
  file_path?: string;
}

export interface ManageResult {
  text: string;
  skill: string;
  op: SkillOp;
  version: string;
  diff_ref: string;
  path: string;
  backup?: string;
}

const VERSION_VALUE = `version:([ \\t]*)(["']?)([^\\r\\n"'#]*?)\\2([ \\t]*(?:#[^\\r\\n]*)?)$`;

/**
 * The `version:` line of front-matter YAML: the one directly under a block `metadata:` (Agent Skills form; a
 * deeper one, such as metadata.hermes.version, is not it), else the top-level one (old form). Metadata wins, as in the reader.
 * `index` is its offset in `yaml`.
 */
function versionLine(yaml: string): { m: RegExpExecArray; index: number; indent: string } | null {
  const top = (): { m: RegExpExecArray; index: number; indent: string } | null => {
    const m = new RegExp(`^${VERSION_VALUE}`, "m").exec(yaml);
    return m ? { m, index: m.index, indent: "" } : null;
  };
  const meta = /^metadata:[ \t]*(?:#[^\r\n]*)?\r?\n/m.exec(yaml);
  if (!meta) return top();
  const from = meta.index + meta[0].length;
  const rest = yaml.slice(from);
  const stop = /^(?=[^ \t\r\n])/m.exec(rest); // the next top-level line ends the block
  const block = stop ? rest.slice(0, stop.index) : rest;
  const kid = /^( +)[^ \r\n#]/m.exec(block);
  const m = kid ? new RegExp(`^ {${kid[1]!.length}}${VERSION_VALUE}`, "m").exec(block) : null;
  return m ? { m, index: from + m.index, indent: kid![1]! } : top();
}

/** Bumps the frontmatter `version` (top-level, else metadata.version) in SKILL.md text: semver patch, else the last number. Null when absent. */
export function bumpVersionText(text: string): { text: string; version: string } | null {
  const split = splitFrontmatter(text);
  if (!split) return null;
  const yamlStart = text.indexOf("\n") + 1;
  const yaml = split.yaml;
  const at = versionLine(yaml);
  if (!at) return null;
  const m = at.m;
  const old = m[3]!.trim();
  let next: string;
  const sem = /^(\d+)\.(\d+)\.(\d+)/.exec(old);
  if (sem) next = `${sem[1]}.${sem[2]}.${Number(sem[3]) + 1}${old.slice(sem[0].length)}`;
  else {
    const last = /(\d+)(?!.*\d)/.exec(old);
    if (!last) return null;
    next = old.slice(0, last.index) + String(Number(last[1]) + 1) + old.slice(last.index + last[1]!.length);
  }
  const line = `${at.indent}version:${m[1]}${m[2]}${next}${m[2]}${m[4]}`;
  const newYaml = yaml.slice(0, at.index) + line + yaml.slice(at.index + m[0].length);
  return { text: text.slice(0, yamlStart) + newYaml + text.slice(yamlStart + yaml.length), version: next };
}

/** Splits a relative path on `/` or `\`, refusing absolute paths and `.`/`..` segments. */
function safeSegments(p: string): string[] {
  if (p.trim() === "" || path.isAbsolute(p) || /^[a-zA-Z]:/.test(p) || p.startsWith("/") || p.startsWith("\\"))
    throw new ToolError("E_FORBIDDEN", `${JSON.stringify(p)} must be a path relative to the skill directory`);
  const segs = p.split(/[\\/]+/).filter((s) => s !== "");
  if (segs.some((s) => s === "." || s === ".." || s.includes("\0")))
    throw new ToolError("E_FORBIDDEN", `${JSON.stringify(p)} leaves the skill directory`);
  return segs;
}

/** Absolute path of `rel` inside `skillDir`, after resolving symlinks; E_FORBIDDEN when it would leave it. */
async function containedPath(skillDir: string, rel: string): Promise<string> {
  const segs = safeSegments(rel);
  const abs = path.join(skillDir, ...segs);
  const realRoot = await fsp.realpath(skillDir);
  const real = await realpathLoose(abs);
  if (!isInside(realRoot, real) || real === realRoot) throw new ToolError("E_FORBIDDEN", `${rel} is outside the skill directory`);
  return abs;
}

async function readIfExists(p: string): Promise<string | null> {
  try {
    return await fsp.readFile(p, "utf8");
  } catch (err: any) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

interface FileChange {
  abs: string;
  data: string;
}

/** Skill store over `<home>/skills`. The tool specs below wrap it; T033/T034 can call it directly. */
export class SkillStore {
  readonly dir: string;
  /** Shared skills folder, or undefined. Listed first; `create` writes here. */
  readonly sharedDir: string | undefined;
  private readonly opts: SkillsOptions;
  /** The last list() answer and the folders' stamp it was read under. */
  private listed: { stamp: string; skills: Skill[] } | undefined;

  constructor(opts: SkillsOptions) {
    this.opts = opts;
    this.dir = path.join(opts.home ?? os.homedir(), "skills");
    // The runtime builds the store without a sharedDir option (loop.ts), so the node exports it in the environment.
    // An agent runs in its own sandbox and does not inherit the node's environment, so it also looks for the
    // node's shared folder mirrored into its own home (`<home>/shared-skills`, kept in sync by aux-node).
    const mirror = path.join(opts.home ?? os.homedir(), SHARED_MIRROR_DIR);
    const shared = opts.sharedDir ?? (process.env[SHARED_SKILLS_ENV] || undefined) ?? (isDir(mirror) ? mirror : undefined);
    this.sharedDir = shared && path.resolve(shared) !== path.resolve(this.dir) ? path.resolve(shared) : undefined;
  }

  /** Skills folders, shared first. */
  roots(): string[] {
    return this.sharedDir ? [this.sharedDir, this.dir] : [this.dir];
  }
  /** The folder that holds skill `s` (own folder when none matches). */
  rootOf(s: { path: string }): string {
    return this.roots().find((r) => isInside(r, s.path)) ?? this.dir;
  }
  /** Loads every root; the first skill of a name wins (shared before own). Shared ones are marked `shared`. */
  private async loadAll(enabled?: readonly string[]): Promise<Skill[]> {
    const out: Skill[] = [];
    const seen = new Set<string>();
    for (const r of this.roots()) {
      for (const k of (await loadSkills(r, enabled)).skills) {
        if (seen.has(k.name)) continue;
        seen.add(k.name);
        out.push(r === this.sharedDir ? { ...k, shared: true } : k);
      }
    }
    return out;
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }
  private scan(text: string): void {
    const r = (this.opts.scan ?? scanText)(text);
    if (!r.ok) throw new ToolError("E_POLICY_FORBID", `refused by the injection scan (${r.rule}): ${r.reason}`);
  }

  /**
   * Skills offered to the model (profile `enabled` applies). Read from disk only when a skills folder changed since the
   * last answer (the stamp is taken before the read, so a change during the read shows at the next list).
   */
  async list(): Promise<Skill[]> {
    const racyMs = this.opts.racyWindowMs ?? RACY_WINDOW_MS;
    const parts: string[] = [];
    for (const r of this.roots()) parts.push(`#${r}`, ...(await folderStamp(r, racyMs)));
    const stamp = parts.join("\n");
    if (this.listed?.stamp === stamp) return [...this.listed.skills];
    const skills = await this.loadAll(this.opts.enabled);
    this.listed = { stamp, skills };
    return [...skills];
  }

  /** `skills.list` rows: active (enabled) and archived. */
  async rows(): Promise<SkillListRow[]> {
    const seen = new Set<string>();
    const rows: SkillListRow[] = [];
    for (const r of this.roots()) {
      for (const row of await skillsListRows(r, this.opts.enabled)) {
        const key = `${row.state}:${row.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(row);
      }
    }
    return rows;
  }

  private async find(name: string, all: boolean): Promise<Skill> {
    const skills = await this.loadAll(all ? undefined : this.opts.enabled);
    const s = skills.find((k) => k.name === name);
    if (!s) throw new ToolError("E_NOT_FOUND", `no skill named ${JSON.stringify(name)}; list the skills to see the names`);
    const root = this.rootOf(s);
    if (!isInside(root, s.path) || s.path === root) throw new ToolError("E_FORBIDDEN", `skill ${name} is outside the skills directory`);
    return s;
  }

  /** Counts one use of skill `name` (skill_view of SKILL.md or a `/skill-name` message). Best effort, never throws. */
  async recordUse(name: string): Promise<void> {
    try {
      const s = (await this.loadAll()).find((k) => k.name === name);
      if (!s) return;
      await recordUse(usageFile(this.rootOf(s)), name, this.now());
    } catch {
      // a usage counter must never break a turn
    }
  }

  /** Use counts of the skills in every root (name -> {count, last_used}); the first root that has a name wins. */
  async usage(): Promise<UsageMap> {
    const out: UsageMap = {};
    for (const r of this.roots()) {
      for (const [k, v] of Object.entries(await readUsage(usageFile(r)))) if (!(k in out)) out[k] = v;
    }
    return out;
  }

  /** SKILL.md body (frontmatter removed) or one file under the skill directory. */
  async view(name: string, file?: string): Promise<{ text: string; skill: Skill; file: string }> {
    const s = await this.find(name, false);
    if (file === undefined || file === "" || file === SKILL_FILE) {
      await this.recordUse(s.name);
      const text = await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8");
      const { body } = parseSkillText(text);
      return { text: body, skill: s, file: SKILL_FILE };
    }
    const abs = await containedPath(s.path, file);
    let st;
    try {
      st = await fsp.stat(abs);
    } catch {
      throw new ToolError("E_NOT_FOUND", `skill ${name} has no file ${file}; its files are: ${s.files.join(", ")}`);
    }
    if (st.isDirectory()) {
      const prefix = safeSegments(file).join("/") + "/";
      const inside = s.files.filter((f) => f.startsWith(prefix));
      return { text: inside.join("\n") || "(empty directory)", skill: s, file };
    }
    if (st.size > MAX_FILE_BYTES) throw new ToolError("E_BAD_REQUEST", `${file} is ${st.size} bytes; too large to show`);
    const buf = await fsp.readFile(abs);
    if (isBinary(buf)) return { text: `binary file ${file}, ${buf.length} bytes; not shown`, skill: s, file };
    return { text: buf.toString("utf8"), skill: s, file };
  }

  private async ref(diff: string): Promise<string> {
    if (this.opts.diffRef) {
      try {
        const r = await this.opts.diffRef(diff);
        if (r) return r;
      } catch {
        // fall back to the content hash
      }
    }
    return `sha256:${createHash("sha256").update(diff, "utf8").digest("hex")}`;
  }

  /** Copies the skill directory to `.backup/<ts>/<dir name>/`. */
  async backup(s: Skill, ts: string): Promise<string> {
    const root = await freshPath(path.join(this.rootOf(s), BACKUP_DIR), ts);
    const dest = path.join(root, path.basename(s.path));
    await fsp.mkdir(root, { recursive: true });
    await fsp.cp(s.path, dest, { recursive: true, errorOnExist: true, force: false });
    return dest;
  }

  /** New SKILL.md text and version after a write: frontmatter bump, else the `.versions.json` counter. */
  private async nextVersion(name: string, skillText: string, rootDir: string = this.dir): Promise<{ skillText: string; version: string; counter?: Record<string, number> }> {
    const bumped = bumpVersionText(skillText);
    if (bumped) return { skillText: bumped.text, version: bumped.version };
    const versions = await readVersions(rootDir);
    versions[name] = (versions[name] ?? 0) + 1;
    return { skillText, version: String(versions[name]), counter: versions };
  }

  async manage(a: ManageArgs): Promise<ManageResult> {
    switch (a.action) {
      case "create":
        return this.create(a);
      case "patch":
        return this.patch(a);
      case "write_file":
        return this.writeFile(a);
      case "archive":
        return this.archive(a);
      default:
        throw new ToolError("E_BAD_REQUEST", `unknown action ${JSON.stringify((a as any).action)}; use create, patch, write_file or archive`);
    }
  }

  /** Ledger first, then backup (when asked), then the files. */
  async commit(
    s: { name: string; path?: string },
    op: SkillOp | "rollback",
    diff: string,
    version: string,
    changes: FileChange[],
    opts: { backupOf?: Skill; counter?: Record<string, number>; counterDir?: string; after?: () => Promise<void> } = {},
  ): Promise<{ diff_ref: string; backup?: string }> {
    const diff_ref = await this.ref(diff);
    await this.opts.append([{ kind: "skill_write", payload: { skill: s.name, op, diff_ref, version }, sensitivity: "internal" }]);
    this.listed = undefined; // R200 F2: a write through the store is listed at once (whatever its timestamps say)
    // The bytes the skill had before this write are kept (best effort: a failed keep never blocks the owner's write)
    if (this.opts.versions && op !== "create" && s.path) {
      const dir = s.path;
      const rels = changes.map((c) => path.relative(dir, c.abs)).filter((r) => r && !r.startsWith(".."));
      await keepBefore(this.opts.versions, s.name, dir, rels, { op, version }).catch(() => undefined);
    }
    let backup: string | undefined;
    if (opts.backupOf) backup = await this.backup(opts.backupOf, stamp(this.now()));
    for (const c of changes) await atomicWriteFile(c.abs, c.data);
    if (opts.counter) await atomicWriteFile(path.join(opts.counterDir ?? this.dir, VERSIONS_FILE), JSON.stringify(opts.counter, Object.keys(opts.counter).sort(cmp), 2) + "\n");
    if (opts.after) await opts.after();
    this.listed = undefined;
    return backup ? { diff_ref, backup } : { diff_ref };
  }

  private async create(a: ManageArgs): Promise<ManageResult> {
    if (!SKILL_NAME_RE.test(a.name)) throw new ToolError("E_BAD_REQUEST", `skill name ${JSON.stringify(a.name)} must match ${SKILL_NAME_RE.source}`);
    // Only here, where a name is new: find() takes an existing skill of such a name (ax13 5.10)
    if (isWindowsReservedName(a.name)) throw new ToolError("E_BAD_REQUEST", windowsReservedNameMessage(a.name));
    if (a.content === undefined || a.content === "") throw new ToolError("E_BAD_REQUEST", "create needs content: the full SKILL.md with frontmatter (name, description)");
    let parsed;
    try {
      parsed = parseSkillText(a.content);
    } catch (err) {
      throw new ToolError("E_BAD_REQUEST", `invalid SKILL.md: ${(err as Error).message}`);
    }
    if (parsed.name !== a.name) throw new ToolError("E_BAD_REQUEST", `frontmatter name ${JSON.stringify(parsed.name)} must equal the skill name ${JSON.stringify(a.name)}`);
    if (Buffer.byteLength(a.content, "utf8") > MAX_FILE_BYTES) throw new ToolError("E_BAD_REQUEST", "SKILL.md is larger than 1 MiB");
    const target = this.sharedDir ?? this.dir;
    for (const r of this.roots()) {
      if ((await loadSkills(r)).skills.some((k) => k.name === a.name)) throw new ToolError("E_CONFLICT", `skill ${a.name} already exists; patch it instead`);
    }
    const dir = path.join(target, a.name);
    try {
      await fsp.lstat(dir);
      throw new ToolError("E_CONFLICT", `directory skills/${a.name} already exists`);
    } catch (err) {
      if (err instanceof ToolError) throw err;
    }
    // The Agent Skills form unless switched off (an inline `metadata: {...}` is written as given)
    let content = a.content;
    if (this.opts.specForm !== false) {
      try {
        content = toSpecForm(a.content).text;
      } catch (err) {
        if (!(err instanceof SpecFormError)) throw err;
      }
    }
    this.scan(content);
    const fmVersion = bumpVersionText(content) ? parsed.frontmatter["version"] : undefined;
    let version: string;
    let counter: Record<string, number> | undefined;
    if (fmVersion !== undefined && fmVersion !== null) version = String(fmVersion).trim();
    else {
      counter = await readVersions(target);
      counter[a.name] = (counter[a.name] ?? 0) + 1;
      version = String(counter[a.name]);
    }
    const r = await this.commit({ name: a.name }, "create", smallDiff("", content), version, [{ abs: path.join(dir, SKILL_FILE), data: content }], { counter, counterDir: target });
    return { text: `created skill ${a.name} (version ${version})`, skill: a.name, op: "create", version, path: dir, ...r };
  }

  private async patch(a: ManageArgs): Promise<ManageResult> {
    const s = await this.find(a.name, true);
    if (a.old_string === undefined || a.old_string === "") throw new ToolError("E_BAD_REQUEST", "patch needs old_string (exact text to replace)");
    if (a.new_string === undefined) throw new ToolError("E_BAD_REQUEST", "patch needs new_string");
    if (a.old_string === a.new_string) throw new ToolError("E_BAD_REQUEST", "old_string and new_string are identical");
    const rel = a.file_path && a.file_path !== SKILL_FILE ? a.file_path : SKILL_FILE;
    const isSkillFile = rel === SKILL_FILE;
    const target = isSkillFile ? path.join(s.path, SKILL_FILE) : await containedPath(s.path, rel);
    const before = await readIfExists(target);
    if (before === null) throw new ToolError("E_NOT_FOUND", `skill ${a.name} has no file ${rel}`);
    const n = countOccurrences(before, a.old_string);
    if (n === 0) throw new ToolError("E_NOT_FOUND", `old_string not found in ${rel}; view the skill and copy the text exactly`);
    if (n > 1) throw new ToolError("E_CONFLICT", `old_string occurs ${n} times in ${rel}; add surrounding context to make it unique`);
    const after = before.replace(a.old_string, () => a.new_string!);

    const skillPath = path.join(s.path, SKILL_FILE);
    const skillBefore = isSkillFile ? before : await fsp.readFile(skillPath, "utf8");
    const skillAfterPatch = isSkillFile ? after : skillBefore;
    if (isSkillFile) {
      let p;
      try {
        p = parseSkillText(after);
      } catch (err) {
        throw new ToolError("E_BAD_REQUEST", `the patch would make SKILL.md invalid: ${(err as Error).message}`);
      }
      if (p.name !== s.name) throw new ToolError("E_BAD_REQUEST", `the patch would rename the skill to ${JSON.stringify(p.name)}; renaming is not supported`);
      if (s.frontmatter["pinned"] === true && p.frontmatter["pinned"] !== true) throw new ToolError("E_FORBIDDEN", `skill ${s.name} is pinned; the agent cannot unpin it`);
    }
    // Scan the result; when the file already failed the scan before (the user's own text), scan the new text alone.
    if ((this.opts.scan ?? scanText)(before).ok) this.scan(after);
    else this.scan(a.new_string);

    const v = await this.nextVersion(s.name, skillAfterPatch, this.rootOf(s));
    const changes: FileChange[] = [];
    if (isSkillFile) changes.push({ abs: skillPath, data: v.skillText });
    else {
      changes.push({ abs: target, data: after });
      if (v.skillText !== skillBefore) changes.push({ abs: skillPath, data: v.skillText });
    }
    const r = await this.commit(s, "patch", smallDiff(before, after), v.version, changes, { counter: v.counter, counterDir: this.rootOf(s), backupOf: changes.length > 1 ? s : undefined });
    return { text: `patched ${a.name}/${rel} (version ${v.version})${r.backup ? `; backup at ${r.backup}` : ""}\n${smallDiff(before, after)}`, skill: s.name, op: "patch", version: v.version, path: s.path, ...r };
  }

  /**
   * Front-matter migration of one skill (docs/78-v110-design.md 1 M5 "Migration"): the Kheira keys at the top of
   * SKILL.md move under `metadata` (spec.ts toSpecForm). One `skill_write` event (op patch, the version unchanged), then a
   * backup of the skill folder, then the atomic write. The body, so the "Test run:" status and the learned skill's
   * content_sha, stays byte-identical. Null (no event, no write) when the skill is already in the new form. Run only by the
   * background job when the skill is not in use, never inside a turn. Throws E_BAD_REQUEST when the front matter
   * cannot be moved safely (the file is left as it is).
   */
  async migrateFormat(name: string): Promise<(ManageResult & { moved: string[] }) | null> {
    const s = await this.find(name, true);
    const skillPath = path.join(s.path, SKILL_FILE);
    const before = await fsp.readFile(skillPath, "utf8");
    let out: { text: string; moved: string[] };
    try {
      out = toSpecForm(before);
    } catch (err) {
      throw new ToolError("E_BAD_REQUEST", `skill ${name}: ${(err as Error).message}`);
    }
    if (out.text === before) return null;
    const version = s.version ?? "0";
    const r = await this.commit(s, "patch", smallDiff(before, out.text), version, [{ abs: skillPath, data: out.text }], { backupOf: s });
    return { text: `moved ${out.moved.join(", ")} under metadata in ${name}/SKILL.md (version ${version})${r.backup ? `; backup at ${r.backup}` : ""}`, skill: s.name, op: "patch", version, path: s.path, moved: out.moved, ...r };
  }

  private async writeFile(a: ManageArgs): Promise<ManageResult> {
    const s = await this.find(a.name, true);
    if (!a.file_path) throw new ToolError("E_BAD_REQUEST", `write_file needs file_path under ${SKILL_SUBDIRS.join("/, ")}/`);
    if (a.content === undefined) throw new ToolError("E_BAD_REQUEST", "write_file needs content");
    const segs = safeSegments(a.file_path);
    if (segs.length < 2 || !(SKILL_SUBDIRS as readonly string[]).includes(segs[0]!))
      throw new ToolError("E_FORBIDDEN", `write_file writes only under ${SKILL_SUBDIRS.map((d) => d + "/").join(", ")} (got ${a.file_path})`);
    if (Buffer.byteLength(a.content, "utf8") > MAX_FILE_BYTES) throw new ToolError("E_BAD_REQUEST", "file is larger than 1 MiB");
    const target = await containedPath(s.path, segs.join("/"));
    try {
      if ((await fsp.stat(target)).isDirectory()) throw new ToolError("E_BAD_REQUEST", `${a.file_path} is a directory`);
    } catch (err) {
      if (err instanceof ToolError) throw err;
    }
    this.scan(a.content);
    const beforeRaw = await readIfExists(target);
    if (beforeRaw === null) {
      const badSeg = segs.find((seg) => isWindowsReservedName(seg));
      if (badSeg) throw new ToolError("E_BAD_REQUEST", windowsReservedNameMessage(badSeg));
    }
    const before = beforeRaw ?? "";
    const skillPath = path.join(s.path, SKILL_FILE);
    const skillBefore = await fsp.readFile(skillPath, "utf8");
    const v = await this.nextVersion(s.name, skillBefore, this.rootOf(s));
    const changes: FileChange[] = [{ abs: target, data: a.content }];
    if (v.skillText !== skillBefore) changes.push({ abs: skillPath, data: v.skillText });
    const rel = segs.join("/");
    const r = await this.commit(s, "write_file", `--- ${rel}\n${smallDiff(before, a.content)}`, v.version, changes, {
      counter: v.counter,
      counterDir: this.rootOf(s),
      backupOf: changes.length > 1 ? s : undefined,
    });
    return { text: `wrote ${a.name}/${rel} (${Buffer.byteLength(a.content, "utf8")} bytes, version ${v.version})${r.backup ? `; backup at ${r.backup}` : ""}`, skill: s.name, op: "write_file", version: v.version, path: s.path, ...r };
  }

  /** The folder of an active skill, or undefined. */
  async folderOf(name: string): Promise<string | undefined> {
    try {
      return (await this.find(name, true)).path;
    } catch {
      return undefined;
    }
  }

  /**
   * The owner's rollback of a text skill (versions.ts restoreTextVersion, which keeps the current state first): writes
   * these files back as one `skill_write {op: "rollback"}` (ledger first), each atomically. Scanned like any write; the name in
   * SKILL.md must stay; a pinned skill stays pinned. Never deletes a file or a folder.
   */
  async restoreFiles(name: string, files: ReadonlyArray<{ rel: string; data: string | Buffer }>, why: string): Promise<{ version: string }> {
    const s = await this.find(name, true);
    const changes: FileChange[] = [];
    let skillText: string | undefined;
    for (const f of files) {
      const text = typeof f.data === "string" ? f.data : f.data.toString("utf8");
      if (f.rel === SKILL_FILE) {
        let p;
        try {
          p = parseSkillText(text);
        } catch (err) {
          throw new ToolError("E_BAD_REQUEST", `the kept SKILL.md is not valid: ${(err as Error).message}`);
        }
        if (p.name !== s.name) throw new ToolError("E_BAD_REQUEST", `the kept SKILL.md names ${JSON.stringify(p.name)}, not ${s.name}`);
        if (s.frontmatter["pinned"] === true && p.frontmatter["pinned"] !== true) throw new ToolError("E_FORBIDDEN", `skill ${s.name} is pinned; the kept version would unpin it`);
        skillText = text;
        changes.push({ abs: path.join(s.path, SKILL_FILE), data: text });
      } else {
        changes.push({ abs: await containedPath(s.path, safeSegments(f.rel).join("/")), data: text });
      }
      this.scan(text);
    }
    if (changes.length === 0) throw new ToolError("E_BAD_REQUEST", "nothing to restore");
    const fmv = skillText !== undefined ? parseSkillText(skillText).frontmatter["version"] : undefined;
    const version = fmv !== undefined && fmv !== null ? String(fmv).trim() : (s.version ?? "0");
    await this.commit(s, "rollback", `${why}\nfiles: ${files.map((f) => f.rel).join(", ")}`, version, changes, { backupOf: s });
    return { version };
  }

  private async archive(a: ManageArgs): Promise<ManageResult> {
    const s = await this.find(a.name, true);
    if (s.pinned) throw new ToolError("E_FORBIDDEN", `skill ${s.name} is pinned; pinned skills are never archived`);
    const ts = stamp(this.now());
    const sRoot = this.rootOf(s);
    const archiveRoot = path.join(sRoot, ARCHIVE_DIR);
    await fsp.mkdir(archiveRoot, { recursive: true });
    const dest = await freshPath(archiveRoot, `${path.basename(s.path)}-${ts}`);
    const version = s.version ?? "0";
    const rel = (p: string) => path.relative(sRoot, p).split(path.sep).join("/");
    let moved = "";
    const r = await this.commit(s, "archive", `archive ${rel(s.path)} -> ${rel(dest)}\nfiles: ${s.files.join(", ")}`, version, [], {
      backupOf: s.files.length > 1 ? s : undefined,
      after: async () => {
        await fsp.rename(s.path, dest);
        moved = dest;
      },
    });
    return { text: `archived skill ${s.name} to ${rel(moved)} (files kept; nothing deleted)`, skill: s.name, op: "archive", version, path: moved, ...r };
  }
}

/** The skill index entry point for callers that hold a store (see loader.ts `skillIndex`). */
export async function readSkillBody(s: Pick<Skill, "path">): Promise<string> {
  return parseSkillText(await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8")).body;
}

/**
 * `/skill-name rest of request` -> a user message with the skill body injected (Hermes behaviour), the rest kept
 * as the request. Null when the text does not start with `/` and the name of a loaded skill.
 */
export async function slashSkill(text: string, skills: readonly Skill[]): Promise<{ skill: string; text: string } | null> {
  const m = /^\/([A-Za-z0-9][\w:.-]*)(?:[ \t]+|\r?\n|$)([\s\S]*)$/.exec(text.trimStart());
  if (!m) return null;
  const s = skills.find((k) => k.name === m[1]);
  if (!s) return null;
  const body = (await readSkillBody(s)).replace(/\s+$/, "");
  const request = m[2]!.trim();
  const others = s.files.filter((f) => f !== SKILL_FILE);
  const parts = [
    `[The user invoked the skill "${s.name}". Follow its instructions; the full skill is loaded below.]`,
    "",
    `<skill name="${s.name}" dir="${s.path}">`,
    body,
    "</skill>",
  ];
  if (others.length) parts.push("", `Supporting files in the skill directory: ${others.join(", ")}`);
  parts.push("", request ? `The user's request with the skill: ${request}` : "The user gave no further request; apply the skill to the conversation.");
  return { skill: s.name, text: parts.join("\n") };
}

const always = () => true as const;

/** skills_list, skill_view and skill_manage over one store (toolset "skills"). */
export function skillTools(store: SkillStore): ToolSpec[] {
  const skillsList: ToolSpec<Record<string, never>> = {
    name: "skills_list",
    description: "List your skills: name, version, pinned flag and description.",
    schema: obj({}),
    toolset: "skills",
    available: always,
    timeoutMs: 30_000,
    maxResultBytes: 16_000,
    parallelSafe: true,
    replay: "safe",
    async run() {
      const skills = (await store.list()).filter(offeredToAgents); // R141: learned skills only when their test run worked
      const use = await store.usage();
      const rows = skills.map((s) => ({
        name: s.name,
        description: s.description,
        version: s.version,
        pinned: s.pinned,
        state: "active" as const,
        path: s.path,
        uses: use[s.name]?.count ?? 0,
        last_used: use[s.name]?.last_used ?? null,
        stale: s.frontmatter["stale"] === true,
      }));
      const text = rows.length
        ? rows
            .map((r) => `${r.name}${r.version ? ` v${r.version}` : ""}${r.pinned ? " (pinned)" : ""}${r.stale ? " (stale)" : ""}: ${r.description.replace(/\s+/g, " ").trim()} [used ${r.uses}x]`)
            .join("\n")
        : "(no skills yet)";
      return { text, details: { skills: rows } };
    },
  };

  const skillView: ToolSpec<{ name: string; file?: string }> = {
    name: "skill_view",
    description: "Load a skill's full instructions (SKILL.md body) by name, or one file of the skill (for example references/x.md or scripts/y.sh). Load a skill before doing a task it covers.",
    schema: obj({
      name: str({ description: "Skill name from the skill index" }),
      file: opt(str({ description: "File relative to the skill directory; default SKILL.md" })),
    }),
    toolset: "skills",
    available: always,
    timeoutMs: 30_000,
    maxResultBytes: 32_000,
    parallelSafe: true,
    replay: "safe",
    async run(args) {
      const r = await store.view(args.name, args.file);
      const others = r.skill.files.filter((f) => f !== SKILL_FILE);
      const footer = r.file === SKILL_FILE && others.length ? `\n\n[skill files: ${others.join(", ")}; directory ${r.skill.path}]` : "";
      return { text: r.text + footer, details: { name: r.skill.name, version: r.skill.version, file: r.file, files: r.skill.files } };
    },
  };

  const skillManage: ToolSpec<ManageArgs> = {
    name: "skill_manage",
    description:
      "Create or change your own skills. create: new skill dir with content = full SKILL.md (frontmatter name, description). patch: replace old_string (must occur once) with new_string in SKILL.md or file_path. write_file: write content to file_path under scripts/, references/, templates/ or assets/. archive: move the skill to the archive (files kept). There is no delete; pinned skills cannot be archived.",
    schema: obj({
      action: oneOf(["create", "patch", "write_file", "archive"]),
      name: str({ description: "Skill name, lowercase letters, digits and dashes" }),
      content: opt(str({ description: "create: full SKILL.md; write_file: file content" })),
      old_string: opt(str({ description: "patch: exact text to replace" })),
      new_string: opt(str({ description: "patch: replacement text" })),
      file_path: opt(str({ description: "patch (default SKILL.md) or write_file: path relative to the skill directory" })),
    }),
    toolset: "skills",
    available: always,
    timeoutMs: 30_000,
    maxResultBytes: 8_000,
    parallelSafe: false,
    replay: "unsafe",
    async run(args) {
      const r = await store.manage(args);
      return { text: r.text, details: { skill: r.skill, op: r.op, version: r.version, diff_ref: r.diff_ref, path: r.path, ...(r.backup ? { backup: r.backup } : {}) } };
    },
  };

  return [skillsList, skillView, skillManage];
}
