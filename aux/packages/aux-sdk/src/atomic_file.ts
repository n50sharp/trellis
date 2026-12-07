// R113g (Kheira v1.0.7): the one safe save for every state file. Write a temp file in the same folder, flush it to
// disk, then rename it over the target, so a reader sees the old file or the new file and never half of one, and a
// crash or a second save at the same moment cannot tear it. Every temp name is random, so two saves in the same
// millisecond (or the same process) never share one.
//
// R162 (Kheira v1.0.13): on Windows a rename over a file that another handle has open (a reader in this process,
// the antivirus, the search indexer) fails for a moment with EPERM / EACCES / EBUSY. The owner saw
// "EPERM: operation not permitted, rename '...assist.json.<pid>.<ms>.<rand>.tmp' -> '...assist.json'" in chat. So the
// rename is retried with a short growing pause (like graceful-fs: up to 10 tries over about a second); if it still
// fails, the content is written straight into the target (in place) and the temp file is removed. The temp file is
// never left behind, whatever happens. This file lives in aux-sdk because every aux package already depends on it,
// so no package needs a relative import into another package (see the learning on node_modules bundles).
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/** The file calls used here, so a test can make rename fail the way Windows does. Anything left out is the real fs. */
export interface AtomicIo {
  mkdir: (p: string, o: { recursive: true }) => Promise<unknown>;
  stat: (p: string) => Promise<{ mode: number }>;
  open: (p: string, flags: string, mode: number) => Promise<{
    writeFile: (data: string | Buffer) => Promise<void>;
    chmod: (mode: number) => Promise<void>;
    sync: () => Promise<void>;
    close: () => Promise<void>;
  }>;
  writeFile: (p: string, data: string | Buffer) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  rm: (p: string, o: { force: true }) => Promise<void>;
  mkdirSync: (p: string, o: { recursive: true }) => unknown;
  statSync: (p: string) => { mode: number };
  openSync: (p: string, flags: string, mode: number) => number;
  writeFileSync: (fdOrPath: number | string, data: string | Buffer) => void;
  fchmodSync: (fd: number, mode: number) => void;
  fsyncSync: (fd: number) => void;
  closeSync: (fd: number) => void;
  renameSync: (from: string, to: string) => void;
  rmSync: (p: string, o: { force: true }) => void;
}

export interface AtomicRetry {
  /** Rename tries in all, first one included. Default 10. */
  tries?: number;
  /** Pause before try number `attempt + 1` (attempt starts at 1), in ms. Default 25 ms steps up to 150 ms (~1 s in all). */
  delayMs?: (attempt: number) => number;
}

export interface AtomicWriteOptions {
  /** File mode for the new file. Left out: keep the mode the target file has now (new files get the default). */
  mode?: number;
  /** Retry pauses for a rename that fails with EPERM / EACCES / EBUSY. */
  retry?: AtomicRetry;
  /** After the retries fail, write the content straight into the target and drop the temp file. Default true. */
  inPlaceFallback?: boolean;
  /** Test hook: replace some of the file calls. */
  io?: Partial<AtomicIo>;
}

export interface AtomicJsonOptions extends AtomicWriteOptions {
  /** JSON.stringify indent (the file stays plain JSON). */
  space?: number;
  /** Add one newline at the end. */
  newline?: boolean;
}

/** Error codes a Windows rename returns while another handle holds the target for a moment. */
export const TRANSIENT_RENAME_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);

export function isTransientRenameError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && TRANSIENT_RENAME_CODES.has(code);
}

const DEFAULT_TRIES = 10;
const defaultDelayMs = (attempt: number): number => Math.min(25 * attempt, 150);

function realIo(over?: Partial<AtomicIo>): AtomicIo {
  const base: AtomicIo = {
    mkdir: (p, o) => fsp.mkdir(p, o),
    stat: (p) => fsp.stat(p),
    open: (p, flags, mode) => fsp.open(p, flags, mode),
    writeFile: (p, data) => fsp.writeFile(p, data),
    rename: (a, b) => fsp.rename(a, b),
    rm: (p, o) => fsp.rm(p, o),
    mkdirSync: (p, o) => fs.mkdirSync(p, o),
    statSync: (p) => fs.statSync(p),
    openSync: (p, flags, mode) => fs.openSync(p, flags, mode),
    writeFileSync: (f, data) => fs.writeFileSync(f, data),
    fchmodSync: (fd, mode) => fs.fchmodSync(fd, mode),
    fsyncSync: (fd) => fs.fsyncSync(fd),
    closeSync: (fd) => fs.closeSync(fd),
    renameSync: (a, b) => fs.renameSync(a, b),
    rmSync: (p, o) => fs.rmSync(p, o),
  };
  return over ? { ...base, ...over } : base;
}

