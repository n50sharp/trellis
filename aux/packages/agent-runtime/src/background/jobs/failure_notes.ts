// v1.1.0 C15 (Kheira M13d): the `failure_notes` background job. docs/78-v110-design.md 5.4 point 5 (clean duplicate failure
// notes), 6.1 (background only: nothing in a turn), 6.4 (risky changes listed afterwards with undo words) and 6.9 'C15'.
// Owner's words (CHANGELOG R186): "Cleaning multiple failure is important."
//
// Memory items and MEMORY.md / USER.md entries that name a skill and a failure are grouped per skill and agent
// (skills/src/health_review.ts groupFailureNotes / planFailureNoteCleanup): the newest stays, rewritten to
// "skill <x>: see Skill health", the rest are closed; when the skill works again, all its failure notes are closed.
// Every write goes through aux-node bus methods that act for the agent the note belongs to (the background agent never
// opens another agent's home):
//   items   memory.edit (a supersede: the old item closes, the pointer is a new item) and memory.forget (one close event);
//   notes   memory.manage forget / edit with the note's ref (the C9 fingerprint delete: the entry is found again by its
//           text fingerprint at write time) for MEMORY.md; owner.profile replace / remove for USER.md (the one owner profile
//           of C8: a notes.write into the agent's home copy is undone by the next mirror pass; notes.write only before the
//           profile is merged, userNoteWrite).
// Undo: what each write took away is kept in the background agent's own home (<home>/background/undo/<job>.json, aux-sdk
// atomicWriteJson with its retry, R162) and "undo background change <job>" in chat (memory_manage undo -> an owner_change job,
// jobs.ts runOwnerChangeJob) puts it back: items by memory.manage restore (a new remember of the old text), notes re-added.
// Reuse: Hermes agent/learning_graph.py memory_fingerprint (C9 noteRef), Hermes agent/curator.py run report (one plain line
// per change), Kheira aux-node memory.ts forget / edit / manage / notesWrite (C9, C18), jobs.ts runOwnerChangeJob's soft fail.
// Needs from aux-node (not owned here; see .sf/result.json): bus `memory.agents` (background only) -> {agents: string[]},
// for the daily job, which names no agent. Without it the job is skipped with a plain line; a job naming an agent runs.
import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson } from "@trellis/aux-sdk";
import {
  groupFailureNotes,
  planFailureNoteCleanup,
  pointerText,
  skillAliases,
  type CleanOp,
  type MemoryEntry,
  type SkillNames,
} from "../../../../skills/src/health_review.ts";
import type { JobCtx, JobEnv, JobResult, JobRunner } from "../jobs.ts";

export const MEMORY_AGENTS_METHOD = "memory.agents";
/** Change lines kept per job (aux-node keeps 50 of at most 200 characters each). */
const LINES_MAX = 40;

/** A bus answer that says the method is not there (an older aux-node). */
export function isMissingMethod(e: unknown): boolean {
  const o = (e ?? {}) as { code?: unknown; message?: unknown };
  const code = String(o.code ?? "");
  const msg = String(o.message ?? e ?? "");
  return code === "-32601" || code === "E_METHOD_NOT_FOUND" || /method not found|unknown method|no handler|not (?:a )?known method/i.test(msg);
}

/** The agents to clean for: the job's own, else every agent with memory on this machine (bus memory.agents); null = not offered. */
export async function agentsFor(env: JobEnv, ctx: JobCtx): Promise<string[] | null> {
  if (ctx.job.for_agent) return [ctx.job.for_agent];
  try {
    const r = await env.bus.request<{ agents?: unknown }>(MEMORY_AGENTS_METHOD, {});
    ctx.touch();
    return Array.isArray(r?.agents) ? r.agents.filter((a): a is string => typeof a === "string" && a !== "" && a !== "background") : [];
  } catch (e) {
    if (isMissingMethod(e)) return null;
    throw e;
  }
}

interface ManageRow {
  ref?: unknown;
  text?: unknown;
  agent?: unknown;
  state?: unknown;
  since?: unknown;
  file?: unknown;
  name?: unknown;
}

