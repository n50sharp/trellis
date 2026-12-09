// C14 (Kheira v1.1.0 M13c): the version keep for text skills. docs/78-v110-design.md 5.4 point 3 ("Version keep for text
// skills") and point 4 ("Never delete"), 6.4 (safe writes). `skill_write` carries only a diff_ref, so a text skill could not be
// rolled back from the ledger alone (design 5.0): on every write of a skill (patch, write_file, archive) the bytes it had
// BEFORE the write are kept under <state>/skill-versions/<skill>/<hash12>/ (outside the skills folder, so sharing and the
// curator never see it). Kept per skill: the last working one + the KEEP_NEWEST newest. Text skills are never rolled back
// automatically (their signal is weak); restoreTextVersion is the owner's rollback (asked in chat, C9), never a job's.
//
// Ported from Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) tools/skill_ledger.py:
// - the content-addressed before-state (`before: [{path, sha256}]` + _store_blob): here one folder per content hash, so the
//   same bytes are kept once;
// - rollback_entry: (1) pre-check that every needed file of the version exists before any change ("nothing was changed"),
//   (2) a safety entry of the CURRENT state first, so the rollback itself is undoable, (3) only then restore.
// Kheira: aux-sdk atomicWriteFile with its rename retry (R162) for every file written here; aux-sdk fingerprint.ts skillHash
// (C12, the one hash) for the folder name, so a kept version's name is the skill_hash a run record carries.

import fsp from "node:fs/promises";
import path from "node:path";
import { atomicWriteFile } from "@trellis/aux-sdk";
import { skillHash } from "../../aux-sdk/src/fingerprint.ts";

/** Kept per skill besides the last working version. */
export const KEEP_NEWEST = 4;
/** The folder name under the aux state dir. */
export const VERSIONS_DIR_NAME = "skill-versions";
const META_FILE = "version.json";
const SKILL_FILE = "SKILL.md";

/** Where a node keeps text-skill versions and which ones matter. */
export interface VersionKeep {
  /** <state>/skill-versions */
  dir: string;
  /** Keep only for a skill that has a good run (design 5.4); absent = keep for every skill. */
  keep?(skill: string): boolean;
  /** skill_hash of the skill's last good run (never pruned). */
  lastWorkingHash?(skill: string): string | null | undefined;
  now?(): Date;
}

export interface KeptVersion {
  /** skillHash of the SKILL.md bytes (12 hex): the folder name. */
  hash: string;
  at: string;
  /** The write that replaced it. */
  op: string;
  version: string;
  /** Files kept, relative to the skill folder (SKILL.md first). */
  files: string[];
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX12 = /^[0-9a-f]{12}$/;

function safeRel(rel: string): boolean {
  if (!rel || path.isAbsolute(rel)) return false;
  const segs = rel.split(/[\\/]+/);
  return segs.every((s) => s !== "" && s !== "." && s !== "..");
}

function skillRoot(dir: string, skill: string): string {
  if (!SAFE_NAME.test(skill)) throw new Error(`bad skill name ${JSON.stringify(skill)}`);
  return path.join(dir, skill);
}

/**
 * Keeps the before-bytes of one write: SKILL.md plus every other listed file that exists now (relative to the skill folder).
 * The same SKILL.md bytes are kept once (the folder of that hash stays as it is). Returns the kept version, or null when
 * nothing was kept (the skill has no good run, or it has no SKILL.md). Prunes old versions after. Never touches the skill folder.
 */
export async function keepBefore(o: VersionKeep, skill: string, skillDir: string, rels: readonly string[], meta: { op: string; version: string }): Promise<KeptVersion | null> {
  if (o.keep && !o.keep(skill)) return null;
  let skillText: string;
  try {
    skillText = await fsp.readFile(path.join(skillDir, SKILL_FILE), "utf8");
  } catch {
    return null;
  }
  const hash = skillHash(skillText, "text");
  const root = skillRoot(o.dir, skill);
  const dest = path.join(root, hash);
  const old = await readMeta(dest);
  if (old) return old;
  const files: Array<{ rel: string; data: Buffer | string }> = [{ rel: SKILL_FILE, data: skillText }];
  for (const rel of rels) {
    const r = rel.split(path.sep).join("/");
    if (r === SKILL_FILE || !safeRel(r) || files.some((f) => f.rel === r)) continue;
    try {
      files.push({ rel: r, data: await fsp.readFile(path.join(skillDir, r)) });
    } catch {
      // a file the write creates has no before-bytes
    }
  }
  for (const f of files) await atomicWriteFile(path.join(dest, f.rel), f.data);
  const kept: KeptVersion = { hash, at: (o.now?.() ?? new Date()).toISOString(), op: meta.op, version: meta.version, files: files.map((f) => f.rel) };
  // the meta file last: a version without it is not listed (a half-kept one is never offered)
  await atomicWriteFile(path.join(dest, META_FILE), `${JSON.stringify(kept, null, 1)}\n`);
  await pruneVersions(o.dir, skill, o.lastWorkingHash?.(skill) ?? undefined);
  return kept;
}

async function readMeta(dir: string): Promise<KeptVersion | null> {
  try {
    const m = JSON.parse(await fsp.readFile(path.join(dir, META_FILE), "utf8")) as KeptVersion;
    if (!HEX12.test(m.hash) || !Array.isArray(m.files)) return null;
    return m;
  } catch {
    return null;
  }
}

/** The kept versions of a skill, newest first. */
export async function listVersions(dir: string, skill: string): Promise<KeptVersion[]> {
  let names: string[];
  try {
    names = await fsp.readdir(skillRoot(dir, skill));
  } catch {
    return [];
  }
  const out: KeptVersion[] = [];
  for (const n of names) {
    if (!HEX12.test(n)) continue;
    const m = await readMeta(path.join(dir, skill, n));
    if (m) out.push(m);
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.hash.localeCompare(b.hash)));
}

