// R113g (Kheira v1.0.7): the one safe save for every state file. Write a temp file in the same folder, flush it to
// disk, then rename it over the target, so a reader sees the old file or the new file and never half of one, and a
// crash or a second save at the same moment cannot tear it. Every temp name is random, so two saves in the same
// millisecond (or the same process) never share one. Same recipe as aux-node/src/config.ts and mission assist.ts.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export interface AtomicWriteOptions {
  /** File mode for the new file. Left out: keep the mode the target file has now (new files get the default). */
  mode?: number;
}

export interface AtomicJsonOptions extends AtomicWriteOptions {
  /** JSON.stringify indent (the file stays plain JSON). */
  space?: number;
  /** Add one newline at the end. */
  newline?: boolean;
}

function tempName(abs: string): string {
  return path.join(path.dirname(abs), `.${path.basename(abs)}.trellis-tmp-${randomBytes(6).toString("hex")}`);
}

function jsonText(value: unknown, opts?: AtomicJsonOptions): string {
  const text = JSON.stringify(value, null, opts?.space);
  if (text === undefined) throw new TypeError("atomicWriteJson: value cannot be saved as JSON");
  return opts?.newline ? `${text}\n` : text;
}

/** Atomic write: temp file in the same folder, fsync, rename over the target. Creates parent folders. */
export async function atomicWriteFile(abs: string, data: string | Buffer, opts?: AtomicWriteOptions): Promise<void> {
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  const tmp = tempName(abs);
  let mode = opts?.mode;
  if (mode === undefined) {
    try {
      mode = (await fsp.stat(abs)).mode & 0o7777;
    } catch {
      mode = undefined;
    }
  }
  try {
    const fh = await fsp.open(tmp, "w", mode ?? 0o666);
    try {
      await fh.writeFile(data);
      if (mode !== undefined) await fh.chmod(mode); // the process umask must not narrow an asked-for mode
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fsp.rename(tmp, abs);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** Same as atomicWriteFile, for code that cannot be async. */
export function atomicWriteFileSync(abs: string, data: string | Buffer, opts?: AtomicWriteOptions): void {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = tempName(abs);
  let mode = opts?.mode;
  if (mode === undefined) {
    try {
      mode = fs.statSync(abs).mode & 0o7777;
    } catch {
      mode = undefined;
    }
  }
  try {
    const fd = fs.openSync(tmp, "w", mode ?? 0o666);
    try {
      fs.writeFileSync(fd, data);
      if (mode !== undefined) fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, abs);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* nothing more to do */
    }
    throw err;
  }
}

/** Save a value as JSON, atomically. The value is turned into text before any file is touched. */
export async function atomicWriteJson(abs: string, value: unknown, opts?: AtomicJsonOptions): Promise<void> {
  await atomicWriteFile(abs, jsonText(value, opts), opts);
}

/** Same as atomicWriteJson, for code that cannot be async. */
export function atomicWriteJsonSync(abs: string, value: unknown, opts?: AtomicJsonOptions): void {
  atomicWriteFileSync(abs, jsonText(value, opts), opts);
}
