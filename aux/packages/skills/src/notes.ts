// Curated prompt memory (card T032 item 3; story E02-S01, docs/spec/01-prd.md): $HOME/notes/MEMORY.md (agent
// notes) and $HOME/notes/USER.md (owner profile), schema/v1/aux-api.json `transport.agent_files` and profile
// `notes {memory_chars (default 6600), user_chars (default 4125)}`.
//
// Entries are separated by a line holding only `§` (Hermes format). The `notes` tool enforces the per-file
// character budget, scans new text for injection (E10-S06, scan.ts; refusal E_POLICY_FORBID), and appends
// `memory_write` {item_id "notes:<file>", op update, scope node, sensitivity internal, text = the new file} to the
// ledger before the file changes (docs/spec/05-design.md `memory_write`). `snapshot(sessionId)` is frozen per
// session so the prompt prefix stays cache-stable; writes show up in the next session's snapshot.
// v1.1.0 C8 (docs/78-v110-design.md 1 M4 "Profile hooks"): `userWrite` sends `file: "user"` ops to the machine's one owner
// profile (aux-node bus owner.profile runs this same apply() on <state>/owner/USER.md); `dir` lets aux-node point Notes at that
// folder; `entryKey` is the exact-duplicate key of the merge (Hermes agent/learning_graph.py memory_fingerprint, MIT: sha256 of
// the stripped text, 12 hex; plus the BOM and CRLF folding of tools/memory_tool_store.py _read_raw_checked / utf-8-sig).

import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { obj, str, opt, oneOf } from "@earendil-works/pi-schema";
import { ToolError, type RunContext, type ToolSpec } from "@trellis/tools";
import { scanText, type ScanResult } from "./scan.ts";
import { atomicWrite, charCount, type AppendFn } from "./common.ts";

export type NotesFile = "memory" | "user";
export const NOTES_FILES: Record<NotesFile, string> = { memory: "MEMORY.md", user: "USER.md" };
// R182: x3 (was 2200 / 1375).
export const DEFAULT_BUDGETS = { memory_chars: 6600, user_chars: 4125 } as const;
/** R182: a stored budget of exactly the old default is raised to the new default; any other value is the owner's. */
const OLD_BUDGETS = { memory_chars: 2200, user_chars: 1375 } as const;
export const ENTRY_SEP = "\n§\n";

export interface NotesOptions {
  /** Agent home; notes live in `<home>/notes`. Default os.homedir(). */
  home?: string;
  append: AppendFn;
  /** Profile `notes`; missing keys use the defaults (6600, 4125). */
  budgets?: { memory_chars?: number; user_chars?: number };
  now?(): Date;
  scan?(text: string): ScanResult;
  /** Ledger event ids the write derives from (for example the turn's user message); default none. */
  sourceEventIds?(ctx: RunContext | undefined): string[];
  /** C8: the notes folder; default `<home>/notes` (aux-node passes `<state>/owner` for the machine's owner profile). */
  dir?: string;
  /**
   * C8: where `file: "user"` ops go (the machine's one owner profile, bus owner.profile). The answer is the op's result;
   * null = the machine profile is not merged yet, so the op runs on this agent's own USER.md as before. Errors are the op's errors.
   */
  userWrite?: UserWriteFn;
}

/** C8: the op sent to the owner profile (the file is always "user"). */
export interface UserWriteArgs {
  action: "add" | "replace" | "remove";
  text?: string;
  old_text?: string;
}

export interface NotesApplyResult {
  text: string;
  changed: boolean;
  chars: number;
  limit: number;
}

export type UserWriteFn = (args: UserWriteArgs, ctx?: RunContext) => Promise<NotesApplyResult | null>;

export interface NotesArgs {
  action: "add" | "replace" | "remove";
  file: NotesFile;
  text?: string;
  old_text?: string;
}

export interface NotesSnapshot {
  readonly memory: string;
  readonly user: string;
  /** The prompt block; empty string when both files are empty. */
  readonly block: string;
}

