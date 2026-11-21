// Shared helpers for the skill and notes tools (card T032): ledger append seam, atomic writes, containment,
// filesystem-safe timestamps.

import fsp from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

/** One event for core `ledger.append` (docs/spec/05-design.md section 2.2; kinds from schema/v1/events.json). */
export interface AppendEvent {
  kind: "skill_write" | "memory_write";
  payload: Record<string, unknown>;
  sensitivity: "public" | "internal" | "secret";
}

/**
 * Appends events to the core ledger and resolves once they are durable. T034 binds it to the agent's core
 * client; tests pass a fake. A rejection means the write did not happen: the tools change no file.
 */
export type AppendFn = (events: AppendEvent[]) => Promise<unknown>;

/** Atomic write: temp file in the same directory, then rename over the target. Creates parents. */
export async function atomicWrite(abs: string, data: string | Buffer): Promise<void> {
  const dir = path.dirname(abs);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.trellis-tmp-${randomBytes(6).toString("hex")}`);
  let mode: number | undefined;
  try {
    mode = (await fsp.stat(abs)).mode & 0o7777;
  } catch {
    mode = undefined;
  }
  try {
    await fsp.writeFile(tmp, data, mode !== undefined ? { mode } : {});
    await fsp.rename(tmp, abs);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** True when `p` is `root` or inside it (both absolute, already resolved). Case-insensitive on Windows. */
export function isInside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

/** realpath of the deepest existing ancestor of `p`, with the missing tail re-appended. */
export async function realpathLoose(p: string): Promise<string> {
  const tail: string[] = [];
  let cur = p;
  for (;;) {
    try {
      const r = await fsp.realpath(cur);
      return tail.length ? path.join(r, ...tail.reverse()) : r;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** `20261121T150700123Z`: sortable, no characters Windows forbids in file names. */
export function stamp(d: Date): string {
  return d.toISOString().replace(/[-:.]/g, "");
}

/** A path under `dir` named `base`, `base-2`, `base-3`... that does not exist yet. */
export async function freshPath(dir: string, base: string): Promise<string> {
  for (let i = 1; ; i++) {
    const p = path.join(dir, i === 1 ? base : `${base}-${i}`);
    try {
      await fsp.lstat(p);
    } catch {
      return p;
    }
  }
}

/** Unicode code points, the unit of the notes character budgets. */
export function charCount(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

export function countOccurrences(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}
