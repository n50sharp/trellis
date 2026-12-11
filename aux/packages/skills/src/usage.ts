// B2 (card t_e2ac88e6) item 2: skill usage tracking. A small json beside each skills folder
// (`<skills dir>.usage.json`, so `<state>/skills.usage.json` for the shared folder). Best effort: a failed write never breaks a turn.
// v1.1.0 C5 (docs/78-v110-design.md 1 M5 "Life cycle data", 2 C5): each record grows to the Hermes record shape, ported from
// Hermes Agent (MIT) tools/skill_usage.py `_empty_record` / `bump_use` / `bump_patch` / `record_created` / `set_state`:
// use_count, view_count, patch_count, last_used_at, created_at, created_by, state (active|stale|archived), state_at, pinned,
// plus first_seen_at (Hermes: when the curator first anchored the skill's clock). The B2 names (count, last_used, patches,
// last_patched, agent_created) are still written next to them, so skills.ts skills_list, aux-node wire_learn and an older
// node that reads this file keep working.
// v1.1.2 M11 (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 3 and 4): `workflow` is who made a skill the
// background workflow job drafted from two ok runs with the same steps; such a skill starts in the state `candidate` (kept
// after 2 ok uses, retired after 2 failed ones: m11b). The curator archives only agent / review skills and moves only active
// <-> stale, so it leaves a candidate alone; a use never makes a candidate active.
import fs from "node:fs";
import fsp from "node:fs/promises";
import { atomicWriteFileSync } from "@trellis/tools";
import { atomicWrite } from "./common.ts";

/** Who made a skill (design 1 M5; v1.1.2 M11 adds `workflow`). Only `agent` and `review` are ever archived by the curator. */
export type CreatedBy = "owner" | "agent" | "review" | "learn" | "fleet" | "starter" | "workflow" | "unknown";
export const CREATED_BY: readonly CreatedBy[] = ["owner", "agent", "review", "learn", "fleet", "starter", "workflow", "unknown"];
/** v1.1.2 M11: `candidate` is a workflow skill not yet kept. */
export type SkillState = "active" | "stale" | "archived" | "candidate";
export const SKILL_STATES: readonly SkillState[] = ["active", "stale", "archived", "candidate"];

export interface SkillUse {
  /** Hermes use_count: skill_view of SKILL.md or a `/skill-name` message. */
  use_count: number;
  view_count: number;
  patch_count: number;
  /** Null: never used. */
  last_used_at: string | null;
  last_patched_at?: string;
  created_at?: string;
  /** Absent on a record written before C5, until the curator's migration fills it. */
  created_by?: CreatedBy;
  state: SkillState;
  state_at?: string;
  pinned: boolean;
  /** When the curator first saw the skill without a creation record: the archive clock starts here, never earlier. */
  first_seen_at?: string;
  /** B2 names, same values as use_count / last_used_at (absent while never used) / patch_count / last_patched_at. */
  count: number;
  last_used?: string;
  patches?: number;
  last_patched?: string;
  /** D110a (Hermes is_agent_created): the agent keeps it itself (an exploring method). */
  agent_created?: boolean;
}
export type UsageMap = Record<string, SkillUse>;

/** The usage file for a skills root: a sibling `<root>.usage.json`, so the skills folder itself stays clean. */
export function usageFile(root: string): string {
  return `${root.replace(/[\\/]+$/, "")}.usage.json`;
}

const nonNeg = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** Hermes `_empty_record`. */
export function emptyRecord(now: Date): SkillUse {
  return { ...untracked(), created_at: now.toISOString() };
}

/** A record for a skill first seen through a use or a patch: no created_at (a use is not a creation; the migration fills it). */
function untracked(): SkillUse {
  return { use_count: 0, view_count: 0, patch_count: 0, last_used_at: null, state: "active", pinned: false, count: 0 };
}

/** One record of the file, old (B2) or new shape, as a full SkillUse; null when it is not a record. */
export function normalizeRecord(e: unknown): SkillUse | null {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  const o = e as Record<string, unknown>;
  const hasNew = typeof o.use_count === "number" || typeof o.created_by === "string" || typeof o.state === "string";
  const hasOld = typeof o.count === "number" && Number.isFinite(o.count) && typeof o.last_used === "string";
  if (!hasNew && !hasOld) return null;
  const use = typeof o.use_count === "number" ? nonNeg(o.use_count) : nonNeg(o.count);
  const lastUsed = str(o.last_used_at) ?? str(o.last_used) ?? null;
  const patches = typeof o.patch_count === "number" ? nonNeg(o.patch_count) : nonNeg(o.patches);
  const lastPatched = str(o.last_patched_at) ?? str(o.last_patched);
  const state = SKILL_STATES.includes(o.state as SkillState) ? (o.state as SkillState) : "active";
  const createdBy = CREATED_BY.includes(o.created_by as CreatedBy) ? (o.created_by as CreatedBy) : undefined;
  const r: SkillUse = {
    use_count: use,
    view_count: nonNeg(o.view_count),
    patch_count: patches,
    last_used_at: lastUsed,
    state,
    pinned: o.pinned === true,
    count: use,
  };
  if (lastPatched) r.last_patched_at = lastPatched;
  if (str(o.created_at)) r.created_at = o.created_at as string;
  if (createdBy) r.created_by = createdBy;
  if (str(o.state_at)) r.state_at = o.state_at as string;
  if (str(o.first_seen_at)) r.first_seen_at = o.first_seen_at as string;
  if (lastUsed) r.last_used = lastUsed;
  if (patches > 0 || typeof o.patches === "number") r.patches = patches;
  if (lastPatched) r.last_patched = lastPatched;
  if (o.agent_created === true) r.agent_created = true;
  return r;
}

