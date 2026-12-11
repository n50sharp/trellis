// v1.1.2 M10 strategy lessons (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 1 and 6; CHANGELOG R185 plan M10).
// One `lesson` job per finished task (memory/src/projection.ts queueLesson: a turn_outcome with steps >= 2 or a mission task
// end, ok AND failed results; lessonAgent is the one rule):
// 1. read: that one turn (jobs.ts readTurn, history.turn through aux-node). The job re-checks it with lessonAgent, and never
//    sends a trivial, background, silent (an ok run whose reply delivered nothing: outcome.ts replyIsUndelivered, as
//    sleep.ts skipReason) or secret (K2) turn anywhere.
// 2. ask: ONE curation-lane call (save_check.ts laneAsk) with the task, its steps (ok or failed), the owner's messages during
//    it, the final answer and the result. The answer is JSON: at most LESSON_MAX lessons of one sentence each (what worked /
//    what to avoid), or none; anything else changes nothing (a warning).
// 3. save: each lesson is remembered for the agent as type lesson (the "Lesson:" mark, as sleep.ts), subject `lesson`,
//    kind = lessonKind (the goal fingerprint, then 6 hex of the lesson's own text: D1 keeps ONE open value per subject+kind,
//    so a bare goal fingerprint would let a task's second lesson close its first), source = the turn's event id (its user_msg),
//    then D2's save check (save_check.ts saveCheck): a duplicate merges, a conflict is flagged. As sleep.ts decision 4, a
//    background pass never closes an item except by such a merge: a "taken back" is flagged for the owner instead.
// bg.stop stops at once: nothing is asked after the stop, and a save whose check did not finish is taken back.
// Sources:
// - Google ReasoningBank (Apache-2.0, arXiv 2509.25140) memory extraction prompts: one prompt for a successful trajectory
//   ("think why it succeeded, then summarise the insights") and one for a failed one ("reflect why it failed, then the lessons
//   or strategies to prevent the failure"), at most a few items, no overlap, generalisable, no specific strings -> lessonPrompt,
//   shortened to plain words, at most 2, one sentence each, JSON instead of Markdown.
// - Hermes Agent v1.0 (MIT) agent/background_review.py _DO_NOT_CAPTURE_BLOCK: the one plain-words copy is review.ts
//   DO_NOT_CAPTURE, reused in the prompt (never a second copy); _LESSON_LAYER_BLOCK's pitfall shape ("a generalizable rule +
//   one clause of WHY", no ids, dates or quoted user text) -> the "rule with a short why" line.
// - Kheira background/jobs/sleep.ts (the save + check + take-back unit, changeWithFrom, the "Lesson:" mark),
//   background/save_check.ts (saveCheck, laneAsk, parseDecision's fence strip + strict JSON), aux-sdk/src/fingerprint.ts
//   (hash12, normaliseErrorText: the goal fingerprint), jobs.ts readTurn / outcomeOf / digestFromEvents (the turn read back).
// R189: helpers have no token or money cap.
import type { LedgerEvent } from "@trellis/aux-sdk";
import { hash12, normaliseErrorText } from "../../../../aux-sdk/src/fingerprint.ts";
import { redactSensitiveText } from "../../../../aux-sdk/src/redact.ts";
import { itemRef } from "../../../../mission/src/memory/refs.ts";
import { lessonAgent } from "../../../../memory/src/projection.ts";
import { normaliseText } from "../../../../memory/src/text.ts";
import { replyIsUndelivered } from "../../outcome.ts";
import { DO_NOT_CAPTURE } from "../../review.ts";
import { digestFromEvents, outcomeOf, readTurn, type JobCtx, type JobEnv, type JobResult, type JobRunner } from "../jobs.ts";
import { laneAsk, saveCheck, type SaveCheckAsk, type SaveCheckIO } from "../save_check.ts";
import { isMissingMethod } from "./failure_notes.ts";
import { changeWithFrom } from "./sleep.ts";

export const LESSON_JOB = "lesson";
/** At most this many lessons per task (design risk "lesson noise"). */
export const LESSON_MAX = 2;
export const LESSON_SUBJECT = "lesson";
/** The session the lesson's remember names (the Memory page shows the source message, not this). */
export const LESSON_SESSION = "background-lesson";
/** One sentence: shorter is not a lesson, longer is not one sentence. */
export const LESSON_MIN_CHARS = 8;
export const LESSON_MAX_CHARS = 300;
/**
 * A task older than this teaches nothing new now (aux-node background.ts REVIEW_MAX_AGE_MS, the same 7 days for reviews): the
 * job is skipped before any model call, so a node.db rebuild that queues every old turn again costs no model calls.
 */
