// Path containment for checkpoints using node:fs and node:path only.
// Symlinks are resolved along the longest existing prefix (including dangling symlinks)
// so targets outside allowedRoots are rejected with E_FORBIDDEN.

import fs from "node:fs";
import path from "node:path";
import { CheckpointError } from "./errors.ts";

export type Platform = "posix" | "win32";

export interface ResolveAllowedOptions {
  platform?: Platform;
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

export function nativePlatform(): Platform {
  return process.platform === "win32" ? "win32" : "posix";
}

function pathImpl(platform: Platform): typeof path.posix {
  return platform === "win32" ? (path.win32 as unknown as typeof path.posix) : path.posix;
}

export function isInsideRoot(root: string, candidate: string, platform: Platform): boolean {
  const P = pathImpl(platform);
  let a = P.resolve(root);
  let b = P.resolve(candidate);
  if (platform === "win32") {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  if (a === b) return true;
  const rel = P.relative(a, b);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${P.sep}`) && !P.isAbsolute(rel);
}

/**
 * Resolves the longest existing prefix of `p` using realpathSync.native,
 * following dangling symlinks via readlinkSync, and appends missing trailing segments.
 */
export function realpathLongestPrefix(p: string, platform: Platform, depth = 0): string {
  if (depth > 40) {
    throw new CheckpointError("E_FORBIDDEN", `too many symlink levels: ${p}`, { path: p });
  }
  const P = pathImpl(platform);
  const missing: string[] = [];
  let cur = p;
  for (;;) {
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(cur);
    } catch (err: any) {
      if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR") {
        throw err;
      }
    }
    if (st) {
      let base: string;
      try {
        base = fs.realpathSync.native(cur);
      } catch (err: any) {
        if (!st.isSymbolicLink()) throw err;
        const target = fs.readlinkSync(cur);
        base = realpathLongestPrefix(P.resolve(P.dirname(cur), target), platform, depth + 1);
      }
      return missing.length > 0 ? P.join(base, ...missing.reverse()) : base;
    }
    const parent = P.dirname(cur);
    if (parent === cur) return p;
    missing.push(P.basename(cur));
    cur = parent;
  }
}

function validateWindowsLexical(input: string): void {
  const slashed = input.replace(/\//g, "\\");
  if (slashed.startsWith("\\\\")) {
    throw new CheckpointError("E_FORBIDDEN", `UNC/device path not allowed: ${input}`, { path: input });
  }
  if (/^[a-zA-Z]:(?![\\])/.test(slashed)) {
    throw new CheckpointError("E_FORBIDDEN", `drive-relative path not allowed: ${input}`, { path: input });
  }
  if (slashed.slice(2).includes(":") || (!/^[a-zA-Z]:/.test(slashed) && slashed.includes(":"))) {
    throw new CheckpointError("E_FORBIDDEN", `alternate data stream path not allowed: ${input}`, { path: input });
  }
  for (const seg of slashed.split("\\")) {
    if (WIN_RESERVED.test(seg.replace(/[ .]+$/, ""))) {
      throw new CheckpointError("E_FORBIDDEN", `reserved device name not allowed: ${input}`, { path: input });
    }
  }
}

export function normalizeAllowedRoots(
  allowedRoots: readonly string[],
  opts: ResolveAllowedOptions = {},
): string[] {
  const platform = opts.platform ?? nativePlatform();
  const native = platform === nativePlatform();
  const P = pathImpl(platform);
  const out: string[] = [];
  for (const r of allowedRoots) {
    if (typeof r !== "string" || r.length === 0) {
      throw new CheckpointError("E_BAD_REQUEST", "allowed root must be a non-empty path");
    }
    if (!P.isAbsolute(r)) {
      throw new CheckpointError("E_BAD_REQUEST", `allowed root must be absolute: ${r}`, { path: r });
    }
    const resolved = P.resolve(r);
    if (native) {
      out.push(realpathLongestPrefix(resolved, platform));
    } else {
      out.push(resolved);
    }
  }
  return out;
}

/**
 * Resolves `targetPath` and verifies it resides inside at least one of `allowedRoots`.
 * Symlinks (including dangling ones) are resolved so escapes outside `allowedRoots` fail with E_FORBIDDEN.
 */
export function resolveInAllowedRoots(
  targetPath: string,
  allowedRoots: readonly string[],
  opts: ResolveAllowedOptions = {},
): string {
  const platform = opts.platform ?? nativePlatform();
  const native = platform === nativePlatform();
  const P = pathImpl(platform);

  if (typeof targetPath !== "string" || targetPath.length === 0) {
    throw new CheckpointError("E_BAD_REQUEST", "file path must be a non-empty string");
  }
  if (targetPath.includes("\u0000")) {
    throw new CheckpointError("E_FORBIDDEN", "null byte in path", { path: targetPath });
  }
  if (allowedRoots.length === 0) {
    throw new CheckpointError("E_FORBIDDEN", `path outside allowed roots: ${targetPath}`, { path: targetPath });
  }
  if (platform === "win32") {
    validateWindowsLexical(targetPath);
  }
  if (/^~($|[/\\]|[^/\\])/.test(targetPath) && !P.isAbsolute(targetPath)) {
    if (/^~[^/\\]/.test(targetPath) || targetPath === "~" || targetPath.startsWith("~/") || targetPath.startsWith("~\\")) {
      throw new CheckpointError("E_FORBIDDEN", `unexpanded tilde path not allowed: ${targetPath}`, { path: targetPath });
    }
  }

  const normalizedRoots = normalizeAllowedRoots(allowedRoots, { platform });
  const baseRoot = normalizedRoots[0]!;
  const lexical = P.isAbsolute(targetPath) ? P.resolve(targetPath) : P.resolve(baseRoot, targetPath);
  const canonical = native ? realpathLongestPrefix(lexical, platform) : lexical;

  for (const root of normalizedRoots) {
    if (isInsideRoot(root, canonical, platform)) {
      return canonical;
    }
  }

  throw new CheckpointError("E_FORBIDDEN", `path outside allowed roots: ${targetPath}`, {
    path: targetPath,
  });
}

export function pathKey(resolvedPath: string, platform: Platform = nativePlatform()): string {
  return platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}
