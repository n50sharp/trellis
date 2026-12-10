// v1.1.1 D3 M9 nightly sleep pass (research/v1.1-memory-skills/05-v1.1.1-design.md D3 and decision 4; CHANGELOG R185 plan
// M9). One `sleep` job per agent that spoke (memory/src/projection.ts DAILY_KINDS), handed out after every other kind:
// 1. read: the agent's owner turns since its last sleep pass (bus memory.sleep_input). Never a turn of the background agent
//    (aux-node returns none), never a silent scheduled run (its reply delivered nothing: outcome.ts replyIsUndelivered,
//    K5), never another agent's delivery (a user_msg with a trigger), never a secret turn (K2). Those are not sent anywhere.
// 2. propose: in chunks of SLEEP_CHUNK turns, ONE curation-lane call per chunk returns JSON facts and lessons, each naming
//    the message it comes from; the answer is validated (an id that is not in the chunk, a bad shape: dropped).
// 3. save: each item is remembered for the agent (source = that message) and goes through D2's save check (save_check.ts
//    saveCheck, the same function as the save_check job). Near duplicates merge by supersede (same subject + kind: D1's
//    automatic supersede; the save check says update or none), the closed text stays in the ledger and on the Memory page.
//    Decision 4: the pass never closes an item except by such a merge, so a save-check "delete" (a retraction) is flagged
//    for the owner instead (memory.flag_conflict, both kept).
// 4. stale: open items nobody recalled or wrote for 30 days get lower importance (bus memory.set_importance), never closed.
// Every change is one line `... from <event id> "<the owner's exact words>"` (aux-node #changeRows adds up to 200 characters
// of those words); "undo background change <job>" (memory_manage undo -> owner_change, jobs.ts runOwnerChangeJob) reverses the
// whole pass: what it added is closed, what it merged away is restored, importance goes back. bg.stop stops at once: a
// save whose check did not finish is taken back, so no half change is left.
// Sources:
// - Mnemosyne (MIT) core/beam.py sleep (consolidation as steps: read the episode, propose structured candidates, validate,
//   then apply or propose); the shape only, translated to these steps.
// - Hermes Agent v1.0 (MIT) agent/background_review.py _DO_NOT_CAPTURE_BLOCK: the one plain-words copy is review.ts
//   DO_NOT_CAPTURE, reused in the prompt (never a second copy).
// - Letta sleep-time agents (idea only: memory work runs in a separate agent while nobody waits).
// - Kheira background/save_check.ts (saveCheck, laneAsk, parseDecision's fence-strip + strict JSON) and
//   background/jobs/failure_notes.ts (undo file in the background agent's home via atomicWriteJson, undo route, isMissingMethod).
// R189: helpers have no token or money cap.
import fs from "node:fs";
import { atomicWriteJson } from "@trellis/aux-sdk";
import { redactSensitiveText } from "../../../../aux-sdk/src/redact.ts";
import { itemRef } from "../../../../mission/src/memory/refs.ts";
import { normaliseText } from "../../../../memory/src/text.ts";
import { replyIsUndelivered } from "../../outcome.ts";
import { DO_NOT_CAPTURE } from "../../review.ts";
import type { JobCtx, JobEnv, JobResult, JobRunner } from "../jobs.ts";
import { laneAsk, saveCheck, type SaveCheckAsk, type SaveCheckIO } from "../save_check.ts";
import { isMissingMethod, undoPath } from "./failure_notes.ts";