export const LESSON_MAX_AGE_MS = 7 * 24 * 3_600_000;

export const LESSON_SYSTEM =
  "You help an assistant learn from its own finished tasks. You read one task and write at most two short lessons for similar tasks later. " +
  "Answer with one JSON object only, no other text.";

/** What the prompt shows of one task. */
export interface LessonInput {
  goal: string;
  /** The turn_outcome result: done, failed or capped. */
  result: string;
  tools: Array<{ name: string; ok: boolean }>;
  steers: string[];
  reply: string;
}

/** What one job did (tests, MEMEVAL). */
export interface LessonCount {
  model_calls: number;
  saved: number;
  merged: number;
  known: number;
  flagged: number;
  stopped: boolean;
}

const ok = (result: string): boolean => result === "done";

/** The goal fingerprint: aux-sdk hash12 over the goal as normaliseErrorText sees it (masked, ids / numbers / quotes -> #). */
export function goalFingerprint(goal: string): string {
  return hash12(normaliseErrorText(goal));
}

/** The lesson's D1 kind: `<goal fingerprint>:<6 hex of the lesson text>` (one open value per lesson, grouped by goal). */
export function lessonKind(goal: string, text: string): string {
  return `${goalFingerprint(goal)}:${hash12(normaliseText(text.replace(/^lesson:\s*/i, ""))).slice(0, 6)}`;
}

const mask = (s: string): string => redactSensitiveText(s).replace(/\s+/g, " ").trim();

/** The lesson prompt (ReasoningBank's two extraction prompts in plain words; Hermes do-not-capture block via review.ts). */
export function lessonPrompt(t: LessonInput): string {
  const good = ok(t.result);
  return [
    good
      ? "The assistant finished the task below and it worked. First think about why it worked, then write what worked as a lesson for similar tasks later."
      : `The assistant tried the task below and it failed${t.result === "capped" ? " (it ran out of steps)" : ""}. First think about why it failed, then write what to avoid, or what to do instead, as a lesson for similar tasks later.`,
    `- At most ${LESSON_MAX} lessons, each ONE sentence in plain words: what worked, or what to avoid.`,
    "- Write each as a rule with a short why, for example: Check the drive is mounted before an upload: an unmounted drive fails only at the end.",
    "- A lesson must help with similar tasks later: no names of this one file, no one-off values, no ids, dates or quoted owner words. No two lessons that say the same.",
    "- Most tasks teach nothing new; then answer with an empty list.",
    "- Never put secrets, passwords or tokens in a lesson.",
    DO_NOT_CAPTURE,
    "A failed task may still teach what to avoid; that is not a claim that a tool does not work.",
    "",
    `Task: ${mask(t.goal).slice(0, 1500)}`,
    `Result: ${good ? "it worked" : "it failed"}`,
    "Steps:",
    ...(t.tools.length ? t.tools.slice(0, 40).map((s, i) => `${i + 1}. ${s.name} ${s.ok ? "ok" : "failed"}`) : ["(none)"]),
    ...(t.steers.length ? ["The owner's messages during the task:", ...t.steers.slice(0, 10).map((s) => `- ${mask(s).slice(0, 300)}`)] : []),
    `Final answer: ${mask(t.reply).slice(0, 1500) || "(none)"}`,
    "",
    'Answer only with JSON: {"lessons": [{"text": "<one sentence>"}]}',
  ].join("\n");
}

/**
 * The model's lessons, validated (save_check.ts parseDecision's rule: strip a ``` fence, strict JSON). A list of strings, of
 * {text}, or {lessons: [...]}; each one sentence (LESSON_MIN_CHARS..LESSON_MAX_CHARS, spaces folded), no repeats, at most
 * LESSON_MAX. null = not a usable answer at all.
 */
export function parseLessons(raw: string): string[] | null {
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
  const list = Array.isArray(v) ? v : v && typeof v === "object" && Array.isArray((v as { lessons?: unknown }).lessons) ? (v as { lessons: unknown[] }).lessons : null;
  if (list === null) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    if (out.length >= LESSON_MAX) break;
    const s = typeof x === "string" ? x : x && typeof x === "object" && typeof (x as { text?: unknown }).text === "string" ? (x as { text: string }).text : null;
    if (s === null) continue;
    const t = s.replace(/\s+/g, " ").trim().replace(/^lesson:\s*/i, "");
    if (t.length < LESSON_MIN_CHARS || t.length > LESSON_MAX_CHARS) continue;
    const norm = normaliseText(t);
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(t);
  }
  return out;
}

