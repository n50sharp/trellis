// File tools, toolset "files" (story E04-S02; card T025 item 3): read_file, write_file, edit_file, list_dir,
// search_files. Every path goes through resolveInWorkspace first (workspace.ts); nothing outside is touched.

import { fsPolicy, RISK } from "./policy.ts";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { obj, str, int, bool, opt, oneOf } from "@earendil-works/pi-schema";
import { ToolError, type RunContext, type ToolSpec } from "./registry.ts";
import { displayPath, mustResolve, resolveInWorkspace } from "./workspace.ts";

const always = () => true as const;
const MAX_READ_BYTES = 20 * 1024 * 1024;

function resolve(ctx: RunContext, p: string): string {
  return mustResolve(ctx.workspace, p, { home: ctx.home });
}

export function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

async function statOrThrow(abs: string, p: string): Promise<fs.Stats> {
  try {
    return await fsp.stat(abs);
  } catch (err: any) {
    if (err?.code === "ENOENT") throw new ToolError("E_NOT_FOUND", `no such file: ${p}`);
    throw err;
  }
}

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

export const readFile: ToolSpec<{ path: string; offset?: number; limit?: number }> = {
  name: "read_file",
  policy: fsPolicy("fs.read", RISK.read),
  description:
    "Read a text file in the workspace. Lines are numbered from 1. Use offset (first line) and limit (line count) for large files. Binary files are reported, not shown.",
  schema: obj({
    path: str({ description: "File path, relative to the workspace or absolute inside it" }),
    offset: opt(int({ minimum: 1, description: "First line to return (1-based), default 1" })),
    limit: opt(int({ minimum: 1, maximum: 10000, description: "Number of lines, default 2000" })),
  }),
  toolset: "files",
  available: always,
  timeoutMs: 30_000,
  maxResultBytes: 32_000,
  parallelSafe: true,
  replay: "safe",
  async run(args, ctx) {
    const abs = resolve(ctx, args.path);
    const st = await statOrThrow(abs, args.path);
    if (st.isDirectory()) throw new ToolError("E_BAD_REQUEST", `${args.path} is a directory; list it instead`);
    if (st.size > MAX_READ_BYTES) throw new ToolError("E_BAD_REQUEST", `${args.path} is ${st.size} bytes; too large to read`);
    const buf = await fsp.readFile(abs);
    if (isBinary(buf)) return { text: `binary file ${displayPath(ctx.workspace, abs)}, ${buf.length} bytes; not shown`, details: { binary: true, bytes: buf.length } };
    const lines = splitLines(buf.toString("utf8"));
    const offset = args.offset ?? 1;
    const limit = args.limit ?? 2000;
    if (lines.length === 0 || (lines.length === 1 && lines[0] === "")) return { text: "(empty file)", details: { lines: 0 } };
    if (offset > lines.length) throw new ToolError("E_BAD_REQUEST", `offset ${offset} is past the end (${lines.length} lines)`);
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const last = offset - 1 + slice.length;
    const width = String(last).length;
    let text = slice.map((l, i) => `${String(offset + i).padStart(width, " ")}\t${l}`).join("\n");
    if (offset > 1 || last < lines.length) text += `\n[lines ${offset}-${last} of ${lines.length}${last < lines.length ? `; use offset=${last + 1} for more` : ""}]`;
    return { text, details: { lines: lines.length, from: offset, to: last } };
  },
};

export const writeFile: ToolSpec<{ path: string; content: string }> = {
  name: "write_file",
  policy: fsPolicy("fs.write", RISK.write),
  description: "Create or replace a file in the workspace with the given content. Parent directories are created. The write is atomic.",
  schema: obj({
    path: str({ description: "File path, relative to the workspace or absolute inside it" }),
    content: str({ description: "Full new file content" }),
  }),
  toolset: "files",
  available: always,
  timeoutMs: 30_000,
  maxResultBytes: 4_000,
  parallelSafe: false,
  replay: "safe",
  async run(args, ctx) {
    const abs = resolve(ctx, args.path);
    try {
      if ((await fsp.stat(abs)).isDirectory()) throw new ToolError("E_BAD_REQUEST", `${args.path} is a directory`);
    } catch (err) {
      if (err instanceof ToolError) throw err;
    }
    await atomicWrite(abs, args.content);
    const bytes = Buffer.byteLength(args.content, "utf8");
    return { text: `wrote ${bytes} bytes to ${displayPath(ctx.workspace, abs)}`, details: { bytes } };
  },
};

