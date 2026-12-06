// R134 SRC-1: Safe read-only repo folder intake (no git, no spawn, no symlinks out, deny list, caps).
// Design: docs/design/2026-12-06-r134-use-source-code.md (section 3.2, card 5 of section 7).
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, extname, join, posix, relative, sep } from "node:path";
import {
  redactSourceText,
  type IntakeCapReason,
  type IntakeFile,
  type IntakeFileKind,
  type IntakeResult,
  type IntakeStats,
} from "./facts.ts";

export interface IntakeOptions {
  maxFiles?: number;
  maxBytes?: number;
  maxMs?: number;
  maxFileBytes?: number;
}

const DEFAULT_MAX_FILES = 20_000;
const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const DEFAULT_MAX_MS = 10 * 60 * 1000;
const DEFAULT_MAX_FILE_BYTES = 256 * 1024;
const BINARY_CHECK_BYTES = 8192;

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "build",
  "dist",
  "out",
  "coverage",
  "vendor",
  "graft",
]);

const SKIP_PUBLIC_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".svg",
  ".glb",
  ".gltf",
  ".tif",
  ".tiff",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".mp3",
  ".mp4",
  ".wav",
  ".bin",
  ".wasm",
  ".zip",
  ".tar",
  ".gz",
]);

// Adapted from Hermes Agent tools/skills_guard.py SUSPICIOUS_BINARY_EXTENSIONS (lines 621-622)
const SUSPICIOUS_BINARY_EXTS = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".dat",
  ".com",
  ".msi",
  ".dmg",
  ".app",
  ".deb",
  ".rpm",
]);

const DOC_EXTS = new Set([".md", ".mdx", ".txt", ".rst"]);

/**
 * Returns true for files that must never be opened (secrets, keys, credentials, .env*).
 * Incorporates Hermes Agent tools/skills_guard.py _CRED_FILE (line 153).
 */
export function isDeniedFileName(name: string): boolean {
  const base = basename(name);
  const lower = base.toLowerCase();
  if (lower === ".env.example" || lower === ".env.sample") return false;
  if (lower === ".env" || lower.startsWith(".env.")) return true;
  if (
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower.endsWith(".p12") ||
    lower.endsWith(".pfx") ||
    lower.endsWith(".keystore")
  ) {
    return true;
  }
  if (lower.startsWith("id_") && !lower.endsWith(".pub")) return true;
  if (lower.includes("credentials") || lower.includes("secret")) return true;
  if (
    lower === ".npmrc" ||
    lower === ".netrc" ||
    lower === ".git-credentials" ||
    lower === ".pgpass" ||
    lower === ".pypirc"
  ) {
    return true;
  }
  return false;
}

function isEnvExampleName(name: string): boolean {
  const lower = basename(name).toLowerCase();
  return lower === ".env.example" || lower === ".env.sample";
}

function toPosixRel(root: string, fullPath: string): string {
  const rel = relative(root, fullPath);
  return sep === "/" ? rel : rel.split(sep).join(posix.sep);
}

function extractEnvKeyNames(raw: string): string[] {
  const keys: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed);
    if (m && m[1]) keys.push(m[1]);
  }
  return keys;
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + sep);
}

function stopWithCap(
  root: string,
  cap: IntakeCapReason,
  message: string,
  stats: IntakeStats,
): IntakeResult {
  return {
    ok: false,
    root,
    files: [],
    envKeys: [],
    stats,
    stoppedReason: { cap, message },
  };
}

/**
 * Walks a local app folder read-only, enforcing skip/deny lists, symlink bounds,
 * binary/size checks, caps (20,000 files, 200 MB, 10 min), and secret redaction.
 */