export const SLEEP_JOB = "sleep";
export const SLEEP_INPUT_METHOD = "memory.sleep_input";
export const SET_IMPORTANCE_METHOD = "memory.set_importance";
/** Turns per model call. */
export const SLEEP_CHUNK = 30;
/** Items one chunk may propose (more are dropped). */
export const SLEEP_MAX_PROPOSALS = 20;
/** The session the pass's remembers name (the Memory page shows the source message, not this). */
export const SLEEP_SESSION = "background-sleep";
/** A stale item's importance is multiplied by this, never below SLEEP_IMPORTANCE_FLOOR (aux-node memory.ts). */
export const SLEEP_IMPORTANCE_STEP = 0.8;
export const SLEEP_IMPORTANCE_FLOOR = 0.1;
/** aux-node keeps 50 change lines of at most 200 characters (background.ts bg.done). */
const LINES_MAX = 50;
const FACT_KEY_RE = /^[a-z0-9][a-z0-9 _.:-]{0,63}$/;

/** One owner turn as aux-node memory.sleep_input gives it. */
export interface SleepTurn {
  event_id: string;
  session_id: string | null;
  ts: string;
  text: string;
  reply: string;
  sensitivity?: string;
  trigger?: string;
}

export interface SleepStaleItem {
  item_id: string;
  text: string;
  importance: number;
  last_used: string;
}

export interface SleepInput {
  since?: string;
  until?: string;
  turns?: SleepTurn[];
  stale?: SleepStaleItem[];
}

/** One fact or lesson the model proposed, validated. */
export interface SleepProposal {
  text: string;
  type: "fact" | "lesson";
  from: string;
  subject?: string;
  kind?: string;
}

export type SleepUndoOp =
  | { t: "item_added"; agent: string; item_id: string }
  | { t: "item_closed"; agent: string; item_id: string }
  | { t: "importance"; agent: string; item_id: string; from: number; to: number };

export interface SleepUndoRecord {
  job_id: string;
  ops: SleepUndoOp[];
  undone_at?: string;
}

/** What one pass did (tests, MEMEVAL m9_*). */
export interface SleepCount {
  /** Turns sent to the model, by event id. */
  read: string[];
  /** Turns never sent anywhere, with why. */
  skipped: Array<{ event_id: string; why: string }>;
  model_calls: number;
  saved: number;
  merged: number;
  known: number;
  flagged: number;
  lowered: number;
  stopped: boolean;
}

/** Why a turn is not read (null: it is read). */
export function skipReason(t: SleepTurn): string | null {
  if (typeof t.trigger === "string" && t.trigger !== "") return `not the owner (${t.trigger})`;
  if (t.sensitivity === "secret") return "secret";
  if (typeof t.text !== "string" || t.text.trim() === "") return "empty";
  if (replyIsUndelivered(t.reply)) return "silent run (the reply delivered nothing)";
  return null;
}

/** The owner's words of a turn as the change line and the prompt quote them: masked (K2), spaces folded. */
export function ownerWords(t: Pick<SleepTurn, "text">): string {
  return redactSensitiveText(t.text).replace(/\s+/g, " ").trim();
}

export const SLEEP_SYSTEM =
  "You keep an assistant's long-term memory. You read one day of the owner's messages and pick what is worth remembering later. " +
  "Answer with one JSON object only, no other text.";

/** The proposal prompt (Mnemosyne beam.py sleep: structured candidates; Hermes do-not-capture block via review.ts). */
export function sleepPrompt(chunk: readonly SleepTurn[]): string {
  return [
    "Below are messages the owner sent to the assistant, each with its id. Pick the durable facts (about the owner, their work, their machines and projects) and the lessons (how the owner wants things done, a correction the assistant should keep).",
    "Most messages hold nothing worth keeping; then answer with an empty list.",
    "- One item per fact or lesson: one self-contained sentence in the owner's terms.",
    "- from: the id of the message that says it, copied exactly. Never add anything no message says.",
    "- If the item is one value of a fact that has one value at a time (for example the owner's timezone), add subject and kind as a few lowercase words (owner, timezone).",
    DO_NOT_CAPTURE,
    "",
    "Messages:",
    ...chunk.map((t) => `[${t.event_id}] ${ownerWords(t).slice(0, 1500)}`),
    "",
    'Answer only with JSON: {"items": [{"text": "<one sentence>", "type": "fact|lesson", "from": "<message id>", "subject": "", "kind": ""}]}',
  ].join("\n");
}

