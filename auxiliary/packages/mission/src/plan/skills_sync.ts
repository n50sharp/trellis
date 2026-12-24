// See docs/design/2026-12-06-r134-use-source-code.md 1.2, 1.6, 1.7. One machine learns,
// every machine gets it. createSkillShare is one machine's side (list / get / install / remove over its skills folder);
// createSkillSync is the overlord's side (poll, keep the realm copy, install everywhere, tombstones). No sockets: the
// wires hand in the ports (skills_remote.ts for another machine).
//
// Ported from Hermes Agent (MIT, Nous Research), translated:
//   tools/skills_sync.py sync_skills / _install_new_skill / _update_existing_skill: new -> install and record the origin
//     hash; changed upstream and the local copy still equals its origin hash -> update; local changed -> skip and say so;
//     a same-named skill of one's own is never overwritten; deleted here -> never re-added (_read_suppressed_names).
//   tools/skills_hub.py HubLockFile.record_install: the fields of a record (source, identifier, trust_level,
//     scan_verdict, content_hash, install_path, files, installed_at, updated_at), here and in the realm index.
//   tools/skills_hub.py append_audit_log: a ledger event is action, skill, source, trust level, verdict, extra.
//   tools/skills_hub_install.py hub_install_lock: one change at a time on a machine, and one tick at a time.
// The package, its hash and its checks are share_pack.ts; the files are written by skills/src/adopt.ts.
//
// A kept workflow skill travels the same way, as a
// package of kind "workflow" (one SKILL.md, no app, so it never waits for one): packed only when its SKILL.md holds the share
// mark the daily share job wrote after the privacy check and the mark still equals the hash of its text (memory propose.ts
// sharedSkillOk: a later edit is never shared unchecked), with its source machine (made_on) and version (content_sha,
// version). checkPackage is the one check of every arriving package: share_pack.ts validatePackage for an app skill,
// checkWorkflowPackage (the mark, the hash, the safety scan, the privacy check again) for a workflow skill.

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteFile, isWindowsReservedName, windowsReservedNameMessage } from "@trellis/aux-sdk";
import { parseSkillText as parseFrontmatter } from "../../../skills/src/loader.ts";
import { SkillStore } from "../../../skills/src/skills.ts";
import { appKey, packSkill, readSkillFolder, unpackSkill, validatePackage, type SharePackage } from "../learn/share_pack.ts";
import { LEARNED_PREFIX, skillJson } from "../learn/skillfile.ts";
import { LearnError, type MadeBy } from "../learn/types.ts";
import { SKILL_NAME_RE } from "../../../skills/src/skills.ts";
import { scanText } from "../../../skills/src/scan.ts";
import { sharedSkillOk, shareCheck, withoutShareMark } from "../../../memory/src/propose.ts";
import type { ShareAnswer, ShareDeleted, ShareEntry, ShareList, SharePort, ShareScope } from "./skills_remote.ts";

export const SYNC_EVERY_MS = 60_000;
export const SYNC_CHECK_MS = 10_000;
/** A refused install is offered again after this long (the refusal may have been a passing fault of the change check). */
const RETRY_REFUSED_MS = 10 * 60_000;
const SHARED_FOLDER = /^(learned-|app-driver-)[a-z0-9-]*$/;
const DRIVER_PREFIX = "app-driver-";
const UID = /^[0-9a-f]{32}$/;
const SHA = /^[0-9a-f]{64}$/;

// ---- kept workflow skills -----------------------------------------------------------------------------

export const WORKFLOW_KIND = "workflow";
const WORKFLOW_MAX_BYTES = 64 * 1024;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
/** One identity per skill name across the machines (a newer version of the same skill replaces the older one). */
export const workflowUid = (skill: string): string => sha256(`workflow:${skill}`).slice(0, 32);

const isWorkflowPackage = (raw: unknown): boolean => !!raw && typeof raw === "object" && (raw as { kind?: unknown }).kind === WORKFLOW_KIND;

/** A kept workflow skill folder as a package, or null when it may not travel (no valid share mark, a candidate, too big). */
export function packWorkflowSkill(skill: string, md: string, machine: string): SharePackage | null {
  if (!SKILL_NAME_RE.test(skill) || Buffer.byteLength(md) > WORKFLOW_MAX_BYTES || !sharedSkillOk(md)) return null;
  const front = parseFrontmatter(md);
  if (front.name !== skill) return null;
  const meta = front.frontmatter["metadata"];
  const v = String((meta && typeof meta === "object" ? (meta as Record<string, unknown>)["version"] : undefined) ?? front.frontmatter["version"] ?? "1");
  return {
    v: 1,
    kind: WORKFLOW_KIND as SharePackage["kind"],
    skill,
    uid: workflowUid(skill),
    app_key: "",
    app_name: "",
    content_sha: sha256(md),
    version: /^[0-9A-Za-z.-]{1,32}$/.test(v) ? v : "1",
    steps_version: 1,
    ...(machine ? { made_on: machine.slice(0, 120) } : {}),
    files: [{ path: "SKILL.md", content: md }],
  };
}

