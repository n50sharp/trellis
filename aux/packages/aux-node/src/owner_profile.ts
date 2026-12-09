// v1.1.0 C8 (docs/78-v110-design.md 1 M4 "Profile data / Profile hooks / Profile migration", 2 C8, 6.1 row M4 C8, 6.9 'C8'):
// one owner profile per machine, <state>/owner/USER.md, mirrored read-only into every agent home (<home>/notes/USER.md:
// the agent sandbox cannot read <state>).
//  - OwnerProfile.apply = bus owner.profile {action add|replace|remove, text, old_text}: the existing skills/src/notes.ts
//    Notes.apply on the node file (same injection scan, budget, refusals and memory_write ledger event). Before the merge
//    it answers {local: true} and the agent keeps writing its own copy.
//  - mergeUserCopies = bus owner.migrate (the migrate_profile background job, background agent only): back up every home's
//    USER.md as USER.md.pre-v1.1.bak, union of the entries, exact duplicates (same normalised text) dropped, order overlord,
//    assist, mission, rest; over budget keeps everything and flags "over budget, please trim"; one memory_write event.
//  - mirrorOwnerProfile runs on aux-node's existing startSkillsSync timer (skills_home.ts) and after each write; an entry
//    written into a home copy after the merge (bus notes.write file user, an older agent) is folded into the node file first,
//    so the mirror never loses it.
// Sources (reuse first):
//  - Hermes agent/learning_graph.py memory_fingerprint + agent/learning_mutations.py _resolve_fingerprint (MIT): an entry is
//    named by its text (sha256 of the stripped text) -> skills/src/notes.ts entryKey, used here as the exact-duplicate key and
//    to find entries a home copy gained; tools/memory_tool_store.py add/replace/remove shapes (old_text names the entry,
//    dict.fromkeys dedupe keeps the first spelling) and _read_raw_checked utf-8-sig (a BOM is not part of the text).
//  - Kheira skills_home.ts syncSharedSkills / startSkillsSync / matchOwner (home listing, mirror into homes, owner of the
//    copy) and memory.ts actingFor / BACKGROUND_WRITER (who may act for another agent).
import fs from "node:fs";
import path from "node:path";
import { CoreError, atomicWriteFileSync } from "@trellis/aux-sdk";
import { DEFAULT_BUDGETS, Notes, entryKey, joinEntries, normEntry, parseEntries, type NotesApplyResult } from "@trellis/skills";
import { BACKGROUND_WRITER, actingFor } from "./memory.ts";
import { matchOwner } from "./skills_home.ts";

export const OWNER_DIR = "owner";
export const PROFILE_FILE = "USER.md";
export const BACKUP_NAME = "USER.md.pre-v1.1.bak";
/** Written last by the merge: the profile is one file from then on (userWrite on, the mirror runs). */
export const MERGED_MARKER = "merged.json";
/** Next to each home's mirror: the text last mirrored there, to see what a home copy gained since. */
export const MIRROR_SIDECAR = ".USER.md.mirror";
/** The USER budget (Hermes entry format, R182 x3). */
export const USER_BUDGET = DEFAULT_BUDGETS.user_chars;
export const OVER_BUDGET_FLAG = "over budget, please trim";

export interface OwnerLedgerEvent {
  kind: "memory_write";
  agent_id: string;
  session_id: null;
  turn_id: null;
  sensitivity: "public" | "internal" | "secret";
  payload: Record<string, unknown>;
}
export type OwnerAppend = (events: OwnerLedgerEvent[]) => Promise<unknown>;

export function ownerProfileDir(stateDir: string): string {
  return path.join(stateDir, OWNER_DIR);
}

export function ownerProfilePath(stateDir: string): string {
  return path.join(ownerProfileDir(stateDir), PROFILE_FILE);
}