export async function intakeRepo(rootDir: string, opts: IntakeOptions = {}): Promise<IntakeResult> {
  const startMs = Date.now();
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxMs = opts.maxMs ?? DEFAULT_MAX_MS;
  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

  const stats: IntakeStats = {
    totalFiles: 0,
    totalBytes: 0,
    skippedDeny: 0,
    skippedOther: 0,
    ms: 0,
  };

  let rootReal: string;
  try {
    const st = await lstat(rootDir);
    if (!st.isDirectory()) {
      stats.ms = Date.now() - startMs;
      return {
        ok: false,
        root: rootDir,
        files: [],
        envKeys: [],
        stats,
        error: "Path is not a folder",
      };
    }
    rootReal = await realpath(rootDir);
  } catch (err) {
    stats.ms = Date.now() - startMs;
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      root: rootDir,
      files: [],
      envKeys: [],
      stats,
      error: `Cannot read folder: ${msg}`,
    };
  }

  const files: IntakeFile[] = [];
  const envKeySet = new Set<string>();
  const visitedDirs = new Set<string>([rootReal]);

  const checkTimeCap = (): IntakeResult | null => {
    const elapsed = Date.now() - startMs;
    if (maxMs <= 0 || elapsed > maxMs) {
      stats.ms = elapsed;
      return stopWithCap(rootDir, "max_time", "Too slow: took longer than 10 minutes", stats);
    }
    return null;
  };

  const queue: string[] = [rootDir];

  while (queue.length > 0) {
    const timeStop = checkTimeCap();
    if (timeStop) return timeStop;

    const dir = queue.shift()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      stats.skippedOther++;
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const timeStopInner = checkTimeCap();
      if (timeStopInner) return timeStopInner;

      const fullPath = join(dir, entry.name);
      const relPath = toPosixRel(rootDir, fullPath);

      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          stats.skippedOther++;
          continue;
        }
        queue.push(fullPath);
        continue;
      }

      let isDir = false;
      let fileSize = 0;

      if (entry.isSymbolicLink()) {
        try {
          const targetReal = await realpath(fullPath);
          if (!isInsideRoot(rootReal, targetReal)) {
            stats.skippedOther++;
            continue;
          }
          const targetStat = await lstat(targetReal);
          if (targetStat.isDirectory()) {
            if (SKIP_DIRS.has(entry.name) || visitedDirs.has(targetReal)) {
              stats.skippedOther++;
              continue;
            }
            visitedDirs.add(targetReal);
            queue.push(fullPath);
            continue;
          }
          isDir = false;
          fileSize = targetStat.size;
        } catch {
          stats.skippedOther++;
          continue;
        }
      } else if (!entry.isFile()) {
        stats.skippedOther++;
        continue;
      }

      if (isDir) continue;

      if (isDeniedFileName(entry.name)) {
        stats.skippedDeny++;
        continue;
      }

      const ext = extname(entry.name).toLowerCase();
      if (
        SUSPICIOUS_BINARY_EXTS.has(ext) ||
        ((relPath === "public" || relPath.startsWith("public/")) && SKIP_PUBLIC_EXTS.has(ext))
      ) {
        stats.skippedOther++;
        continue;
      }

      if (!entry.isSymbolicLink()) {
        try {
          const st = await lstat(fullPath);
          fileSize = st.size;
        } catch {
          stats.skippedOther++;
          continue;
        }
      }

      if (fileSize > maxFileBytes) {
        stats.skippedOther++;
        continue;
      }

      if (stats.totalFiles + 1 > maxFiles) {
        stats.ms = Date.now() - startMs;
        return stopWithCap(
          rootDir,
          "max_files",
          `Too big: more than ${maxFiles.toLocaleString()} files`,
          stats,
        );
      }

      if (stats.totalBytes + fileSize > maxBytes) {
        stats.ms = Date.now() - startMs;
        return stopWithCap(
          rootDir,
          "max_bytes",
          `Too big: more than ${Math.round(maxBytes / (1024 * 1024))} MB read`,
          stats,
        );
      }

      let buf: Buffer;
      try {
        const fh = await open(fullPath, "r");
        try {
          buf = await fh.readFile();
        } finally {
          await fh.close();
        }
      } catch {
        stats.skippedOther++;
        continue;
      }

      const checkLen = Math.min(buf.length, BINARY_CHECK_BYTES);
      let hasNul = false;
      for (let i = 0; i < checkLen; i++) {
        if (buf[i] === 0) {
          hasNul = true;
          break;
        }
      }
      if (hasNul) {
        stats.skippedOther++;
        continue;
      }

      const rawText = buf.toString("utf8");
      stats.totalFiles++;
      stats.totalBytes += buf.length;

      if (isEnvExampleName(entry.name)) {
        const keys = extractEnvKeyNames(rawText);
        for (const k of keys) envKeySet.add(k);
        files.push({
          relPath,
          bytes: buf.length,
          kind: "env_example",
          content: keys.join("\n"),
        });
        continue;
      }

      const kind: IntakeFileKind = DOC_EXTS.has(ext) ? "doc" : "code";
      files.push({
        relPath,
        bytes: buf.length,
        kind,
        content: redactSourceText(rawText),
      });
    }
  }

  stats.ms = Date.now() - startMs;
  return {
    ok: true,
    root: rootDir,
    files,
    envKeys: [...envKeySet],
    stats,
  };
}