export function parseEntries(text: string): string[] {
  return text
    .split(/\r?\n§[ \t]*(?:\r?\n|$)/)
    .map((e) => e.trim())
    .filter((e) => e !== "");
}

export function joinEntries(entries: readonly string[]): string {
  return entries.join(ENTRY_SEP);
}

/** C8: one entry's text for comparing: no BOM, LF line ends, no trailing blanks on a line, no outer blanks. */
export function normEntry(entry: string): string {
  return entry.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
}

/** C8: the exact-duplicate key of an entry (Hermes memory_fingerprint: sha256 of the normalised text, 12 hex). */
export function entryKey(entry: string): string {
  return createHash("sha256").update(normEntry(entry), "utf8").digest("hex").slice(0, 12);
}

export class Notes {
  readonly dir: string;
  private readonly opts: NotesOptions;
  private readonly frozen = new Map<string, NotesSnapshot>();

  constructor(opts: NotesOptions) {
    this.opts = opts;
    this.dir = opts.dir ?? path.join(opts.home ?? os.homedir(), "notes");
  }

  limit(file: NotesFile): number {
    const b = this.opts.budgets ?? {};
    const v = file === "memory" ? b.memory_chars : b.user_chars;
    const key = file === "memory" ? "memory_chars" : "user_chars";
    if (typeof v === "number" && v > 0) return v === OLD_BUDGETS[key] ? DEFAULT_BUDGETS[key] : v;
    return DEFAULT_BUDGETS[key];
  }

  pathOf(file: NotesFile): string {
    return path.join(this.dir, NOTES_FILES[file]);
  }

  async read(file: NotesFile): Promise<string> {
    try {
      return await fsp.readFile(this.pathOf(file), "utf8");
    } catch (err: any) {
      if (err?.code === "ENOENT") return "";
      throw err;
    }
  }

  /**
   * Both files for the prompt. With a session id the first snapshot of that session is returned on every later
   * call (frozen: writes during the session do not change it). Without one, a fresh read.
   */
  async snapshot(sessionId?: string): Promise<NotesSnapshot> {
    if (sessionId !== undefined) {
      const f = this.frozen.get(sessionId);
      if (f) return f;
    }
    const memory = joinEntries(parseEntries(await this.read("memory")));
    const user = joinEntries(parseEntries(await this.read("user")));
    const parts: string[] = [];
    if (memory) parts.push(`## Your notes (MEMORY.md, ${charCount(memory)}/${this.limit("memory")} chars)\n${memory}`);
    if (user) parts.push(`## About your user (USER.md, ${charCount(user)}/${this.limit("user")} chars)\n${user}`);
    const snap: NotesSnapshot = Object.freeze({ memory, user, block: parts.join("\n\n") });
    if (sessionId !== undefined) this.frozen.set(sessionId, snap);
    return snap;
  }

  /** Forgets a session's frozen snapshot (call at session end). */
  endSession(sessionId: string): void {
    this.frozen.delete(sessionId);
  }

  private scan(text: string): void {
    const r = (this.opts.scan ?? scanText)(text);
    if (!r.ok) throw new ToolError("E_POLICY_FORBID", `refused by the injection scan (${r.rule}): ${r.reason}`);
  }