/** Keeps the B2 names equal to the Hermes ones before a write. */
function syncOldNames(r: SkillUse): SkillUse {
  r.count = r.use_count;
  if (r.last_used_at) r.last_used = r.last_used_at;
  else delete r.last_used;
  if (r.patch_count > 0) r.patches = r.patch_count;
  if (r.last_patched_at) r.last_patched = r.last_patched_at;
  return r;
}

function parseMap(text: string): UsageMap {
  const out: UsageMap = {};
  const v = JSON.parse(text) as unknown;
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
      const r = normalizeRecord(e);
      if (r) out[k] = r;
    }
  }
  return out;
}

export async function readUsage(file: string): Promise<UsageMap> {
  try {
    return parseMap(await fsp.readFile(file, "utf8"));
  } catch {
    return {};
  }
}

function serialize(u: UsageMap): string {
  for (const r of Object.values(u)) syncOldNames(r);
  return JSON.stringify(u, null, 2) + "\n";
}

// One writer at a time per file inside this process (concurrent views must not lose counts).
const chains = new Map<string, Promise<unknown>>();

/** Read, change, write the whole file, one writer at a time per file. `fn` returns false to skip the write. */
export function updateUsage(file: string, fn: (u: UsageMap) => boolean | void): Promise<void> {
  const prev = chains.get(file) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const u = await readUsage(file);
      if (fn(u) === false) return;
      await atomicWrite(file, serialize(u));
    });
  chains.set(file, next);
  return next;
}

/** The same for a synchronous caller (aux-node installStarterSkills). R162: aux-sdk atomic write with its retry. */
export function updateUsageSync(file: string, fn: (u: UsageMap) => boolean | void): void {
  let u: UsageMap = {};
  try {
    u = parseMap(fs.readFileSync(file, "utf8"));
  } catch {
    // no file yet
  }
  if (fn(u) === false) return;
  atomicWriteFileSync(file, serialize(u));
}

/** Resolves when every write queued in this process so far has landed (tests, shutdown). */
export async function usageSettled(): Promise<void> {
  await Promise.all([...chains.values()].map((p) => p.catch(() => {})));
}

/** Hermes bump_use: `by` uses at `now` (by 0 only touches the time). A use brings a stale skill back to active at once. */
export function recordUse(file: string, name: string, now: Date, by = 1): Promise<void> {
  return updateUsage(file, (u) => {
    const r = u[name] ?? untracked();
    r.use_count += by;
    r.last_used_at = now.toISOString();
    if (r.state === "stale" && by > 0) {
      r.state = "active";
      r.state_at = now.toISOString();
    }
    u[name] = r;
  });
}

/** Hermes bump_patch; D110a: also marks it agent-kept (an exploring method). The use count and time are untouched. */
export function recordPatch(file: string, name: string, now: Date): Promise<void> {
  return updateUsage(file, (u) => {
    const r = u[name] ?? untracked();
    r.patch_count += 1;
    r.last_patched_at = now.toISOString();
    r.agent_created = true;
    u[name] = r;
  });
}

/** Hermes record_created: a create is a new skill, so the record starts over with who made it (M11: workflow -> candidate). */
export function recordCreated(file: string, name: string, by: CreatedBy, now: Date): Promise<void> {
  return updateUsage(file, (u) => {
    u[name] = { ...emptyRecord(now), created_by: by, state_at: now.toISOString(), ...(by === "workflow" ? { state: "candidate" as const } : {}) };
  });
}

/** Hermes set_state; `state_at` is when it changed. No write when the state is already that. */
export function setState(file: string, name: string, state: SkillState, now: Date, extra: Partial<SkillUse> = {}): Promise<void> {
  return updateUsage(file, (u) => {
    const r = u[name] ?? emptyRecord(now);
    if (r.state === state && Object.keys(extra).length === 0) return false;
    if (r.state !== state) {
      r.state = state;
      r.state_at = now.toISOString();
    }
    Object.assign(r, extra);
    u[name] = r;
  });
}

/** True when a usage record is an unkept M11 workflow candidate. */
export function isCandidate(u: Pick<SkillUse, "state"> | undefined): boolean {
  return u?.state === "candidate";
}

/** M11: promotes a `candidate` skill to `active` (kept); returns false with no write for any other state or missing record. */
export function keepCandidate(file: string, name: string, now: Date): Promise<boolean> {
  let kept = false;
  return updateUsage(file, (u) => {
    const r = u[name];
    if (!r || r.state !== "candidate") return false;
    r.state = "active";
    r.state_at = now.toISOString();
    u[name] = r;
    kept = true;
  }).then(() => kept);
}