export function profileMerged(stateDir: string): boolean {
  return fs.existsSync(path.join(ownerProfileDir(stateDir), MERGED_MARKER));
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

const fileText = (entries: readonly string[]): string => (entries.length ? joinEntries(entries) + "\n" : "");
const chars = (s: string): number => [...s].length;

/** Merge order: the overlord agent, then the assist agent, then mission agents, then the rest by name. */
export function orderAgents(names: readonly string[]): string[] {
  const rank = (n: string): number => (n === "overlord" ? 0 : /assist/.test(n) ? 1 : /mission/.test(n) ? 2 : 3);
  return [...names].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** The agent homes under `homesDir` (one folder per agent), in merge order. */
export function listHomes(homesDir: string): Array<{ agent: string; home: string }> {
  let names: string[];
  try {
    names = fs.readdirSync(homesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  return orderAgents(names).map((agent) => ({ agent, home: path.join(homesDir, agent) }));
}

const homeUserFile = (home: string): string => path.join(home, "notes", PROFILE_FILE);

/** How many separate owner profiles the machine has: 1 once merged (the homes hold mirrors), else every home with a USER.md. */
export function profileCopies(stateDir: string, homesDir: string): number {
  if (profileMerged(stateDir)) return 1;
  return listHomes(homesDir).filter((h) => readText(homeUserFile(h.home)) !== undefined).length;
}

/** What the Memory page shows about the one profile (C9/C10 read it): merged, size, and the trim flag when over budget. */
export function profileStatus(stateDir: string, limit = USER_BUDGET): { merged: boolean; chars: number; limit: number; over_budget: boolean; flag?: string } {
  const n = chars(joinEntries(parseEntries(readText(ownerProfilePath(stateDir)) ?? "")));
  const over = n > limit;
  return { merged: profileMerged(stateDir), chars: n, limit, over_budget: over, ...(over ? { flag: OVER_BUDGET_FLAG } : {}) };
}

export interface MergeResult {
  status: "merged" | "already";
  copies: number;
  entries: number;
  duplicates: number;
  chars: number;
  limit: number;
  over_budget: boolean;
  agents: string[];
  backups: string[];
}

export interface MergeOptions {
  stateDir: string;
  homesDir: string;
  append: OwnerAppend;
  now?: () => Date;
  limit?: number;
}

/**
 * The one-time merge of every home's USER.md into <state>/owner/USER.md (design 1 M4 "Profile migration"). Safe to repeat:
 * a backup already there is kept (it holds the text from before the first try), and once the marker is written the merge
 * answers "already". Ledger first, then the file, then the marker, then the mirror.
 */
export async function mergeUserCopies(o: MergeOptions): Promise<MergeResult> {
  const limit = o.limit ?? USER_BUDGET;
  if (profileMerged(o.stateDir)) return { status: "already", copies: 0, entries: 0, duplicates: 0, chars: 0, limit, over_budget: false, agents: [], backups: [] };
  const seen = new Set<string>();
  const entries: string[] = [];
  let duplicates = 0;
  const take = (e: string): void => {
    const k = entryKey(e);
    if (seen.has(k)) {
      duplicates++;
      return;
    }
    seen.add(k);
    entries.push(normEntry(e));
  };
  // a try that stopped after writing the node file: its entries come first (the union is the same)
  for (const e of parseEntries(readText(ownerProfilePath(o.stateDir)) ?? "")) take(e);
  duplicates = 0;
  const agents: string[] = [];
  const backups: string[] = [];
  for (const h of listHomes(o.homesDir)) {
    const text = readText(homeUserFile(h.home));
    if (text === undefined) continue;
    agents.push(h.agent);
    const bak = path.join(h.home, "notes", BACKUP_NAME);
    if (!fs.existsSync(bak)) {
      atomicWriteFileSync(bak, text); // R162
      matchOwner(bak, h.home);
    }
    backups.push(bak);
    for (const e of parseEntries(text)) take(e);
  }
  const out = fileText(entries);
  const n = chars(joinEntries(entries));
  const over = n > limit;
  const at = (o.now?.() ?? new Date()).toISOString();
  await o.append([
    {
      kind: "memory_write",
      agent_id: BACKGROUND_WRITER,
      session_id: null,
      turn_id: null,
      sensitivity: "internal",
      payload: {
        item_id: "notes:user",
        op: "update",
        scope: "node",
        sensitivity: "internal",
        text: joinEntries(entries),
        valid_from: at,
        source_event_ids: [],
        by: BACKGROUND_WRITER,
        what: "owner_profile_merge",
        merged_from: agents,
        duplicates,
        over_budget: over,
      },
    },
  ]);
  fs.mkdirSync(ownerProfileDir(o.stateDir), { recursive: true });
  atomicWriteFileSync(ownerProfilePath(o.stateDir), out); // R162
  const result: MergeResult = { status: "merged", copies: agents.length, entries: entries.length, duplicates, chars: n, limit, over_budget: over, agents, backups };
  atomicWriteFileSync(path.join(ownerProfileDir(o.stateDir), MERGED_MARKER), JSON.stringify({ version: 1, at, ...result, ...(over ? { flag: OVER_BUDGET_FLAG } : {}) }, null, 2) + "\n");
  await mirrorOwnerProfile({ stateDir: o.stateDir, homesDir: o.homesDir, append: o.append, ...(o.now ? { now: o.now } : {}) });
  return result;
}

export interface MirrorOptions {
  stateDir: string;
  homesDir: string;
  /** Needed to fold what a home copy gained into the node file (ledgered); without it such a home is left alone. */
  append?: OwnerAppend;
  now?: () => Date;
}

/**
 * Copies <state>/owner/USER.md into every home's notes/USER.md (only after the merge; before it every agent keeps its own
 * copy). A home copy that changed since its last mirror first gives its new entries to the node file (one memory_write per
 * agent, nothing cut), so a write made in a home is never overwritten. Returns how many homes were written and entries folded.
 */
export async function mirrorOwnerProfile(o: MirrorOptions): Promise<{ mirrored: number; folded: number }> {
  if (!profileMerged(o.stateDir)) return { mirrored: 0, folded: 0 };
  const node = ownerProfilePath(o.stateDir);
  let nodeText = readText(node) ?? "";
  const nodeEntries = parseEntries(nodeText);
  const nodeKeys = new Set(nodeEntries.map(entryKey));
  const homes = listHomes(o.homesDir);
  const gained = new Map<string, string[]>();
  const keep = new Set<string>(); // homes with entries that could not be folded (no ledger): not overwritten
  for (const h of homes) {
    const text = readText(homeUserFile(h.home));
    if (text === undefined || text === nodeText) continue;
    const side = readText(path.join(h.home, "notes", MIRROR_SIDECAR));
    if (side !== undefined && text === side) continue; // unchanged since the last mirror: the node file is newer
    const sideKeys = new Set(parseEntries(side ?? "").map(entryKey));
    for (const e of parseEntries(text)) {
      const k = entryKey(e);
      if (nodeKeys.has(k) || sideKeys.has(k)) continue;
      if (!o.append) {
        keep.add(h.agent);
        continue;
      }
      nodeKeys.add(k);
      gained.set(h.agent, [...(gained.get(h.agent) ?? []), normEntry(e)]);
    }
  }
  let folded = 0;
  if (gained.size && o.append) {
    const all = [...nodeEntries, ...[...gained.values()].flat()];
    const at = (o.now?.() ?? new Date()).toISOString();
    await o.append(
      [...gained.entries()].map(([agent, added]) => ({
        kind: "memory_write" as const,
        agent_id: agent,
        session_id: null,
        turn_id: null,
        sensitivity: "internal" as const,
        payload: { item_id: "notes:user", op: "update", scope: "node", sensitivity: "internal", text: joinEntries(all), valid_from: at, source_event_ids: [], what: "owner_profile_fold", added },
      })),
    );
    nodeText = fileText(all);
    atomicWriteFileSync(node, nodeText); // R162
    folded = all.length - nodeEntries.length;
  }
  let mirrored = 0;
  for (const h of homes) {
    if (keep.has(h.agent)) continue;
    const dir = path.join(h.home, "notes");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      matchOwner(dir, h.home);
    }
    const file = homeUserFile(h.home);
    if (readText(file) !== nodeText) {
      atomicWriteFileSync(file, nodeText); // R162
      matchOwner(file, h.home);
      mirrored++;
    }
    const side = path.join(dir, MIRROR_SIDECAR);
    if (readText(side) !== nodeText) {
      atomicWriteFileSync(side, nodeText);
      matchOwner(side, h.home);
    }
  }
  return { mirrored, folded };
}

function obj(params: unknown, m: string): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) throw new CoreError({ code: "E_BAD_REQUEST", message: `${m}: params must be an object` });
  return params as Record<string, unknown>;
}

function optStr(p: Record<string, unknown>, k: string, m: string): string | undefined {
  const v = p[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new CoreError({ code: "E_BAD_REQUEST", message: `${m}: ${k} must be a string` });
  return v;
}

/** A Notes refusal (ToolError with its E_ code) as the wire error with the same code and words. */
function wire(err: unknown): CoreError {
  if (err instanceof CoreError) return err;
  const code = (err as { code?: unknown })?.code;
  const message = err instanceof Error ? err.message : String(err);
  return new CoreError({ code: (typeof code === "string" && /^E_[A-Z_]+$/.test(code) ? code : "E_INTERNAL") as never, message });
}

export interface OwnerProfileOptions extends MergeOptions {
  /** True while that agent has a turn running (background_gate inUse `agent:<name>`): the merge waits (design 6.4). */
  inUse?: (agent: string) => boolean;
  onError?: (err: unknown) => void;
}

/**
 * The node side of the one owner profile: bus owner.profile and owner.migrate, and the mirror pass. Every op runs one at a
 * time (a chain), so two agents' edits, the merge and the mirror never write the node file over each other.
 */
export class OwnerProfile {
  readonly #o: OwnerProfileOptions;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(o: OwnerProfileOptions) {
    this.#o = o;
  }

  #run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.#chain.then(fn);
    this.#chain = p.catch(() => undefined);
    return p;
  }

  /** Resolves when every queued op (an edit's mirror included) has finished. */
  settled(): Promise<void> {
    return this.#chain.then(() => undefined);
  }

  /** bus owner.profile {action, text?, old_text?} (agent = the connected agent; the background agent may name another). */
  async apply(caller: string, params: unknown): Promise<{ local: true } | NotesApplyResult> {
    const m = "owner.profile";
    const p = obj(params, m);
    const { agent, by } = actingFor(caller, p, m);
    const action = p.action;
    if (action !== "add" && action !== "replace" && action !== "remove") throw new CoreError({ code: "E_BAD_REQUEST", message: `${m}: action must be add, replace or remove` });
    const text = optStr(p, "text", m);
    const oldText = optStr(p, "old_text", m);
    if (!profileMerged(this.#o.stateDir)) return { local: true };
    const r = await this.#run(async () => {
      const limit = this.#o.limit ?? USER_BUDGET;
      const notes = new Notes({
        dir: ownerProfileDir(this.#o.stateDir),
        budgets: { user_chars: limit },
        append: async (events) => {
          await this.#o.append(
            events.map((e) => ({
              kind: "memory_write" as const,
              agent_id: agent,
              session_id: null,
              turn_id: null,
              sensitivity: e.sensitivity,
              payload: { ...e.payload, ...(by ? { by } : {}) },
            })),
          );
        },
        ...(this.#o.now ? { now: this.#o.now } : {}),
      });
      try {
        return await notes.apply({ action, file: "user", ...(text !== undefined ? { text } : {}), ...(oldText !== undefined ? { old_text: oldText } : {}) });
      } catch (err) {
        throw wire(err);
      }
    });
    // the mirror is not awaited by the reply (design 6.1): the other agents see it from their next session
    if (r.changed) void this.mirror().catch((err) => this.#o.onError?.(err));
    return { text: r.text.replace(/your prompt/, "every agent's prompt"), changed: r.changed, chars: r.chars, limit: r.limit };
  }

  /** bus owner.migrate (background agent only): the one-time merge; an agent in a turn makes it wait. */
  async migrate(caller: string, params: unknown): Promise<MergeResult> {
    const m = "owner.migrate";
    if (caller !== BACKGROUND_WRITER) throw new CoreError({ code: "E_FORBIDDEN", message: `${m} is for the background agent only` });
    obj(params, m);
    const o = this.#o;
    if (profileMerged(o.stateDir)) return mergeUserCopies(o);
    const busy = listHomes(o.homesDir).find((h) => o.inUse?.(h.agent));
    if (busy) throw new CoreError({ code: "E_CONFLICT", message: `${m}: ${busy.agent} is in a turn; try again later`, retryable: true });
    return this.#run(() => mergeUserCopies(o));
  }

  /** The mirror pass (startSkillsSync timer and after each edit). */
  mirror(): Promise<{ mirrored: number; folded: number }> {
    const o = this.#o;
    return this.#run(() => mirrorOwnerProfile({ stateDir: o.stateDir, homesDir: o.homesDir, append: o.append, ...(o.now ? { now: o.now } : {}) }));
  }

  busHandlers(): Record<string, (agent: string, params: unknown) => Promise<unknown>> {
    return {
      "owner.profile": (agent, params) => this.apply(agent, params),
      "owner.migrate": (agent, params) => this.migrate(agent, params),
    };
  }
}