  /** One `notes` action. Ledger first, then the atomic file write. */
  async apply(a: NotesArgs, ctx?: RunContext): Promise<NotesApplyResult> {
    if (a.file !== "memory" && a.file !== "user") throw new ToolError("E_BAD_REQUEST", "file must be memory or user");
    if (a.file === "user" && this.opts.userWrite) {
      // C8: the owner profile is one file per machine; aux-node runs this same op there (scan, budget, ledger)
      const args: UserWriteArgs = { action: a.action };
      if (a.text !== undefined) args.text = a.text;
      if (a.old_text !== undefined) args.old_text = a.old_text;
      const r = await this.opts.userWrite(args, ctx);
      if (r !== null) return r;
    }
    const name = NOTES_FILES[a.file];
    const limit = this.limit(a.file);
    const entries = parseEntries(await this.read(a.file));
    const current = charCount(joinEntries(entries));
    const newText = a.text?.trim();
    const checkText = (t: string | undefined): string => {
      if (!t) throw new ToolError("E_BAD_REQUEST", `${a.action} needs text`);
      if (/(^|\n)§[ \t]*(\n|$)/.test(t)) throw new ToolError("E_BAD_REQUEST", "text may not contain a line with only §; that line separates entries");
      this.scan(t);
      return t;
    };
    const findOne = (needle: string | undefined, what: string): number => {
      const n = needle?.trim();
      if (!n) throw new ToolError("E_BAD_REQUEST", `${a.action} needs old_text: a unique part of the entry to ${what}`);
      const hits = entries.map((e, i) => (e.includes(n) ? i : -1)).filter((i) => i >= 0);
      if (hits.length === 0) throw new ToolError("E_NOT_FOUND", `no entry in ${name} contains ${JSON.stringify(n)}`);
      if (hits.length > 1) throw new ToolError("E_CONFLICT", `${hits.length} entries in ${name} contain ${JSON.stringify(n)}; use a longer unique part`);
      return hits[0]!;
    };

    let next: string[];
    let verb: string;
    switch (a.action) {
      case "add": {
        const t = checkText(newText);
        if (entries.includes(t)) return { text: `${name} already has this entry; nothing changed (${current}/${limit} chars)`, changed: false, chars: current, limit };
        next = [...entries, t];
        verb = "added an entry to";
        break;
      }
      case "replace": {
        const i = findOne(a.old_text, "replace");
        const t = checkText(newText);
        next = entries.slice();
        next[i] = t;
        verb = "replaced an entry in";
        break;
      }
      case "remove": {
        const i = findOne(a.old_text ?? a.text, "remove");
        next = entries.filter((_, k) => k !== i);
        verb = "removed an entry from";
        break;
      }
      default:
        throw new ToolError("E_BAD_REQUEST", `unknown action ${JSON.stringify((a as any).action)}; use add, replace or remove`);
    }
    const out = joinEntries(next);
    const chars = charCount(out);
    if (chars > limit && chars > current)
      throw new ToolError(
        "E_CAP_REACHED",
        `${name} would be ${chars} chars, over its limit of ${limit} (now ${current}/${limit}). Remove or shorten entries first, then retry.`,
      );
    const now = this.opts.now?.() ?? new Date();
    await this.opts.append([
      {
        kind: "memory_write",
        payload: {
          item_id: `notes:${a.file}`,
          op: "update",
          scope: "node",
          sensitivity: "internal",
          text: out,
          valid_from: now.toISOString(),
          source_event_ids: this.opts.sourceEventIds?.(ctx) ?? [],
        },
        sensitivity: "internal",
      },
    ]);
    await atomicWrite(this.pathOf(a.file), out === "" ? "" : out + "\n");
    return { text: `${verb} ${name} (${chars}/${limit} chars). The change shows in your prompt from the next session.`, changed: true, chars, limit };
  }

  /** The `notes` tool (toolset "notes"). */
  tool(): ToolSpec<NotesArgs> {
    return {
      name: "notes",
      description:
        "Your curated notes, always in your prompt: file memory = MEMORY.md (facts and lessons for yourself), user = USER.md (the owner's profile and preferences). add a short entry, replace the entry containing old_text with text, or remove the entry containing old_text. Each file has a character budget; keep entries short and remove stale ones. Changes appear in your prompt from the next session.",
      schema: obj({
        action: oneOf(["add", "replace", "remove"]),
        file: oneOf(["memory", "user"]),
        text: opt(str({ description: "add / replace: the entry text" })),
        old_text: opt(str({ description: "replace / remove: a unique part of the existing entry" })),
      }),
      toolset: "notes",
      available: () => true,
      timeoutMs: 30_000,
      maxResultBytes: 4_000,
      parallelSafe: false,
      replay: "unsafe",
      run: async (args, ctx) => {
        const r = await this.apply(args, ctx);
        return { text: r.text, details: { changed: r.changed, chars: r.chars, limit: r.limit } };
      },
    };
  }
}