const factKey = (x: unknown): string | null => {
  if (typeof x !== "string") return null;
  const k = x.trim().toLowerCase().replace(/\s+/g, " ");
  return FACT_KEY_RE.test(k) ? k : null;
};

/**
 * The model's proposals, validated (save_check.ts parseDecision's rule: strip a ``` fence, strict JSON, typed fields).
 * `from` must be one of the chunk's ids; the rest of a bad item is dropped. null = not a usable answer at all.
 */
export function parseProposals(raw: string, ids: ReadonlySet<string>): SleepProposal[] | null {
  let text = typeof raw === "string" ? raw.trim() : "";
  if (text.startsWith("```")) {
    const m = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(text);
    if (m) text = m[1]!;
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(v) ? v : v && typeof v === "object" && Array.isArray((v as { items?: unknown }).items) ? (v as { items: unknown[] }).items : null;
  if (list === null) return null;
  const out: SleepProposal[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    if (out.length >= SLEEP_MAX_PROPOSALS) break;
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const o = x as Record<string, unknown>;
    if (typeof o.text !== "string" || typeof o.from !== "string") continue;
    const t = o.text.replace(/\s+/g, " ").trim();
    const from = o.from.trim();
    if (t.length < 3 || t.length > 500 || !ids.has(from)) continue;
    const type = o.type === "lesson" ? "lesson" : o.type === undefined || o.type === "fact" ? "fact" : null;
    if (type === null) continue;
    const norm = normaliseText(t);
    if (seen.has(norm)) continue;
    seen.add(norm);
    const p: SleepProposal = { text: type === "lesson" && !/^lesson\b/i.test(t) ? `Lesson: ${t}` : t, type, from };
    const subject = factKey(o.subject);
    const kind = factKey(o.kind);
    if (subject !== null && kind !== null) {
      p.subject = subject;
      p.kind = kind;
    }
    out.push(p);
  }
  return out;
}

function quote(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return `"${t.length > max ? `${t.slice(0, max - 1)}…` : t}"`;
}

/** One change line: what happened, then `from <event id> "<the owner's exact words>"`, at most 200 characters in all. */
export function changeWithFrom(head: string, turn: Pick<SleepTurn, "event_id" | "text">): string {
  const pre = `${head} from ${turn.event_id} "`;
  const room = Math.max(0, 200 - pre.length - 1);
  return `${pre}${ownerWords(turn).slice(0, room)}"`;
}

function readUndo(env: Pick<JobEnv, "home">, jobId: string): SleepUndoRecord | null {
  try {
    const v = JSON.parse(fs.readFileSync(undoPath(env, jobId), "utf8")) as SleepUndoRecord;
    return v && Array.isArray(v.ops) ? v : null;
  } catch {
    return null;
  }
}

const errCode = (e: unknown): string => String((e as { code?: unknown })?.code ?? (e as { data?: { code?: unknown } })?.data?.code ?? "");
const inTurn = (e: unknown): boolean => errCode(e) === "E_CONFLICT" && /turn|in use/i.test(String((e as Error)?.message ?? ""));

class Stopped extends Error {}

export interface SleepJobOptions {
  /** The model call for both the proposals and the save check (tests: a stub; tell them apart by `system`). Default: laneAsk. */
  ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk;
  /** What the pass did (tests, MEMEVAL). */
  onCount?: (c: SleepCount, job: JobCtx["job"]) => void;
}

/** One agent's sleep pass (the `sleep` job: for_agent = the agent, ref = the daily run). */
export async function runSleep(env: JobEnv, ctx: JobCtx, o: SleepJobOptions = {}): Promise<JobResult> {
  const agent = ctx.job.for_agent;
  const jobId = ctx.job.job_id;
  // K5: no pass over the background agent's own work
  if (!agent || agent === "background") return { status: "skipped", changes: [], error: "no sleep pass for the background agent" };
  if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
  const bus = async <R>(method: string, params: Record<string, unknown>): Promise<R> => {
    const r = await env.bus.request<R>(method, params);
    ctx.touch();
    return r;
  };
  let input: SleepInput;
  try {
    input = (await bus<SleepInput>(SLEEP_INPUT_METHOD, { agent })) ?? {};
  } catch (e) {
    if (isMissingMethod(e)) return { status: "skipped", changes: [], error: "aux-node on this machine has no sleep pass yet (memory.sleep_input)" };
    throw e;
  }
  let model: SaveCheckAsk | undefined;
  const count: SleepCount = { read: [], skipped: [], model_calls: 0, saved: 0, merged: 0, known: 0, flagged: 0, lowered: 0, stopped: false };
  const ask: SaveCheckAsk = (req) => {
    if (ctx.signal.aborted) throw new Stopped("stopped");
    count.model_calls++;
    return (model ??= (o.ask ?? laneAsk)(env, ctx))(req);
  };
  const ops: SleepUndoOp[] = [];
  const lines: string[] = [];
  const warnings: string[] = [];
  let failure: string | undefined;

  const turns = Array.isArray(input.turns) ? input.turns : [];
  const readable: SleepTurn[] = [];
  for (const t of turns) {
    const why = skipReason(t);
    if (why) count.skipped.push({ event_id: t.event_id, why });
    else readable.push(t);
  }

  /** Puts one save back (its check did not finish): what it added is closed, what it closed is restored. */
  const revert = async (unit: readonly SleepUndoOp[]): Promise<void> => {
    for (const op of [...unit].reverse()) {
      try {
        if (op.t === "item_added") await bus("memory.forget", { agent, item_id: op.item_id, reason: `stopped before its check (background change ${jobId})` });
        else if (op.t === "item_closed") await bus("memory.manage", { agent, action: "restore", ref: `item:${op.item_id}` });
      } catch {
        /* gone already */
      }
    }
  };

  /** One proposal: remember (source = its message), then D2's save check through an IO that records every close. */
  const saveOne = async (p: SleepProposal, turn: SleepTurn): Promise<void> => {
    if (ctx.signal.aborted) throw new Stopped("stopped");
    const unit: SleepUndoOp[] = [];
    const r = await bus<{ item_id: string; closed?: string }>("memory.remember", {
      agent,
      text: p.text,
      session_id: SLEEP_SESSION,
      source_event_ids: [p.from],
      ...(p.subject !== undefined && p.kind !== undefined ? { subject: p.subject, kind: p.kind } : {}),
    });
    const newId = r.item_id;
    unit.push({ t: "item_added", agent, item_id: newId });
    if (typeof r.closed === "string" && r.closed) unit.push({ t: "item_closed", agent, item_id: r.closed });
    const flagged: string[] = [];
    const io: SaveCheckIO = {
      request: async <R>(method: string, params: Record<string, unknown>): Promise<R> => {
        if (method === "memory.forget") {
          const id = String(params.item_id ?? "");
          // decision 4: never a close except a merge; a retraction is flagged for the owner, both kept
          if (/^taken back by /.test(String(params.reason ?? "")) && id !== newId) {
            try {
              await bus("memory.flag_conflict", { agent, a: id, b: newId, why: "the owner may have taken this back" });
            } catch (e) {
              if (!isMissingMethod(e)) throw e;
            }
            flagged.push(id);
            return { item_id: id } as R;
          }
          const out = await bus<R>(method, params);
          unit.push({ t: "item_closed", agent, item_id: id });
          return out;
        }
        return bus<R>(method, params);
      },
      ask,
      signal: ctx.signal,
      warn: (l) => void warnings.push(l),
    };
    let action: string;
    try {
      action = (await saveCheck(io, agent, newId)).action;
    } catch (e) {
      await revert(unit); // no half change: the save goes with its check, or not at all
      throw e;
    }
    ops.push(...unit);
    const closedOther = unit.filter((u) => u.t === "item_closed" && u.item_id !== newId).map((u) => u.item_id);
    const newClosed = unit.some((u) => u.t === "item_closed" && u.item_id === newId);
    let head: string;
    if (flagged.length) {
      count.flagged++;
      head = `flagged for the owner: ${quote(p.text, 50)} may take back ${itemRef(flagged[0]!)}; both kept`;
    } else if (newClosed) {
      count.known++;
      head = `already known: ${quote(p.text, 60)}`;
    } else if (closedOther.length) {
      count.merged++;
      head = `merged: ${quote(p.text, 50)} replaces ${closedOther.map(itemRef).join(", ")}`;
    } else if (action === "conflict") {
      count.saved++;
      head = `saved ${p.type} ${quote(p.text, 50)}; it disagrees with a stored memory, both kept`;
    } else {
      count.saved++;
      head = `saved ${p.type} ${quote(p.text, 70)}`;
    }
    lines.push(changeWithFrom(head, turn));
  };

  try {
    for (let i = 0; i < readable.length; i += SLEEP_CHUNK) {
      if (ctx.signal.aborted) throw new Stopped("stopped");
      const chunk = readable.slice(i, i + SLEEP_CHUNK);
      for (const t of chunk) count.read.push(t.event_id);
      const byId = new Map(chunk.map((t) => [t.event_id, t]));
      const raw = await ask({ system: SLEEP_SYSTEM, prompt: sleepPrompt(chunk), signal: ctx.signal });
      if (ctx.signal.aborted) throw new Stopped("stopped");
      const props = parseProposals(raw, new Set(byId.keys()));
      if (props === null) {
        warnings.push(`sleep pass: the model gave no usable answer for ${chunk.length} messages, nothing saved from them`);
        continue;
      }
      for (const p of props) await saveOne(p, byId.get(p.from)!);
    }
    // stale: lower importance, never close
    for (const s of Array.isArray(input.stale) ? input.stale : []) {
      if (ctx.signal.aborted) throw new Stopped("stopped");
      const to = Math.max(SLEEP_IMPORTANCE_FLOOR, Math.round(s.importance * SLEEP_IMPORTANCE_STEP * 100) / 100);
      if (!(to < s.importance)) continue;
      let r: { set?: boolean; from?: number };
      try {
        r = (await bus<{ set?: boolean; from?: number }>(SET_IMPORTANCE_METHOD, { agent, item_id: s.item_id, importance: to })) ?? {};
      } catch (e) {
        if (isMissingMethod(e)) {
          warnings.push("aux-node on this machine cannot lower importance yet (memory.set_importance)");
          break;
        }
        if (inTurn(e)) throw e;
        continue; // closed since it was listed
      }
      if (!r.set) continue;
      ops.push({ t: "importance", agent, item_id: s.item_id, from: typeof r.from === "number" ? r.from : s.importance, to });
      count.lowered++;
      lines.push(`lower importance ${itemRef(s.item_id)} ${quote(s.text, 60)}: not used since ${String(s.last_used).slice(0, 10)} (${s.importance} to ${to})`.slice(0, 200));
    }
  } catch (e) {
    if (e instanceof Stopped || ctx.signal.aborted) count.stopped = true;
    else failure = `${e instanceof Error ? e.message : String(e)}: tried again later`;
  } finally {
    if (ops.length) {
      const prev = readUndo(env, jobId);
      await atomicWriteJson(undoPath(env, jobId), { job_id: jobId, ops: [...(prev?.ops ?? []), ...ops] } satisfies SleepUndoRecord);
    }
  }
  o.onCount?.(count, ctx.job);
  const total = lines.length;
  const summary =
    `went over ${count.read.length} of ${turns.length} messages for ${agent}: ${count.saved} saved, ${count.merged} merged, ${count.known} already known, ` +
    `${count.flagged} flagged, ${count.lowered} lowered (to undo, say "undo background change ${jobId}")`;
  const shown = total > LINES_MAX - 1 ? [...lines.slice(0, LINES_MAX - 2), `and ${total - (LINES_MAX - 2)} more changes (all undone together)`] : lines;
  const changes = ops.length ? [summary.slice(0, 200), ...shown] : [];
  const note = warnings.length ? warnings.join("; ").slice(0, 300) : undefined;
  if (failure) return { status: "failed", changes, error: failure.slice(0, 300) };
  if (count.stopped) return { status: "failed", changes, error: "stopped" };
  return { status: "done", changes, ...(note ? { error: note } : {}) };
}

export function makeSleepJob(o: SleepJobOptions = {}): JobRunner {
  return (env, ctx) => runSleep(env, ctx, o);
}

export const runSleepJob: JobRunner = makeSleepJob();

/** "undo <job>" of a sleep job (memory_manage undo change:<job> -> owner_change). */
export const SLEEP_UNDO_RE = /^undo (sleep:\S+)$/;

/**
 * Reverses a whole sleep pass: the items it added are closed (unless the pass closed them itself), the items it merged
 * away are restored (memory.manage restore: the old text comes back as a new item, with its fact), importance goes back.
 */
export async function undoSleep(env: JobEnv, ctx: JobCtx, jobId: string): Promise<JobResult> {
  const rec = readUndo(env, jobId);
  if (!rec || rec.ops.length === 0) return { status: "done", changes: [`background change ${jobId}: nothing to put back (it changed nothing on this machine)`.slice(0, 200)] };
  if (rec.undone_at) return { status: "done", changes: [`background change ${jobId} was undone already on ${rec.undone_at.slice(0, 10)}`.slice(0, 200)] };
  const added = new Set(rec.ops.filter((o) => o.t === "item_added").map((o) => o.item_id));
  const closed = new Set(rec.ops.filter((o) => o.t === "item_closed").map((o) => o.item_id));
  let took = 0;
  let back = 0;
  let imp = 0;
  let failed = 0;
  const step = async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (ctx.signal.aborted) throw new Stopped("stopped");
    try {
      await fn();
      ctx.touch();
      return true;
    } catch (e) {
      if (inTurn(e)) throw e;
      failed++;
      return false;
    }
  };
  try {
    for (const op of rec.ops) {
      if (op.t === "item_added" && !closed.has(op.item_id) && (await step(() => env.bus.request("memory.forget", { agent: op.agent, item_id: op.item_id, reason: `undo of background change ${jobId}` })))) took++;
    }
    for (const op of rec.ops) {
      if (op.t === "item_closed" && !added.has(op.item_id) && (await step(() => env.bus.request("memory.manage", { agent: op.agent, action: "restore", ref: `item:${op.item_id}` })))) back++;
    }
    for (const op of [...rec.ops].reverse()) {
      if (op.t === "importance" && (await step(() => env.bus.request(SET_IMPORTANCE_METHOD, { agent: op.agent, item_id: op.item_id, importance: op.from })))) imp++;
    }
  } catch (e) {
    if (e instanceof Stopped) return { status: "failed", changes: [], error: "stopped" };
    return { status: "failed", changes: [], error: `${(e as Error).message}: tried again later` };
  }
  await atomicWriteJson(undoPath(env, jobId), { ...rec, undone_at: (env.now ?? (() => new Date()))().toISOString() } satisfies SleepUndoRecord);
  const line = `undid background change ${jobId}: closed ${took} new memor${took === 1 ? "y" : "ies"}, put back ${back} merged, ${imp} importance${imp === 1 ? "" : "s"} back${failed ? ` (${failed} could not be undone)` : ""}`;
  return { status: "done", changes: [line.slice(0, 200)] };
}

/** Registered in jobs.ts JOB_RUNNERS. */
export const SLEEP_RUNNERS = Object.freeze({ [SLEEP_JOB]: runSleepJob });