/** Design 5.4: keep the last working version + the KEEP_NEWEST newest; returns the hashes removed (only under `dir`). */
export async function pruneVersions(dir: string, skill: string, lastWorking?: string | null): Promise<string[]> {
  const all = await listVersions(dir, skill);
  const keep = new Set(all.slice(0, KEEP_NEWEST).map((v) => v.hash));
  if (lastWorking) keep.add(lastWorking);
  const gone: string[] = [];
  for (const v of all) {
    if (keep.has(v.hash)) continue;
    const at = path.join(skillRoot(dir, skill), v.hash);
    // only a kept-version folder of the versions store, never a skill folder
    if (path.dirname(path.dirname(at)) !== path.join(dir)) continue;
    await fsp.rm(at, { recursive: true, force: true });
    gone.push(v.hash);
  }
  return gone;
}

/** The files of one kept version (relative path -> bytes), or null when it is not kept or a listed file is missing. */
export async function readVersion(dir: string, skill: string, hash: string): Promise<Map<string, Buffer> | null> {
  if (!HEX12.test(hash)) return null;
  const at = path.join(skillRoot(dir, skill), hash);
  const m = await readMeta(at);
  if (!m) return null;
  const out = new Map<string, Buffer>();
  for (const rel of m.files) {
    if (!safeRel(rel)) return null;
    try {
      out.set(rel, await fsp.readFile(path.join(at, rel)));
    } catch {
      return null;
    }
  }
  return out;
}

/** What restoreTextVersion needs of the skill store (SkillStore satisfies it). */
export interface RestoreStore {
  /** The skill's folder now, or undefined when it is not there. */
  folderOf(name: string): Promise<string | undefined>;
  /** Writes these files of the skill as one `skill_write {op: "rollback"}` (ledger first), atomically. */
  restoreFiles(name: string, files: ReadonlyArray<{ rel: string; data: string | Buffer }>, why: string): Promise<{ version: string }>;
}

export interface RestoreResult {
  ok: boolean;
  /** Plain words for the owner. */
  text: string;
  /** The kept version holding the state before the restore (undo = restore this one). */
  safety?: string;
}

/**
 * The owner's rollback of a text skill to a kept version (Hermes skill_ledger.py rollback_entry): every file of that version
 * must be readable first (else nothing is changed), the current state is kept first as its own version (the safety entry; if
 * that fails nothing is changed), then the files are written back through the store (one skill_write, ledger first). Never
 * called by a background job: text skills are never rolled back automatically.
 */
export async function restoreTextVersion(store: RestoreStore, o: VersionKeep, skill: string, hash: string): Promise<RestoreResult> {
  const files = await readVersion(o.dir, skill, hash);
  if (!files) return { ok: false, text: `version ${hash} of ${skill} is not kept (or a file of it is missing); nothing was changed` };
  const folder = await store.folderOf(skill);
  if (!folder) return { ok: false, text: `skill ${skill} is not there; nothing was changed` };
  let safety: KeptVersion | null;
  try {
    // the safety entry keeps whatever bytes it finds, whatever o.keep says: the owner's undo must exist
    safety = await keepBefore({ ...o, keep: undefined }, skill, folder, [...files.keys()], { op: "rollback", version: "current" });
  } catch (e) {
    return { ok: false, text: `could not keep the current state first (${(e as Error).message}); nothing was changed` };
  }
  if (!safety) return { ok: false, text: `could not keep the current state of ${skill} first; nothing was changed` };
  if (safety.hash === hash) return { ok: true, text: `${skill} is already at version ${hash}`, safety: safety.hash };
  const r = await store.restoreFiles(skill, [...files].map(([rel, data]) => ({ rel, data })), `rolled back to version ${hash}`);
  return { ok: true, text: `I rolled ${skill} back to version ${hash} (now version ${r.version}). Undo: roll back to ${safety.hash}.`, safety: safety.hash };
}