function tempName(abs: string): string {
  return path.join(path.dirname(abs), `.${path.basename(abs)}.trellis-tmp-${randomBytes(6).toString("hex")}`);
}

function jsonText(value: unknown, opts?: AtomicJsonOptions): string {
  const text = JSON.stringify(value, null, opts?.space);
  if (text === undefined) throw new TypeError("atomicWriteJson: value cannot be saved as JSON");
  return opts?.newline ? `${text}\n` : text;
}

const sleepAsync = (ms: number): Promise<void> => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function sleepSync(ms: number): void {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Rename, trying again for a moment when Windows says EPERM / EACCES / EBUSY. Throws the last error. */
export async function renameWithRetry(from: string, to: string, opts?: Pick<AtomicWriteOptions, "retry" | "io">): Promise<void> {
  const io = realIo(opts?.io);
  const tries = Math.max(1, opts?.retry?.tries ?? DEFAULT_TRIES);
  const delay = opts?.retry?.delayMs ?? defaultDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      await io.rename(from, to);
      return;
    } catch (err) {
      if (!isTransientRenameError(err) || attempt >= tries) throw err;
      await sleepAsync(delay(attempt));
    }
  }
}

/** Same as renameWithRetry, for code that cannot be async. */
export function renameWithRetrySync(from: string, to: string, opts?: Pick<AtomicWriteOptions, "retry" | "io">): void {
  const io = realIo(opts?.io);
  const tries = Math.max(1, opts?.retry?.tries ?? DEFAULT_TRIES);
  const delay = opts?.retry?.delayMs ?? defaultDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      io.renameSync(from, to);
      return;
    } catch (err) {
      if (!isTransientRenameError(err) || attempt >= tries) throw err;
      sleepSync(delay(attempt));
    }
  }
}

/** Atomic write: temp file in the same folder, fsync, rename over the target (retried). Creates parent folders. */
export async function atomicWriteFile(abs: string, data: string | Buffer, opts?: AtomicWriteOptions): Promise<void> {
  const io = realIo(opts?.io);
  await io.mkdir(path.dirname(abs), { recursive: true });
  const tmp = tempName(abs);
  let mode = opts?.mode;
  if (mode === undefined) {
    try {
      mode = (await io.stat(abs)).mode & 0o7777;
    } catch {
      mode = undefined;
    }
  }
  try {
    const fh = await io.open(tmp, "w", mode ?? 0o666);
    try {
      await fh.writeFile(data);
      if (mode !== undefined) await fh.chmod(mode); // the process umask must not narrow an asked-for mode
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await renameWithRetry(tmp, abs, opts);
    } catch (err) {
      if (!isTransientRenameError(err) || opts?.inPlaceFallback === false) throw err;
      // Still locked after ~1 s: write into the target itself. Not atomic, but it saves the data; if even this fails
      // the owner gets the rename error, not the fallback's.
      try {
        await io.writeFile(abs, data);
      } catch {
        throw err;
      }
    }
  } finally {
    await io.rm(tmp, { force: true }).catch(() => {}); // nothing left behind: after a good rename the temp is gone already
  }
}

/** Same as atomicWriteFile, for code that cannot be async. */
export function atomicWriteFileSync(abs: string, data: string | Buffer, opts?: AtomicWriteOptions): void {
  const io = realIo(opts?.io);
  io.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = tempName(abs);
  let mode = opts?.mode;
  if (mode === undefined) {
    try {
      mode = io.statSync(abs).mode & 0o7777;
    } catch {
      mode = undefined;
    }
  }
  try {
    const fd = io.openSync(tmp, "w", mode ?? 0o666);
    try {
      io.writeFileSync(fd, data);
      if (mode !== undefined) io.fchmodSync(fd, mode);
      io.fsyncSync(fd);
    } finally {
      io.closeSync(fd);
    }
    try {
      renameWithRetrySync(tmp, abs, opts);
    } catch (err) {
      if (!isTransientRenameError(err) || opts?.inPlaceFallback === false) throw err;
      try {
        io.writeFileSync(abs, data);
      } catch {
        throw err;
      }
    }
  } finally {
    try {
      io.rmSync(tmp, { force: true });
    } catch {
      /* nothing more to do */
    }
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