const NOTE_REF = /^note:([^:]+):(memory|user):(\d+):([0-9a-f]{12})$/;

/** One agent's open items and notes, and the skills it has (bus memory.manage list, the Memory page's rows). */
export async function memoryOf(env: JobEnv, ctx: JobCtx, agent: string): Promise<{ entries: MemoryEntry[]; skills: SkillNames[] }> {
  const r = await env.bus.request<{ rows?: ManageRow[] }>("memory.manage", { agent, action: "list" });
  ctx.touch();
  const entries: MemoryEntry[] = [];
  const skills: SkillNames[] = [];
  for (const row of Array.isArray(r?.rows) ? r.rows : []) {
    const ref = typeof row.ref === "string" ? row.ref : "";
    const text = typeof row.text === "string" ? row.text : "";
    if (ref.startsWith("skill:")) {
      const name = typeof row.name === "string" && row.name ? row.name : ref.slice(6);
      skills.push({ name, aliases: skillAliases(name, text || undefined) });
      continue;
    }
    if (row.state === "closed" || text === "") continue;
    if (ref.startsWith("item:")) entries.push({ ref, agent, kind: "item", text, ...(typeof row.since === "string" ? { since: row.since } : {}) });
    const m = NOTE_REF.exec(ref);
    if (m) entries.push({ ref, agent, kind: "note", text, file: m[2]!, index: Number(m[3]) });
  }
  return { entries, skills };
}

/** What one clean-up write took away, so "undo background change <job>" can put it back. */
export type UndoOp =
  | { t: "item_closed"; agent: string; item_id: string }
  | { t: "item_rewritten"; agent: string; item_id: string; new_item_id: string }
  | { t: "note_removed"; agent: string; file: string; text: string }
  | { t: "note_rewritten"; agent: string; file: string; text: string; pointer: string };

export interface UndoRecord {
  job_id: string;
  ops: UndoOp[];
  undone_at?: string;
}