/** The checks of an arriving workflow package: its shape, hash, share mark, the safety scan and the privacy check again. */
export function checkWorkflowPackage(raw: unknown, opts?: { allowReservedName?: boolean }): SharePackage {
  const bad = (reason: string): never => {
    throw new LearnError("E_SHARE_FORMAT", `This shared skill is not accepted: ${reason}.`);
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad("it is not a package");
  const p = raw as SharePackage;
  if (p.v !== 1 || !isWorkflowPackage(p)) bad("it is a kind of package this version does not know");
  if (typeof p.skill !== "string" || !SKILL_NAME_RE.test(p.skill) || p.uid !== workflowUid(p.skill)) bad("its identity is not well formed");
  if (!opts?.allowReservedName && isWindowsReservedName(p.skill)) throw new LearnError("E_SHARE_FORMAT", windowsReservedNameMessage(p.skill));
  if (p.made_on !== undefined && (typeof p.made_on !== "string" || p.made_on.length > 120)) bad("its source machine is not well formed");
  if (typeof p.version !== "string" || !/^[0-9A-Za-z.-]{1,32}$/.test(p.version)) bad("its version is not well formed");
  if (!Array.isArray(p.files) || p.files.length !== 1 || p.files[0]?.path !== "SKILL.md" || typeof p.files[0].content !== "string") bad("a workflow skill is one SKILL.md");
  const md = p.files[0]!.content;
  if (Buffer.byteLength(md) > WORKFLOW_MAX_BYTES) bad("it is too big");
  if (p.content_sha !== sha256(md)) bad("the content does not match its hash");
  if (!sharedSkillOk(md) || parseFrontmatter(md).name !== p.skill) bad("it was not checked for sharing on the machine it comes from");
  const scan = scanText(md);
  if (!scan.ok) bad(`the safety check refused SKILL.md: ${scan.reason}`);
  const privacy = shareCheck({ kind: "skill", text: withoutShareMark(md) });
  if (!privacy.ok) bad(`the privacy check refused it: ${privacy.reason}`);
  return p;
}

/** The one check of every arriving package (an app skill: share_pack.ts; a workflow skill: checkWorkflowPackage). */
export async function checkPackage(raw: unknown, opts?: { allowReservedName?: boolean }): Promise<SharePackage> {
  return isWorkflowPackage(raw) ? checkWorkflowPackage(raw, opts) : validatePackage(raw);
}

export type ShareAudit = (events: Array<{ kind: string; payload: Record<string, unknown>; sensitivity: "internal" }>) => Promise<unknown>;

async function audit(append: ShareAudit | undefined, action: "sent" | "installed" | "refused" | "removed", p: Record<string, unknown>): Promise<void> {
  // best effort: a ledger that is away never stops a skill from arriving or leaving
  await append?.([{ kind: `skill_share_${action}`, payload: { action, ...p }, sensitivity: "internal" }]).catch(() => undefined);
}

const why = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);
const union = (...lists: Array<string[] | undefined>): string[] => [...new Set(lists.flatMap((l) => l ?? []).filter(Boolean))];

function oneAtATime(): <T>(run: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (run) => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
}

async function readJson<T>(file: string, empty: T): Promise<T> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw err; // a record that cannot be read is not an empty one: deleted skills would come back
  }
  return { ...empty, ...(JSON.parse(text) as object) };
}
const writeJson = (file: string, value: unknown): Promise<void> => atomicWriteFile(file, `${JSON.stringify(value, null, 1)}\n`);

// ---- one machine ----------------------------------------------------------------------------------------------------

/** What this machine remembers about a skill folder (HubLockFile record_install). */
interface Installed {
  skill: string;
  identifier: string;
  app_key: string;
  source: string;
  trust_level: "local" | "realm";
  scan_verdict: "safe";
  content_hash: string;
  /** The hash of the folder right after an install: while it still has it, nobody changed the copy. */
  local_hash?: string;
  install_path: string;
  files: string[];
  /** Every version this machine has seen of it. */
  shas: string[];
  installed_at: string;
  updated_at: string;
}

interface ShareState {
  v: 1;
  dir: string;
  installed: Record<string, Installed>;
  hidden: Record<string, { skill: string; scope: ShareScope; shas: string[]; deleted_at: string }>;
  /** Packages for apps this machine has not opened yet. */
  waiting: Record<string, { package: SharePackage; history: string[]; since: string }>;
  /** App key by name -> the origin it was last seen at here. */
  apps: Record<string, string>;
  /**
   * Skills merged into another one here (the learn service's near-copy merge): no version of them is installed here again, from
   * any machine (a hidden entry alone lets a newer version back in). Hermes curator's absorbed_into.
   */
  merged?: Record<string, { skill: string; into: string; at: string }>;
}

interface Local {
  entry: ShareEntry;
  pkg: SharePackage;
  /** The hash of the folder as it is now. */
  hash: string;
  origin: string;
}

export interface SkillShareDeps {
  skillsDir: () => string;
  /** Where this machine keeps its sharing record. */
  stateFile: () => string;
  /** This machine's name (made_on of what it learns). */
  machine: string;
  /** The apps open now, by name and address. */
  panes?: () => Array<{ name: string; origin: string }>;
  /** The one install path: skills/src/adopt.ts createSkillAdopter. */
  install: (item: { name: string; files: Array<{ path: string; content: string }> }) => Promise<{ adopted: string[]; skipped: Array<{ name: string; reason: string }> }>;
  append?: ShareAudit;
  /** The switch skills.share (default on). */
  enabled?: () => boolean;
  now?: () => Date;
}