function countOccurrences(hay: string, needle: string): number {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** A small unified-style diff of the first change: line numbers, removed and added lines, capped. */
export function smallDiff(before: string, after: string, maxLines = 40): string {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const out: string[] = [`@@ line ${start + 1} @@`];
  const ctxFrom = Math.max(0, start - 2);
  for (let i = ctxFrom; i < start; i++) out.push(` ${a[i]}`);
  for (let i = start; i <= endA; i++) out.push(`-${a[i]}`);
  for (let i = start; i <= endB; i++) out.push(`+${b[i]}`);
  for (let i = endA + 1; i < Math.min(a.length, endA + 3); i++) out.push(` ${a[i]}`);
  if (out.length > maxLines) return [...out.slice(0, maxLines), `[diff cut: ${out.length - maxLines} more lines]`].join("\n");
  return out.join("\n");
}

export const editFile: ToolSpec<{ path: string; old_string: string; new_string: string; replace_all?: boolean }> = {
  name: "edit_file",
  policy: fsPolicy("fs.write", RISK.write),
  description:
    "Replace exact text in a workspace file. old_string must match exactly once unless replace_all is true. Returns a small diff.",
  schema: obj({
    path: str({ description: "File path, relative to the workspace or absolute inside it" }),
    old_string: str({ minLength: 1, description: "Exact text to replace, including whitespace" }),
    new_string: str({ description: "Replacement text" }),
    replace_all: opt(bool({ description: "Replace every occurrence, default false" })),
  }),
  toolset: "files",
  available: always,
  timeoutMs: 30_000,
  maxResultBytes: 8_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(args, ctx) {
    const abs = resolve(ctx, args.path);
    const st = await statOrThrow(abs, args.path);
    if (!st.isFile()) throw new ToolError("E_BAD_REQUEST", `${args.path} is not a file`);
    const buf = await fsp.readFile(abs);
    if (isBinary(buf)) throw new ToolError("E_BAD_REQUEST", `${args.path} is binary; it cannot be edited as text`);
    const before = buf.toString("utf8");
    if (args.old_string === args.new_string) throw new ToolError("E_BAD_REQUEST", "old_string and new_string are identical");
    const n = countOccurrences(before, args.old_string);
    if (n === 0) throw new ToolError("E_NOT_FOUND", `old_string not found in ${args.path}; read the file and copy the text exactly`);
    if (n > 1 && !args.replace_all)
      throw new ToolError("E_CONFLICT", `old_string occurs ${n} times in ${args.path}; add surrounding context to make it unique or set replace_all`);
    const after = args.replace_all ? before.split(args.old_string).join(args.new_string) : before.replace(args.old_string, () => args.new_string);
    await atomicWrite(abs, after);
    const diff = smallDiff(before, after);
    return { text: `edited ${displayPath(ctx.workspace, abs)} (${n} replacement${n === 1 ? "" : "s"})\n${diff}`, details: { replacements: n } };
  },
};

export const listDir: ToolSpec<{ path?: string; max_entries?: number }> = {
  name: "list_dir",
  policy: fsPolicy("fs.read", RISK.read),
  description: "List a workspace directory. Directories end with /, symlinks with @; files show their size in bytes.",
  schema: obj({
    path: opt(str({ description: "Directory, default the workspace root" })),
    max_entries: opt(int({ minimum: 1, maximum: 5000, description: "Default 500" })),
  }),
  toolset: "files",
  available: always,
  timeoutMs: 30_000,
  maxResultBytes: 32_000,
  parallelSafe: true,
  replay: "safe",
  async run(args, ctx) {
    const p = args.path ?? ".";
    const abs = resolve(ctx, p);
    const st = await statOrThrow(abs, p);
    if (!st.isDirectory()) throw new ToolError("E_BAD_REQUEST", `${p} is not a directory`);
    const entries = (await fsp.readdir(abs, { withFileTypes: true })).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
    const max = args.max_entries ?? 500;
    const lines: string[] = [];
    for (const e of entries.slice(0, max)) {
      if (e.isDirectory()) lines.push(`${e.name}/`);
      else if (e.isSymbolicLink()) lines.push(`${e.name}@`);
      else {
        let size = "";
        try {
          size = `\t${(await fsp.stat(path.join(abs, e.name))).size}`;
        } catch {
          size = "";
        }
        lines.push(`${e.name}${size}`);
      }
    }
    if (entries.length > max) lines.push(`[${entries.length - max} more entries not shown]`);
    if (lines.length === 0) lines.push("(empty directory)");
    return { text: `${displayPath(ctx.workspace, abs)}:\n${lines.join("\n")}`, details: { entries: entries.length } };
  },
};

const SKIP_DIRS = new Set([".git", "node_modules"]);

function skipped(rel: string): boolean {
  return rel.split(/[\\/]/).some((s) => SKIP_DIRS.has(s));
}

export const searchFiles: ToolSpec<{
  pattern: string;
  mode?: "content" | "name";
  path?: string;
  glob?: string;
  ignore_case?: boolean;
  max_matches?: number;
}> = {
  name: "search_files",
  policy: fsPolicy("fs.read", RISK.read),
  description:
    "Search the workspace. mode=content (default): regex over file lines, optionally limited by a glob over file names. mode=name: pattern is a glob over paths (for example **/*.ts). Skips .git and node_modules.",
  schema: obj({
    pattern: str({ minLength: 1, description: "Regex (content mode) or glob (name mode)" }),
    mode: opt(oneOf(["content", "name"])),
    path: opt(str({ description: "Directory to search, default the workspace root" })),
    glob: opt(str({ description: "Content mode: only files whose path matches this glob" })),
    ignore_case: opt(bool()),
    max_matches: opt(int({ minimum: 1, maximum: 2000, description: "Default 200" })),
  }),
  toolset: "files",
  available: always,
  timeoutMs: 60_000,
  maxResultBytes: 32_000,
  parallelSafe: true,
  replay: "safe",
  async run(args, ctx, signal) {
    const base = resolve(ctx, args.path ?? ".");
    const st = await statOrThrow(base, args.path ?? ".");
    if (!st.isDirectory()) throw new ToolError("E_BAD_REQUEST", `${args.path} is not a directory`);
    const mode = args.mode ?? "content";
    const max = args.max_matches ?? 200;
    const globPat = mode === "name" ? args.pattern : (args.glob ?? "**/*");
    if (path.isAbsolute(globPat) || globPat.split(/[\\/]/).includes("..")) throw new ToolError("E_BAD_REQUEST", "glob must be relative and may not contain ..");
    let re: RegExp | undefined;
    if (mode === "content") {
      try {
        re = new RegExp(args.pattern, args.ignore_case ? "i" : "");
      } catch (err) {
        throw new ToolError("E_BAD_REQUEST", `invalid regex: ${(err as Error).message}`);
      }
    }
    const matches: { file: string; line: number; text: string }[] = [];
    let truncated = false;
    const it = fsp.glob(globPat, {
      cwd: base,
      exclude: (name: string | fs.Dirent) => SKIP_DIRS.has(typeof name === "string" ? path.basename(name) : name.name),
    });
    for await (const rel of it) {
      if (signal.aborted) break;
      const relStr = String(rel);
      if (skipped(relStr)) continue;
      const abs = path.join(base, relStr);
      // symlinks pointing out of the workspace are skipped
      const inside = resolveInWorkspace(ctx.workspace, abs, { home: ctx.home });
      if (!inside.ok) continue;
      const shown = displayPath(ctx.workspace, abs);
      if (mode === "name") {
        matches.push({ file: shown, line: 0, text: shown });
        if (matches.length >= max) {
          truncated = true;
          break;
        }
        continue;
      }
      let fst: fs.Stats;
      try {
        fst = await fsp.stat(inside.path);
      } catch {
        continue;
      }
      if (!fst.isFile() || fst.size > 2 * 1024 * 1024) continue;
      let buf: Buffer;
      try {
        buf = await fsp.readFile(inside.path);
      } catch {
        continue;
      }
      if (isBinary(buf)) continue;
      const lines = splitLines(buf.toString("utf8"));
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.length > 4000) continue;
        if (re!.test(line)) {
          matches.push({ file: shown, line: i + 1, text: `${shown}:${i + 1}:${line.length > 300 ? `${line.slice(0, 300)}...` : line}` });
          if (matches.length >= max) {
            truncated = true;
            break;
          }
        }
      }
      if (truncated) break;
    }
    matches.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : x.line - y.line));
    if (matches.length === 0) return { text: "no matches", details: { matches: 0 } };
    return {
      text: matches.map((m) => m.text).join("\n") + (truncated ? `\n[stopped at ${max} matches; narrow the search]` : ""),
      details: { matches: matches.length, truncated },
    };
  },
};

export const fileTools: ToolSpec[] = [readFile, writeFile, editFile, listDir, searchFiles];