/** <home>/background/undo/<job>.json: the background agent's own home, never another agent's. */
export function undoPath(env: Pick<JobEnv, "home">, jobId: string): string {
  return path.join(env.home, "background", "undo", `${jobId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
}

function readUndo(env: Pick<JobEnv, "home">, jobId: string): UndoRecord | null {
  try {
    const v = JSON.parse(fs.readFileSync(undoPath(env, jobId), "utf8")) as UndoRecord;
    return v && Array.isArray(v.ops) ? v : null;
  } catch {
    return null;
  }
}

/** The pure counts of a pass (MEMEVAL m13_dup_notes=<before>/<after>). */
export interface FailureNotesCount {
  before: number;
  after: number;
}

/**
 * One USER.md op for `agent`. USER.md is the machine's one owner profile (C8): an agent's home copy is only a mirror that
 * aux-node owner_profile.ts mirrorOwnerProfile writes back over, so a notes.write there would be undone on the next mirror
 * pass. The op goes to bus owner.profile (the background agent may name another agent, as loop.ts ownerProfileWrite does);
 * only when the profile is not merged yet ({local: true}) or aux-node has no owner.profile is the agent's own copy written.
 */
export async function userNoteWrite(env: JobEnv, agent: string, args: { action: "add" | "replace" | "remove"; text?: string; old_text?: string }): Promise<void> {
  try {
    const r = await env.bus.request<{ local?: unknown } | null>("owner.profile", { agent, ...args });
    if (!(r && r.local === true)) return;
  } catch (e) {
    if (!isMissingMethod(e)) throw e;
  }
  await env.bus.request("notes.write", { agent, file: "user", ...args });
}

/** A note op for undo: USER.md through the owner profile (userNoteWrite), MEMORY.md through the agent's notes.write. */
async function noteWrite(env: JobEnv, agent: string, file: string, args: { action: "add" | "replace"; text: string; old_text?: string }): Promise<void> {
  if (file === "user") await userNoteWrite(env, agent, args);
  else await env.bus.request("notes.write", { agent, file, ...args });
}

const itemId = (ref: string): string => ref.slice("item:".length);
const errCode = (e: unknown): string => String((e as { code?: unknown })?.code ?? "");

/** One clean-up write through aux-node; the undo op on success. E_CONFLICT (the agent is in a turn) is thrown to stop the pass. */
async function apply(env: JobEnv, ctx: JobCtx, op: CleanOp): Promise<UndoOp | null> {
  const e = op.entry;
  const pointer = pointerText(op.skill);
  const reason = `duplicate failure note about skill ${op.skill}: see Skill health (background clean-up ${ctx.job.job_id})`;
  if (e.kind === "item") {
    if (op.op === "close") {
      await env.bus.request("memory.forget", { agent: e.agent, item_id: itemId(e.ref), reason });
      return { t: "item_closed", agent: e.agent, item_id: itemId(e.ref) };
    }
    const r = await env.bus.request<{ item_id?: string }>("memory.edit", { agent: e.agent, item_id: itemId(e.ref), text: pointer, session_id: "background-clean-up" });
    return { t: "item_rewritten", agent: e.agent, item_id: itemId(e.ref), new_item_id: String(r?.item_id ?? "") };
  }
  const file = e.file ?? "memory";
  if (file === "memory") {
    await env.bus.request("memory.manage", { agent: e.agent, action: op.op === "close" ? "forget" : "edit", ref: e.ref, ...(op.op === "rewrite" ? { text: pointer } : {}) });
  } else {
    await userNoteWrite(env, e.agent, { action: op.op === "close" ? "remove" : "replace", old_text: e.text, ...(op.op === "rewrite" ? { text: pointer } : {}) });
  }
  return op.op === "close" ? { t: "note_removed", agent: e.agent, file, text: e.text } : { t: "note_rewritten", agent: e.agent, file, text: e.text, pointer };
}

/** A skill works again: the newest judged run worked and it is not on hold (bus skill.health status, the C12 row). */
async function worksAgain(env: JobEnv, ctx: JobCtx, skill: string): Promise<boolean> {
  try {
    const r = await env.bus.request<{ health?: Record<string, unknown> }>("skill.health", { action: "status", skill });
    ctx.touch();
    const h = r?.health;
    return !!h && h.state === "working" && Number(h.wobbly ?? 0) === 0 && !(typeof h.held_since === "string" && h.held_since !== "");
  } catch {
    return false;
  }
}

/**
 * One clean-up pass. `count` (tests, MEMEVAL) receives the failure notes before and after. The newest note per skill and agent
 * stays as the pointer; the rest close; a skill that works again loses all its failure notes.
 */
export async function cleanFailureNotes(env: JobEnv, ctx: JobCtx, count?: (c: FailureNotesCount) => void): Promise<JobResult> {
  const agents = await agentsFor(env, ctx);
  if (agents === null) return { status: "skipped", changes: [], error: "aux-node on this machine does not list the agents yet (memory.agents): nothing cleaned" };
  const jobId = ctx.job.job_id;
  const applied: UndoOp[] = [];
  const lines: string[] = [];
  let before = 0;
  let closed = 0;
  const skillsTouched = new Set<string>();
  let stopped: string | undefined;
  try {
    for (const agent of agents) {
      if (ctx.signal.aborted) break;
      const { entries, skills } = await memoryOf(env, ctx, agent);
      const groups = groupFailureNotes(entries, skills);
      for (const list of groups.values()) before += list.length;
      const working = new Set<string>();
      for (const skill of groups.keys()) if (await worksAgain(env, ctx, skill)) working.add(skill);
      const perSkill = new Map<string, { closed: number; kept: boolean }>();
      for (const op of planFailureNoteCleanup(groups, working)) {
        if (ctx.signal.aborted) break;
        let u: UndoOp | null = null;
        try {
          u = await apply(env, ctx, op);
        } catch (e) {
          if (errCode(e) === "E_CONFLICT" && /turn|in use/i.test(String((e as Error)?.message ?? ""))) throw e;
          continue; // gone or changed since it was listed: left for the next pass
        }
        ctx.touch();
        if (!u) continue;
        applied.push(u);
        skillsTouched.add(op.skill);
        const s = perSkill.get(op.skill) ?? { closed: 0, kept: false };
        if (op.op === "close") {
          s.closed++;
          closed++;
        } else s.kept = true;
        perSkill.set(op.skill, s);
      }
      for (const [skill, s] of perSkill) {
        lines.push(
          working.has(skill)
            ? `skill ${skill} works again: closed its ${s.closed} failure note${s.closed === 1 ? "" : "s"} for ${agent}`
            : `skill ${skill}: closed ${s.closed} duplicate failure note${s.closed === 1 ? "" : "s"} for ${agent}${s.kept ? `, kept "${pointerText(skill)}"` : ""}`,
        );
      }
    }
  } catch (e) {
    stopped = `${e instanceof Error ? e.message : String(e)}: tried again later`;
  } finally {
    if (applied.length) {
      const prev = readUndo(env, jobId);
      await atomicWriteJson(undoPath(env, jobId), { job_id: jobId, ops: [...(prev?.ops ?? []), ...applied] } satisfies UndoRecord);
    }
  }
  count?.({ before, after: before - closed });
  const changes = applied.length
    ? [`cleaned ${closed} duplicate failure note${closed === 1 ? "" : "s"} about ${skillsTouched.size} skill${skillsTouched.size === 1 ? "" : "s"} (to undo, say "undo background change ${jobId}")`, ...lines].slice(0, LINES_MAX)
    : [];
  if (stopped) return { status: "failed", changes, error: stopped.slice(0, 300) };
  if (ctx.signal.aborted) return { status: "failed", changes, error: "stopped" };
  return { status: "done", changes };
}

export const runFailureNotesJob: JobRunner = (env, ctx) => cleanFailureNotes(env, ctx);

/** "undo <job>" of a failure_notes job (memory_manage undo change:<job> -> owner_change). */
export const FAILURE_NOTES_UNDO_RE = /^undo (failure_notes:\S+)$/;

/** Puts back what a failure_notes job closed or rewrote (items by memory.manage restore, notes re-added), newest write first. */
export async function undoFailureNotes(env: JobEnv, ctx: JobCtx, jobId: string): Promise<JobResult> {
  const rec = readUndo(env, jobId);
  if (!rec || rec.ops.length === 0) return { status: "done", changes: [`background change ${jobId}: nothing to put back (it changed nothing on this machine)`.slice(0, 200)] };
  if (rec.undone_at) return { status: "done", changes: [`background change ${jobId} was undone already on ${rec.undone_at.slice(0, 10)}`.slice(0, 200)] };
  let back = 0;
  const failed: string[] = [];
  for (const op of [...rec.ops].reverse()) {
    if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
    try {
      if (op.t === "item_closed") await env.bus.request("memory.manage", { agent: op.agent, action: "restore", ref: `item:${op.item_id}` });
      else if (op.t === "item_rewritten") {
        await env.bus.request("memory.manage", { agent: op.agent, action: "restore", ref: `item:${op.item_id}` });
        if (op.new_item_id) await env.bus.request("memory.forget", { agent: op.agent, item_id: op.new_item_id, reason: `undo of background change ${jobId}` });
      } else if (op.t === "note_removed") await noteWrite(env, op.agent, op.file, { action: "add", text: op.text });
      else await noteWrite(env, op.agent, op.file, { action: "replace", old_text: op.pointer, text: op.text });
      ctx.touch();
      back++;
    } catch (e) {
      if (errCode(e) === "E_CONFLICT" && /turn|in use/i.test(String((e as Error)?.message ?? ""))) return { status: "failed", changes: [], error: `${(e as Error).message}: tried again later` };
      failed.push(op.t);
    }
  }
  await atomicWriteJson(undoPath(env, jobId), { ...rec, undone_at: new Date((env.now ?? (() => new Date()))().getTime()).toISOString() } satisfies UndoRecord);
  const line = `undid background change ${jobId}: put back ${back} failure note${back === 1 ? "" : "s"}${failed.length ? ` (${failed.length} could not be put back)` : ""}`;
  return { status: "done", changes: [line.slice(0, 200)] };
}

/** The runner to add to the background runtime's job kinds (jobs.ts JOB_RUNNERS). */
export const FAILURE_NOTES_RUNNERS = Object.freeze({ failure_notes: runFailureNotesJob });