export interface SkillShare extends SharePort {
  /** The owner deleted this skill: "here" only (the default of a folder that disappears), or on "all" machines. */
  forget(skill: string, scope: ShareScope): Promise<void>;
  /**
   * The skill folder `skill` was merged into `into` here (a near-copy): it is removed on every machine (as forget "all") and no
   * version of it is ever installed here again, even one saved later on another machine. Call list() before the folder goes.
   */
  merged(skill: string, into: string): Promise<void>;
}

let nodeShare: SkillShare | null = null;
/** This node's sharing, for the page's Delete (null when the node has no sharing wired). */
export const nodeSkillShare = (): SkillShare | null => nodeShare;
export function setNodeSkillShare(share: SkillShare | null): void {
  nodeShare = share;
}
let nodeSync: SkillSync | null = null;
/** The overlord's realm sync (delete all learned skills, every machine); null on a minion. */
export const nodeSkillSync = (): SkillSync | null => nodeSync;
export function setNodeSkillSync(sync: SkillSync | null): void {
  nodeSync = sync;
}

function webOrigin(url: unknown): string {
  try {
    const u = new URL(String(url));
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
}

const isDir = (p: string): Promise<boolean> => fs.stat(p).then((s) => s.isDirectory(), () => false);
const there = (p: string): Promise<boolean> => fs.lstat(p).then(() => true, () => false);

/** `dir` with every folder called aux as auxiliary: 1.5.0 renames that folder, and what was installed in it is still there. */
const newName = (dir: string): string => dir.split(/[\\/]/).map((p) => (p === "aux" ? "auxiliary" : p)).join("/");

export function createSkillShare(d: SkillShareDeps): SkillShare {
  const queue = oneAtATime();
  const now = (): string => (d.now?.() ?? new Date()).toISOString();
  const enabled = (): boolean => d.enabled?.() ?? true;
  const reported = new Set<string>(); // unshareable skills already written to the ledger
  const panes = (): Array<{ name: string; origin: string }> => {
    try {
      return (d.panes?.() ?? []).map((p) => ({ name: p.name, origin: webOrigin(p.origin) })).filter((p) => p.name && p.origin);
    } catch {
      return [];
    }
  };

  const load = async (): Promise<ShareState> => {
    const s = await readJson<ShareState>(d.stateFile(), { v: 1, dir: d.skillsDir(), installed: {}, hidden: {}, waiting: {}, apps: {}, merged: {} });
    // another skills folder than last time: what is not in this one was not deleted by anybody
    if (newName(s.dir) !== newName(d.skillsDir())) s.installed = {};
    s.dir = d.skillsDir();
    return s;
  };
  const save = (s: ShareState): Promise<void> => writeJson(d.stateFile(), s);

  /** One folder as a package, and where its app is. Throws when it cannot travel. */
  async function pack(folder: string): Promise<{ pkg: SharePackage; origin: string; status?: string; savedAt: Date }> {
    const dir = path.join(d.skillsDir(), folder);
    const files = await readSkillFolder(dir);
    const md = files.find((f) => f.path === "SKILL.md")?.content ?? "";
    let origin = "";
    let status: string | undefined;
    let madeBy: MadeBy = "learn_api";
    let appName: string | undefined;
    if (folder.startsWith(LEARNED_PREFIX)) {
      const data = JSON.parse(skillJson(md) ?? "null") as { app?: { origin?: string }; test?: { status?: string }; repaired?: unknown } | null;
      origin = webOrigin(data?.app?.origin);
      status = data?.test?.status;
      madeBy = data?.repaired ? "repair" : "explore";
    } else {
      const listed = parseFrontmatter(md).frontmatter["app_origins"];
      origin = webOrigin(Array.isArray(listed) ? listed[0] : listed);
      appName = panes().find((p) => p.origin === origin)?.name;
    }
    // madeOn and madeBy on every pack, else a skill changed here keeps the other machine's names (SHARE-1 review)
    const pkg = await packSkill({ skill: folder, files, madeOn: d.machine, madeBy, ...(appName ? { appName } : {}) });
    let savedAt = new Date(0);
    for (const f of files) {
      if (f.path.startsWith("references/")) continue;
      const m = (await fs.stat(path.join(dir, f.path))).mtime;
      if (m > savedAt) savedAt = m;
    }
    return { pkg, origin, ...(status ? { status } : {}), savedAt };
  }

  /** A kept workflow skill folder as a package, or null when it does not travel. */
  async function packWorkflow(folder: string): Promise<{ pkg: SharePackage; origin: string; savedAt: Date } | null> {
    const file = path.join(d.skillsDir(), folder, "SKILL.md");
    const md = await fs.readFile(file, "utf8").catch(() => "");
    const pkg = md ? packWorkflowSkill(folder, md, d.machine) : null;
    if (!pkg) return null;
    return { pkg, origin: "", savedAt: (await fs.stat(file)).mtime };
  }

  /** Every skill folder that may travel, and what disappeared since the last look. Changes `s`. */
  async function scan(s: ShareState): Promise<{ locals: Local[]; unshared: Array<{ skill: string; reason: string }> }> {
    const locals: Local[] = [];
    const unshared: Array<{ skill: string; reason: string }> = [];
    const root = d.skillsDir();
    if (!(await isDir(root))) return { locals, unshared };
    for (const p of panes()) s.apps[appKey(p.name)] = p.origin;
    // Every other folder is looked at only for a kept workflow skill with a valid share mark
    const folders = (await fs.readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
    for (const folder of folders) {
      if (!(await there(path.join(root, folder, "SKILL.md")))) continue;
      let got: Awaited<ReturnType<typeof pack>>;
      try {
        if (SHARED_FOLDER.test(folder)) got = await pack(folder);
        else {
          const wf = await packWorkflow(folder);
          if (!wf) continue;
          got = wf;
        }
      } catch (err) {
        unshared.push({ skill: folder, reason: why(err) });
        if (!reported.has(`${folder}:${why(err)}`)) {
          reported.add(`${folder}:${why(err)}`);
          await audit(d.append, "refused", { skill: folder, source: d.machine, verdict: "refused", extra: why(err) });
        }
        continue;
      }
      const { pkg, origin } = got;
      let rec = s.installed[folder];
      if (rec && rec.app_key !== pkg.app_key) rec = undefined;
      const hash = pkg.content_sha;
      // Hermes' origin hash: a copy still as it arrived is the version it arrived as
      const version = rec?.local_hash === hash ? rec.content_hash : hash;
      rec ??= { skill: folder, identifier: pkg.uid, app_key: pkg.app_key, source: pkg.made_on ?? d.machine, trust_level: "local", scan_verdict: "safe", content_hash: version, install_path: folder, files: [], shas: [], installed_at: now(), updated_at: now() };
      if (!rec.local_hash && rec.content_hash !== version) Object.assign(rec, { content_hash: version, updated_at: now() });
      rec.files = pkg.files.map((f) => f.path);
      rec.shas = union(rec.shas, [version]);
      s.installed[folder] = rec;
      const hidden = s.hidden[rec.identifier];
      if (hidden && !hidden.shas.includes(version)) delete s.hidden[rec.identifier]; // learned again, newer
      if (origin) s.apps[pkg.app_key] = origin;
      locals.push({
        pkg: { ...pkg, uid: rec.identifier },
        hash,
        origin,
        entry: {
          uid: rec.identifier,
          skill: folder,
          kind: pkg.kind,
          app_key: pkg.app_key,
          content_sha: version,
          saved_at: got.savedAt.toISOString(),
          state: "present",
          ...(got.status ? { status: got.status } : {}),
          ...(pkg.made_on ? { made_on: pkg.made_on } : {}),
          ...(pkg.made_by ? { made_by: pkg.made_by } : {}),
        },
      });
    }
    // a folder that is gone was deleted here (or merged away): it is never put back here unless a newer version is learned
    for (const [folder, rec] of Object.entries(s.installed)) {
      if (await there(path.join(root, folder, "SKILL.md"))) continue;
      delete s.installed[folder];
      if (locals.some((l) => l.entry.uid === rec.identifier)) continue;
      const old = s.hidden[rec.identifier];
      s.hidden[rec.identifier] = { skill: folder, scope: old?.scope ?? "here", shas: union(old?.shas, rec.shas), deleted_at: old?.deleted_at ?? now() };
    }
    return { locals, unshared };
  }

  const originFor = (pkg: SharePackage, locals: Local[], s: ShareState): string =>
    locals.find((l) => l.pkg.app_key === pkg.app_key && l.origin)?.origin ??
    panes().find((p) => appKey(p.name, pkg.mcp_server) === pkg.app_key)?.origin ??
    s.apps[pkg.app_key] ??
    s.apps[appKey(pkg.app_name)] ??
    "";

  async function refuse(pkg: Partial<SharePackage> | undefined, reason: string): Promise<ShareAnswer> {
    await audit(d.append, "refused", { skill: String(pkg?.skill ?? "").slice(0, 64), source: String(pkg?.made_on ?? "").slice(0, 120), trust_level: "realm", verdict: "refused", content_hash: String(pkg?.content_sha ?? "").slice(0, 64), extra: reason });
    return { state: "refused", reason };
  }

  /** The install rules for one checked package. Changes `s`. */
  async function place(s: ShareState, pkg: SharePackage, history: string[], locals: Local[]): Promise<ShareAnswer> {
    // A copy merged into another skill here never comes back, whatever version another machine has
    const into = s.merged?.[pkg.uid];
    if (into && !locals.some((l) => l.entry.uid === pkg.uid)) {
      delete s.waiting[pkg.uid];
      return { state: "hidden", reason: `it was merged into ${into.into} on this machine` };
    }
    const hidden = s.hidden[pkg.uid];
    if (hidden?.shas.includes(pkg.content_sha)) return { state: "hidden", reason: "it was deleted on this machine" };
    const have = locals.find((l) => l.entry.uid === pkg.uid);
    const old = have ? s.installed[have.entry.skill] : undefined;
    if (have && old && have.entry.content_sha === pkg.content_sha) {
      Object.assign(old, { content_hash: pkg.content_sha, local_hash: have.hash, shas: union(old.shas, history, [pkg.content_sha]) });
      delete s.waiting[pkg.uid];
      return { state: "same", skill: have.entry.skill };
    }
    if (have && !history.includes(have.entry.content_sha) && old?.local_hash !== have.hash) {
      return { state: "kept", skill: have.entry.skill, reason: "this machine changed this skill, so its own copy was kept" };
    }
    if (isWorkflowPackage(pkg)) return placeWorkflow(s, pkg, history, have, old);
    const origin = have?.origin || originFor(pkg, locals, s);
    if (!origin) {
      s.waiting[pkg.uid] = { package: pkg, history, since: now() };
      return { state: "waiting", reason: "waiting for the app on this machine" };
    }
    let unpacked: Awaited<ReturnType<typeof unpackSkill>>;
    try {
      unpacked = await unpackSkill(pkg, { origin });
    } catch (err) {
      return refuse(pkg, why(err));
    }
    let folder = have?.entry.skill ?? unpacked.skill;
    let files = unpacked.files;
    if (!have && (await there(path.join(d.skillsDir(), folder)))) {
      if (folder.startsWith(DRIVER_PREFIX)) return { state: "kept", skill: folder, reason: "another skill of this machine already uses this app address" };
      // another skill under the same folder name: both are kept
      for (let i = 2; await there(path.join(d.skillsDir(), folder)); i++) folder = `${unpacked.skill.slice(0, 60)}-${i}`;
    }
    // the name in SKILL.md is the folder's: this machine's own folder of the skill may be called otherwise
    if (folder !== unpacked.skill) files = files.map((f) => (f.path === "SKILL.md" ? { path: f.path, content: f.content.replace(/^name: .*$/m, () => `name: ${folder}`) } : f));
    const done = await d.install({ name: folder, files });
    if (!done.adopted.includes(folder)) {
      const reason = done.skipped[0]?.reason ?? "it was not installed";
      if (reason === "pinned") return { state: "kept", skill: folder, reason: "this machine's copy is pinned" };
      if (reason === "opt_out") return { state: "hidden", skill: folder, reason: "this machine is set not to take this skill" };
      return refuse(pkg, reason);
    }
    const local = (await pack(folder)).pkg.content_sha;
    s.installed[folder] = {
      skill: folder,
      identifier: pkg.uid,
      app_key: pkg.app_key,
      source: pkg.made_on ?? "",
      trust_level: "realm",
      scan_verdict: "safe",
      content_hash: pkg.content_sha,
      local_hash: local,
      install_path: folder,
      files: files.map((f) => f.path),
      shas: union(old?.shas, history, [pkg.content_sha]),
      installed_at: old?.installed_at ?? now(),
      updated_at: now(),
    };
    delete s.waiting[pkg.uid];
    delete s.hidden[pkg.uid];
    await audit(d.append, "installed", { skill: folder, uid: pkg.uid, source: pkg.made_on ?? "", trust_level: "realm", verdict: "safe", content_hash: pkg.content_sha });
    return { state: "installed", skill: folder };
  }

  /** A workflow skill needs no app: installed under its own name (a same-named skill of this machine is kept). */
  async function placeWorkflow(s: ShareState, pkg: SharePackage, history: string[], have: Local | undefined, old: Installed | undefined): Promise<ShareAnswer> {
    const folder = have?.entry.skill ?? pkg.skill;
    if (!have && (await there(path.join(d.skillsDir(), folder)))) return { state: "kept", skill: folder, reason: "a skill of this machine already has this name" };
    const done = await d.install({ name: folder, files: pkg.files.map((f) => ({ path: f.path, content: f.content })) });
    if (!done.adopted.includes(folder)) {
      const reason = done.skipped[0]?.reason ?? "it was not installed";
      if (reason === "pinned") return { state: "kept", skill: folder, reason: "this machine's copy is pinned" };
      if (reason === "opt_out") return { state: "hidden", skill: folder, reason: "this machine is set not to take this skill" };
      return refuse(pkg, reason);
    }
    const local = (await packWorkflow(folder))?.pkg.content_sha ?? pkg.content_sha;
    s.installed[folder] = {
      skill: folder,
      identifier: pkg.uid,
      app_key: pkg.app_key,
      source: pkg.made_on ?? "",
      trust_level: "realm",
      scan_verdict: "safe",
      content_hash: pkg.content_sha,
      local_hash: local,
      install_path: folder,
      files: pkg.files.map((f) => f.path),
      shas: union(old?.shas, history, [pkg.content_sha]),
      installed_at: old?.installed_at ?? now(),
      updated_at: now(),
    };
    delete s.waiting[pkg.uid];
    delete s.hidden[pkg.uid];
    await audit(d.append, "installed", { skill: folder, uid: pkg.uid, source: pkg.made_on ?? "", trust_level: "realm", verdict: "safe", content_hash: pkg.content_sha, version: pkg.version });
    return { state: "installed", skill: folder };
  }

  /** Waiting packages whose app is known now are installed. */
  async function wake(s: ShareState): Promise<void> {
    if (Object.keys(s.waiting).length === 0) return;
    const { locals } = await scan(s);
    for (const w of Object.values(s.waiting)) {
      if (!originFor(w.package, locals, s)) continue;
      try {
        const answer = await place(s, await checkPackage(w.package), w.history, locals);
        if (answer.state !== "waiting") delete s.waiting[w.package.uid];
      } catch (err) {
        if (err instanceof LearnError) delete s.waiting[w.package.uid]; // else: tried again at the next look
      }
    }
  }

  /** Deleted (or merged away) here: hidden on `scope`; a merge also keeps the folder's identity as merged for good. */
  async function hide(skill: string, scope: ShareScope, into?: string): Promise<void> {
    const s = await load();
    if (await there(path.join(d.skillsDir(), skill, "SKILL.md"))) await scan(s);
    const rec = s.installed[skill];
    const uid = rec?.identifier ?? Object.keys(s.hidden).find((u) => s.hidden[u]!.skill === skill);
    if (!uid) return;
    const old = s.hidden[uid];
    s.hidden[uid] = { skill, scope: old?.scope === "all" ? "all" : scope, shas: union(old?.shas, rec?.shas), deleted_at: now() };
    if (into !== undefined) (s.merged ??= {})[uid] = { skill, into, at: now() };
    await save(s);
  }

  return {
    list: () =>
      queue(async (): Promise<ShareList> => {
        if (!enabled()) return { off: true, skills: [], deleted: [] };
        const s = await load();
        for (const p of panes()) s.apps[appKey(p.name)] = p.origin;
        await wake(s);
        const { locals, unshared } = await scan(s);
        await save(s);
        const waiting = Object.values(s.waiting).map((w): ShareEntry => ({
          uid: w.package.uid,
          skill: w.package.skill,
          kind: w.package.kind,
          app_key: w.package.app_key,
          content_sha: w.package.content_sha,
          saved_at: w.since,
          state: "waiting",
          reason: "waiting for the app on this machine",
        }));
        const deleted: ShareDeleted[] = Object.entries(s.hidden).map(([uid, h]) => ({ uid, scope: h.scope, shas: h.shas, deleted_at: h.deleted_at }));
        return { skills: [...locals.map((l) => l.entry), ...waiting], deleted, ...(unshared.length ? { unshared } : {}) };
      }),

    get: (uid) =>
      queue(async () => {
        if (!enabled()) throw new Error("sharing is switched off on this machine");
        const s = await load();
        const found = (await scan(s)).locals.find((l) => l.entry.uid === uid);
        await save(s);
        if (!found) throw new Error("this machine has no such skill");
        return found.pkg;
      }),

    install: (raw, history) =>
      queue(async () => {
        if (!enabled()) return { state: "refused" as const, reason: "sharing is switched off on this machine" };
        const s = await load();
        const locals = (await scan(s)).locals;
        const rawUid = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { uid?: unknown }).uid : undefined;
        const held = typeof rawUid === "string" && locals.some((l) => l.entry.uid === rawUid);
        let pkg: SharePackage;
        try {
          pkg = await checkPackage(raw, { allowReservedName: held });
        } catch (err) {
          await save(s);
          return refuse(raw, why(err));
        }
        if (!UID.test(pkg.uid)) {
          await save(s);
          return refuse(pkg, "its identity is not well formed");
        }
        const answer = await place(s, pkg, history, locals);
        await save(s);
        return answer;
      }),

    remove: (uid, o) =>
      queue(async (): Promise<ShareAnswer> => {
        if (!enabled()) return { state: "refused", reason: "sharing is switched off on this machine" };
        const s = await load();
        const { locals } = await scan(s);
        delete s.waiting[uid];
        const mine = locals.filter((l) => l.entry.uid === uid);
        // learned here after it was removed elsewhere: that is a newer skill
        const newer = mine.find((l) => !o.history.includes(l.entry.content_sha) && l.entry.saved_at > o.deleted_at);
        if (newer) {
          await save(s);
          return { state: "kept", skill: newer.entry.skill, reason: "this machine learned it again after it was removed" };
        }
        const root = d.skillsDir();
        const store = new SkillStore({ home: path.dirname(root), sharedDir: root, append: async (e) => void (await d.append?.(e as never)) });
        const shas = union(s.hidden[uid]?.shas, o.history);
        for (const l of mine) {
          try {
            await store.manage({ action: "archive", name: l.entry.skill }); // files are kept in .archive, nothing is deleted
          } catch (err) {
            await save(s);
            return { state: "kept", skill: l.entry.skill, reason: why(err) };
          }
          shas.push(...(s.installed[l.entry.skill]?.shas ?? [l.entry.content_sha]));
          delete s.installed[l.entry.skill];
        }
        s.hidden[uid] = { skill: mine[0]?.entry.skill ?? s.hidden[uid]?.skill ?? "", scope: "all", shas: union(shas), deleted_at: o.deleted_at || now() };
        await save(s);
        if (mine.length === 0) return { state: "absent" };
        await audit(d.append, "removed", { skill: mine[0]!.entry.skill, uid, content_hash: mine[0]!.entry.content_sha });
        return { state: "removed", skill: mine[0]!.entry.skill };
      }),

    forget: (skill, scope) => queue(() => hide(skill, scope)),

    merged: (skill, into) => queue(() => hide(skill, "all", into)),
  };
}

// ---- the overlord ---------------------------------------------------------------------------------------------------

/** A list is another machine's data: only well formed rows are looked at, so one bad row never stops the sync. */
function checked(list: ShareList): ShareList {
  const text = (...v: unknown[]): boolean => v.every((x) => typeof x === "string");
  return {
    skills: list.skills.filter((x) => x && text(x.uid, x.skill, x.content_sha, x.saved_at, x.state)),
    deleted: list.deleted.filter((g) => g && text(g.uid, g.scope) && Array.isArray(g.shas)),
  };
}

export interface RealmSkill {
  /** The machine the current version came from. */
  source: string;
  identifier: string;
  trust_level: "realm";
  scan_verdict: "safe";
  content_hash: string;
  /** Where the current package is, under the realm folder. */
  install_path: string;
  files: string[];
  installed_at: string;
  updated_at: string;
  skill: string;
  app_key: string;
  version: string;
  made_on?: string;
  made_by?: MadeBy;
  /** Every version the realm holds. */
  history: string[];
  deleted_at?: string;
  /** What each machine said about the last version offered to it. */
  answered: Record<string, { sha: string; state: string; at: string; reason?: string }>;
  /** Each machine's own test result of the current version. */
  works_on: Record<string, string>;
}

export interface RealmIndex {
  v: 1;
  skills: Record<string, RealmSkill>;
  /** Versions the checks refused (uid:hash), so they are not asked for again. */
  refused: Record<string, string>;
}

export interface SkillSyncDeps {
  /** <overlord state>/realm-skills; the overlord is its only writer. */
  realmDir: () => string;
  self: { name: string; port: SharePort };
  /** The OTHER machines of the realm. */
  machines: () => Promise<Array<{ node: string; name?: string; online: boolean }>>;
  remote: (node: string) => SharePort;
  append?: ShareAudit;
  enabled?: () => boolean;
  now?: () => Date;
  everyMs?: number;
  checkMs?: number;
  onError?: (err: unknown) => void;
}

export interface SkillSync {
  /** One full pass: pull what is new, remove what was removed, install what is missing. */
  tick(): Promise<void>;
  /**
   * Every skill the realm holds is marked deleted now, so the next pass removes it from
   * every machine (as a tombstone does; a machine that learned it again later keeps that newer one). Returns how many were marked.
   */
  forgetAll(): Promise<number>;
  /** A pass when one is due, or when a machine (re)connected. */
  check(): Promise<void>;
  start(): () => void;
  index(): Promise<RealmIndex>;
  /** What the last pass saw of each machine. */
  machines(): Array<{ node: string; shares: boolean; reason?: string }>;
}

interface Seen {
  node: string;
  name: string;
  port: SharePort;
  list: ShareList;
}

export function createSkillSync(d: SkillSyncDeps): SkillSync {
  const queue = oneAtATime();
  const date = (): Date => d.now?.() ?? new Date();
  const now = (): string => date().toISOString();
  const enabled = (): boolean => d.enabled?.() ?? true;
  const onError = d.onError ?? (() => {});
  const indexFile = (): string => path.join(d.realmDir(), "index.json");
  const index = (): Promise<RealmIndex> => readJson<RealmIndex>(indexFile(), { v: 1, skills: {}, refused: {} });
  let seenMachines: Array<{ node: string; shares: boolean; reason?: string }> = [];
  let last = 0;
  let online = new Set<string>();

  const others = async (): Promise<Array<{ node: string; name?: string; online: boolean }>> => (await d.machines()).filter((m) => m.online);

  /** The list of every machine that answers; one that does not is left out of this pass. */
  async function lists(): Promise<Seen[]> {
    const targets = [{ node: "self", name: d.self.name, port: d.self.port }, ...(await others()).map((m) => ({ node: m.node, name: m.name ?? m.node, port: d.remote(m.node) }))];
    const states: Array<{ node: string; shares: boolean; reason?: string }> = [];
    const got = await Promise.all(
      targets.map(async (t): Promise<Seen | null> => {
        try {
          const list = await t.port.list();
          states.push({ node: t.node, shares: !list.off, ...(list.off ? { reason: "sharing is switched off there" } : {}) });
          return list.off ? null : { ...t, list: checked(list) };
        } catch (err) {
          states.push({ node: t.node, shares: false, reason: why(err) });
          return null;
        }
      }),
    );
    seenMachines = states;
    return got.filter((s): s is Seen => s !== null);
  }

  /** "Remove from every machine", said by a machine that had the current version. */
  async function tombstones(ix: RealmIndex, seen: Seen[]): Promise<void> {
    for (const m of seen) {
      for (const gone of m.list.deleted) {
        const e = ix.skills[gone.uid];
        if (gone.scope !== "all" || !e || e.deleted_at || !gone.shas.includes(e.content_hash)) continue;
        e.deleted_at = e.updated_at = now();
        await audit(d.append, "removed", { skill: e.skill, uid: gone.uid, source: m.name, content_hash: e.content_hash });
      }
    }
  }

  /** Versions the realm has never seen: fetched, checked and kept. The latest save of a pass becomes current. */
  async function pull(ix: RealmIndex, seen: Seen[]): Promise<void> {
    const fresh: Array<{ m: Seen; x: ShareEntry }> = [];
    for (const m of seen) {
      for (const x of m.list.skills) {
        if (x.state !== "present" || !UID.test(x.uid) || !SHA.test(x.content_sha) || ix.refused[`${x.uid}:${x.content_sha}`]) continue;
        if (m.list.deleted.some((g) => g.uid === x.uid && g.shas.includes(x.content_sha))) continue; // being deleted there
        const e = ix.skills[x.uid];
        // a version the realm holds is an old copy; a tombstone also beats anything saved before it
        if (e && (e.history.includes(x.content_sha) || (e.deleted_at && !(x.saved_at > e.deleted_at)))) continue;
        fresh.push({ m, x });
      }
    }
    fresh.sort((a, b) => (a.x.saved_at < b.x.saved_at ? -1 : a.x.saved_at > b.x.saved_at ? 1 : 0));
    for (const { m, x } of fresh) {
      if (ix.skills[x.uid]?.history.includes(x.content_sha)) continue;
      let pkg: SharePackage;
      try {
        const got = await m.port.get(x.uid);
        try {
          pkg = await checkPackage(got, { allowReservedName: Boolean(ix.skills[x.uid]) });
          if (pkg.uid !== x.uid || pkg.content_sha !== x.content_sha) continue; // changed since the list: next pass
        } catch (err) {
          ix.refused[`${x.uid}:${x.content_sha}`] = why(err);
          await audit(d.append, "refused", { skill: x.skill.slice(0, 64), uid: x.uid, source: m.name, trust_level: "realm", verdict: "refused", content_hash: x.content_sha, extra: why(err) });
          continue;
        }
      } catch (err) {
        onError(err);
        continue;
      }
      const where = `${pkg.uid}/${pkg.content_sha}`;
      await writeJson(path.join(d.realmDir(), where, "package.json"), pkg);
      const old = ix.skills[pkg.uid];
      ix.skills[pkg.uid] = {
        source: m.name,
        identifier: pkg.uid,
        trust_level: "realm",
        scan_verdict: "safe",
        content_hash: pkg.content_sha,
        install_path: where,
        files: pkg.files.map((f) => f.path),
        installed_at: old?.installed_at ?? now(),
        updated_at: now(),
        skill: pkg.skill,
        app_key: pkg.app_key,
        version: pkg.version,
        ...(pkg.made_on ? { made_on: pkg.made_on } : {}),
        ...(pkg.made_by ? { made_by: pkg.made_by } : {}),
        history: union(old?.history, [pkg.content_sha]),
        answered: old?.answered ?? {},
        works_on: {},
      };
    }
  }

  /** Brings each machine to the realm's current state. */
  async function push(ix: RealmIndex, seen: Seen[]): Promise<void> {
    for (const [uid, e] of Object.entries(ix.skills)) {
      let pkg: SharePackage | undefined;
      for (const m of seen) {
        const mine = m.list.skills.filter((x) => x.uid === uid);
        for (const x of mine) if (x.content_sha === e.content_hash && x.status) e.works_on[m.name] = x.status;
        const asked = e.answered[m.node];
        try {
          if (e.deleted_at) {
            if (mine.length === 0) continue;
            const a = await m.port.remove(uid, { deleted_at: e.deleted_at, history: e.history });
            e.answered[m.node] = { sha: e.content_hash, state: a.state, at: now(), ...(a.reason ? { reason: a.reason } : {}) };
            continue;
          }
          if (mine.some((x) => x.content_sha === e.content_hash)) continue;
          if (m.list.deleted.some((g) => g.uid === uid && g.shas.includes(e.content_hash))) continue;
          if (asked?.sha === e.content_hash && (asked.state === "kept" || asked.state === "hidden" || (asked.state === "refused" && date().getTime() - Date.parse(asked.at) < RETRY_REFUSED_MS))) continue;
          pkg ??= await checkPackage(JSON.parse(await fs.readFile(path.join(d.realmDir(), e.install_path, "package.json"), "utf8")), { allowReservedName: true });
          await audit(d.append, "sent", { skill: e.skill, uid, source: e.source, to: m.name, trust_level: e.trust_level, verdict: e.scan_verdict, content_hash: e.content_hash });
          const a = await m.port.install(pkg, e.history);
          e.answered[m.node] = { sha: e.content_hash, state: a.state, at: now(), ...(a.reason ? { reason: a.reason } : {}) };
        } catch (err) {
          onError(err);
        }
      }
    }
  }

  const tick = (): Promise<void> =>
    queue(async () => {
      if (!enabled()) return;
      last = date().getTime();
      const seen = await lists();
      const ix = await index();
      await tombstones(ix, seen);
      await pull(ix, seen);
      await writeJson(indexFile(), ix); // the realm copy is kept before anything is sent
      await push(ix, seen);
      await writeJson(indexFile(), ix);
    });

  let checking = false;
  const check = async (): Promise<void> => {
    if (!enabled() || checking) return;
    checking = true;
    try {
      const here = new Set((await others()).map((m) => m.node));
      const joined = [...here].some((n) => !online.has(n));
      online = here;
      if (joined || date().getTime() - last >= (d.everyMs ?? SYNC_EVERY_MS)) await tick();
    } finally {
      checking = false;
    }
  };

  const forgetAll = async (): Promise<number> => {
    const n = await queue(async () => {
      const ix = await index();
      let marked = 0;
      for (const [uid, e] of Object.entries(ix.skills)) {
        if (e.deleted_at) continue;
        e.deleted_at = e.updated_at = now();
        marked++;
        await audit(d.append, "removed", { skill: e.skill, uid, source: d.self.name, content_hash: e.content_hash, extra: "delete all learned skills" });
      }
      if (marked > 0) await writeJson(indexFile(), ix);
      return marked;
    });
    void tick().catch(onError); // the machines are told now, not at the next minute
    return n;
  };

  return {
    tick,
    forgetAll,
    check,
    start() {
      const timer = setInterval(() => void check().catch(onError), d.checkMs ?? SYNC_CHECK_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    },
    index,
    machines: () => seenMachines,
  };
}