function quote(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return `"${t.length > max ? `${t.slice(0, max - 1)}…` : t}"`;
}

function payloadOf(ev: LedgerEvent | undefined): Record<string, unknown> {
  return ev?.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload) ? (ev.payload as Record<string, unknown>) : {};
}

class Stopped extends Error {}

type Op = { t: "item_added" | "item_closed"; item_id: string };

export interface LessonJobOptions {
  /** The model call for the lessons and the save check (tests: a stub; tell them apart by `system`). Default: laneAsk. */
  ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk;
  /** What the job did (tests, MEMEVAL). */
  onCount?: (c: LessonCount, job: JobCtx["job"]) => void;
}

/** One finished task's lesson job (for_agent = the agent, ref = the turn id). */
export async function runLesson(env: JobEnv, ctx: JobCtx, o: LessonJobOptions = {}): Promise<JobResult> {
  const agent = ctx.job.for_agent;
  const turnId = ctx.job.ref.trim();
  // K5: no lesson from the background agent's own work
  if (!agent || agent === "background" || !turnId) return { status: "skipped", changes: [], error: "no lesson for the background agent" };
  if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
  const count: LessonCount = { model_calls: 0, saved: 0, merged: 0, known: 0, flagged: 0, stopped: false };
  const done = (r: JobResult): JobResult => (o.onCount?.(count, ctx.job), r);
  const bus = async <R>(method: string, params: Record<string, unknown>): Promise<R> => {
    const r = await env.bus.request<R>(method, params);
    ctx.touch();
    return r;
  };

  const turn = await readTurn(env, ctx, agent, turnId);
  const outcome = outcomeOf(turn.events);
  if (!outcome) return done({ status: "skipped", changes: [], error: "the turn has no outcome record" });
  const outcomeEv = turn.events.find((e) => e.kind === "turn_outcome" && payloadOf(e).update !== true);
  const ageMs = (env.now ?? (() => new Date()))().getTime() - Date.parse(outcomeEv?.ts ?? "");
  if (ageMs > LESSON_MAX_AGE_MS) return done({ status: "skipped", changes: [], error: "the task is older than 7 days" });
  if (lessonAgent(outcome as unknown as Record<string, unknown>, agent) === null) return done({ status: "skipped", changes: [], error: "not a finished task (trivial, stopped or asked)" });
  const userMsg = turn.events.find((e) => e.kind === "user_msg");
  if (turn.events.some((e) => e.kind === "user_msg" && e.sensitivity === "secret")) return done({ status: "skipped", changes: [], error: "secret turn: never sent to a model" });
  const digest = digestFromEvents(turn.events, outcome);
  if (ok(outcome.result) && replyIsUndelivered(digest.assistantText)) return done({ status: "skipped", changes: [], error: "silent run (the reply delivered nothing)" });
  const fromId = userMsg?.event_id ?? outcomeEv?.event_id;
  if (!fromId) return done({ status: "skipped", changes: [], error: "the turn has no event to name as the source" });
  const goal = outcome.goal || digest.userText;
  const source = { event_id: fromId, text: digest.userText || outcome.goal };
  const label = ok(outcome.result) ? "done" : "failed";

  let model: SaveCheckAsk | undefined;
  const ask: SaveCheckAsk = (req) => {
    if (ctx.signal.aborted) throw new Stopped("stopped");
    count.model_calls++;
    return (model ??= (o.ask ?? laneAsk)(env, ctx))(req);
  };
  const lines: string[] = [];
  const warnings: string[] = [];

  /** Puts one save back (its check did not finish): what it added is closed, what it closed is restored. */
  const revert = async (unit: readonly Op[]): Promise<void> => {
    for (const op of [...unit].reverse()) {
      try {
        if (op.t === "item_added") await bus("memory.forget", { agent, item_id: op.item_id, reason: `stopped before its check (background change ${ctx.job.job_id})` });
        else await bus("memory.manage", { agent, action: "restore", ref: `item:${op.item_id}` });
      } catch {
        /* gone already */
      }
    }
  };

  /** One lesson: remember (source = the turn's event), then D2's save check through an IO that records every close. */
  const saveOne = async (lesson: string): Promise<void> => {
    if (ctx.signal.aborted) throw new Stopped("stopped");
    const text = `Lesson: ${lesson}`;
    const unit: Op[] = [];
    const r = await bus<{ item_id: string; closed?: string }>("memory.remember", {
      agent,
      text,
      session_id: LESSON_SESSION,
      source_event_ids: [fromId],
      subject: LESSON_SUBJECT,
      kind: lessonKind(goal, lesson),
    });
    const newId = r.item_id;
    unit.push({ t: "item_added", item_id: newId });
    if (typeof r.closed === "string" && r.closed) unit.push({ t: "item_closed", item_id: r.closed });
    const flagged: string[] = [];
    const io: SaveCheckIO = {
      request: async <R>(method: string, params: Record<string, unknown>): Promise<R> => {
        if (method === "memory.forget") {
          const id = String(params.item_id ?? "");
          // sleep.ts decision 4: never a close except a merge; a retraction is flagged for the owner, both kept
          if (/^taken back by /.test(String(params.reason ?? "")) && id !== newId) {
            try {
              await bus("memory.flag_conflict", { agent, a: id, b: newId, why: "this lesson may take the other back" });
            } catch (e) {
              if (!isMissingMethod(e)) throw e;
            }
            flagged.push(id);
            return { item_id: id } as R;
          }
          const out = await bus<R>(method, params);
          unit.push({ t: "item_closed", item_id: id });
          return out;
        }
        // a lesson keeps its own fact key (subject lesson); a key the check invents for it is not set
        if (method === "memory.set_fact" && params.subject !== LESSON_SUBJECT) return {} as R;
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
    const closedOther = unit.filter((u) => u.t === "item_closed" && u.item_id !== newId).map((u) => u.item_id);
    const newClosed = unit.some((u) => u.t === "item_closed" && u.item_id === newId);
    let head: string;
    if (flagged.length) {
      count.flagged++;
      head = `flagged for the owner: lesson ${quote(lesson, 50)} may take back ${itemRef(flagged[0]!)}; both kept`;
    } else if (newClosed) {
      count.known++;
      head = `already known: lesson ${quote(lesson, 60)}`;
    } else if (closedOther.length) {
      count.merged++;
      head = `merged: lesson ${quote(lesson, 50)} replaces ${closedOther.map(itemRef).join(", ")}`;
    } else {
      count.saved++;
      head = `saved lesson ${quote(lesson, 70)} (${label} task)${action === "conflict" ? "; it disagrees with a stored memory, both kept" : ""}`;
    }
    lines.push(changeWithFrom(head, source));
  };

  let failure: string | undefined;
  try {
    if (ctx.signal.aborted) throw new Stopped("stopped");
    const tools = digest.tools.map((t) => ({ name: t.name, ok: t.ok }));
    const raw = await ask({ system: LESSON_SYSTEM, prompt: lessonPrompt({ goal: digest.userText || goal, result: outcome.result, tools, steers: digest.steers, reply: digest.assistantText }), signal: ctx.signal });
    if (ctx.signal.aborted) throw new Stopped("stopped");
    const lessons = parseLessons(raw);
    if (lessons === null) warnings.push(`lessons of turn ${turnId}: the model gave no usable answer, nothing changed`);
    for (const l of lessons ?? []) await saveOne(l);
  } catch (e) {
    if (e instanceof Stopped || ctx.signal.aborted) count.stopped = true;
    else failure = `${e instanceof Error ? e.message : String(e)}: tried again later`;
  }
  const note = warnings.length ? warnings.join("; ").slice(0, 300) : undefined;
  if (failure) return done({ status: "failed", changes: lines, error: failure.slice(0, 300) });
  if (count.stopped) return done({ status: "failed", changes: lines, error: "stopped" });
  return done({ status: "done", changes: lines, ...(note ? { error: note } : {}) });
}

export function makeLessonJob(o: LessonJobOptions = {}): JobRunner {
  return (env, ctx) => runLesson(env, ctx, o);
}

/**
 * The default `lesson` job (registered in jobs.ts JOB_RUNNERS). A function declaration on purpose: jobs.ts and this file
 * import each other, and a declaration is ready before either module's body runs (a const would not be).
 */
export function runLessonJob(env: JobEnv, ctx: JobCtx): Promise<JobResult> {
  return runLesson(env, ctx);
}
