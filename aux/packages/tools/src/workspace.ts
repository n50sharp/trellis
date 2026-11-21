// Workspace containment for file tools (story E05 boundary, E04-S02 "inside its workspace"; card T025 item 2).
// The friendly first line: a path outside the workspace is refused before any file is touched. The OS sandbox
// (agent OS user, ACLs) still backs this up.
//
// resolveInWorkspace expands `~`, resolves relative and absolute paths, then takes the real path of the longest
// existing prefix (following symlinks, including dangling ones) and requires the result to be inside the real
// workspace. On Windows: drive letters, UNC `\\server\share`, `\\?\` and `\\.\` device prefixes, drive-relative
// `C:foo`, alternate data streams and reserved device names are refused; comparison is case-insensitive.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolError } from "./registry.ts";

export type Platform = "posix" | "win32";

export interface ResolveOptions {
  home?: string;
  /** Defaults to the running platform. With a foreign platform only the lexical checks run (used by tests). */
  platform?: Platform;
}

export type Resolved = { ok: true; path: string } | { ok: false; error: string };

export function forbiddenMessage(p: string): string {
  return `E_FORBIDDEN outside workspace: ${p} (needs approval, coming in sprint 5)`;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

export function resolveInWorkspace(workspace: string, p: string, opts: ResolveOptions = {}): Resolved {
  const platform: Platform = opts.platform ?? (process.platform === "win32" ? "win32" : "posix");
  const native = platform === (process.platform === "win32" ? "win32" : "posix");
  const P = platform === "win32" ? path.win32 : path.posix;
  const deny: Resolved = { ok: false, error: forbiddenMessage(p) };

  if (typeof p !== "string" || p.length === 0) return { ok: false, error: "E_BAD_REQUEST empty path" };
  if (p.includes("\u0000")) return deny;

  let input = p;
  if (platform === "win32") {
    const slashed = input.replace(/\//g, "\\");
    if (slashed.startsWith("\\\\")) return deny; // UNC, \\?\, \\.\
    if (/^[a-zA-Z]:(?![\\])/.test(slashed)) return deny; // drive-relative C:foo
    if (slashed.slice(2).includes(":") || (!/^[a-zA-Z]:/.test(slashed) && slashed.includes(":"))) return deny; // ADS
    for (const seg of slashed.split("\\")) {
      if (RESERVED.test(seg.replace(/[ .]+$/, ""))) return deny;
    }
  }

  // ~ expansion: ~ and ~/x only; ~user is someone else's home.
  if (input === "~" || input.startsWith("~/") || (platform === "win32" && input.startsWith("~\\"))) {
    const home = opts.home ?? os.homedir();
    input = P.join(home, input.slice(1));
  } else if (/^~[^/\\]/.test(input)) {
    return deny;
  }

  if (!P.isAbsolute(workspace)) return { ok: false, error: `E_INTERNAL workspace is not absolute: ${workspace}` };
  const lexical = P.resolve(workspace, input);

  let realWs = P.resolve(workspace);
  let real = lexical;
  if (native) {
    try {
      realWs = fs.realpathSync.native(workspace);
    } catch {
      return { ok: false, error: `E_NOT_FOUND workspace missing: ${workspace}` };
    }
    try {
      real = realpathLongestPrefix(lexical, P, 0);
    } catch {
      return deny;
    }
  }
  if (!isInside(realWs, real, platform)) return deny;
  return { ok: true, path: real };
}

/** Like resolveInWorkspace but throws ToolError (for tools). */
export function mustResolve(workspace: string, p: string, opts?: ResolveOptions): string {
  const r = resolveInWorkspace(workspace, p, opts);
  if (!r.ok) {
    const sp = r.error.indexOf(" ");
    throw new ToolError(r.error.slice(0, sp), r.error.slice(sp + 1));
  }
  return r.path;
}

export function isInside(root: string, p: string, platform: Platform): boolean {
  const P = platform === "win32" ? path.win32 : path.posix;
  let a = P.resolve(root);
  let b = P.resolve(p);
  if (platform === "win32") {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  if (a === b) return true;
  const rel = P.relative(a, b);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${P.sep}`) && !P.isAbsolute(rel);
}

/**
 * Real path of `p`: the longest existing prefix is resolved through symlinks, the missing rest is appended.
 * A dangling symlink is followed to its target so writing through it cannot escape.
 */
function realpathLongestPrefix(p: string, P: typeof path.posix, depth: number): string {
  if (depth > 40) throw new Error("too many symlinks");
  const missing: string[] = [];
  let cur = p;
  for (;;) {
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(cur);
    } catch (err: any) {
      if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR") throw err;
    }
    if (st) {
      let base: string;
      try {
        base = fs.realpathSync.native(cur);
      } catch (err: any) {
        if (!st.isSymbolicLink()) throw err;
        // dangling symlink (or a link whose target chain is missing): follow the link text
        const target = fs.readlinkSync(cur);
        base = realpathLongestPrefix(P.resolve(P.dirname(cur), target), P, depth + 1);
      }
      return missing.length ? P.join(base, ...missing.reverse()) : base;
    }
    const parent = P.dirname(cur);
    if (parent === cur) return p; // nothing exists, not even the root
    missing.push(P.basename(cur));
    cur = parent;
  }
}

/** Workspace-relative display path with forward slashes. */
export function displayPath(workspace: string, abs: string): string {
  let realWs = workspace;
  try {
    realWs = fs.realpathSync.native(workspace);
  } catch {
    // keep as given
  }
  const rel = path.relative(realWs, abs);
  return rel === "" ? "." : rel.split(path.sep).join("/");
}
