// v1.1.0 C18 (docs/78-v110-design.md 6.1, 6.2, 6.4): what each background job kind does. The background runtime
// (runtime.ts) hands each job here with an abort signal; every write for another agent goes through aux-node bus methods
// that take `agent` (aux-node memory.ts: memory.remember, notes.write, capsule.append, outcome.update; reads:
// history.turn, capsule.list), so the background agent never opens another agent's home or ledger.
// Sources:
// - Kheira review.ts runReview / buildReviewPrompt (unchanged; the digest is rebuilt from the turn's ledger events, the
//   tools are the same memory / notes / skills tools the in-agent review used: loop.ts runReviewFor).
// - Kheira outcome.ts ownerSignalUpdate (C4) for outcome_signal; skills/src/curator.ts runCuratorIfDue (C5) for curator;
//   SkillStore.recordUse (C5) for usage_fold; SkillStore.migrateFormat (C3) for migrate_skill_format.
// - background/handover_job.ts runHandoverJob (the body of loop.ts handleHandover) for handover.
// - Hermes agent/background_review.py _DO_NOT_CAPTURE_BLOCK (MIT): what not to save, shortened to plain words.
// - Hermes agent/curator.py is_paused (a pause switch: here the file `.curator-paused` in the skills folder).
// - v1.1.0 C9 owner_change: the C14 runHealthRollbackJob shape (in-use answer from aux-node, a soft fail to retry later);
//   aux-node memory.ts ownerChange does the in-use re-check and the write (design 6.4).
// - v1.1.1 D2 (research/v1.1-memory-skills/05-v1.1.1-design.md D2): the save_check job kind (save_check.ts); the review job's
//   own remember tool runs the same saveCheck on the item it saved (its writes carry by = background, so the projection
//   queues no save_check job for them).
// - v1.1.1 D3 (05-v1.1.1-design.md D3): the nightly `sleep` job kind (jobs/sleep.ts); "undo sleep:<run>:<agent>" reverses a
//   whole pass (the failure_notes undo route).
// - v1.1.2 M10 (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 1 and 6): the `lesson` job kind (jobs/lessons.ts),
//   one per finished task (memory/src/projection.ts queueLesson); it reads its turn with readTurn (exported for it).
// - v1.1.2 M11 (06-v1.1.2-design.md decisions 3 and 6): the daily `workflow` job kind (jobs/workflow.ts): a candidate skill
//   from two ok runs with the same steps (bg.next hands it job.input.runs), T1 gate first, created_by workflow.
// - v1.1.2 M12 (06-v1.1.2-design.md decision 5): the daily `share` job kind (jobs/share.ts): the privacy check of lessons
//   (bg.next hands it job.input = {lessons, private}) and the fleet share mark of kept workflow skills.
import fs from "node:fs";
import path from "node:path";
import type { LedgerEvent } from "@trellis/aux-sdk";
import { toToolDeclaration, type Message } from "@earendil-works/pi-ai";
import { Notes, runCuratorIfDue, skillTools, type SkillStore } from "@trellis/skills";
import { createDefaultRegistry, type ToolContext, type ToolSpec } from "@trellis/tools";
import { busTools, type BusCaller } from "../bus-tools.ts";
import { makeLaneChat, makeLaneSummarize, type LaneChatFn } from "../lane.ts";
import { ownerSignalUpdate } from "../outcome.ts";
import type { ResolvedProfile } from "../profile.ts";
import { DO_NOT_CAPTURE, REVIEW_TOOL_NAMES, reviewReason, runReview, type ReviewTool, type TurnDigest } from "../review.ts";
import type { TurnOutcomePayload } from "../../../aux-sdk/src/types.ts";
import type { CatalogModel } from "../types.ts";
import type { UsageEventPayload } from "../usage.ts";
import { capsulesOf, runHandoverJob } from "./handover_job.ts";
import { MIGRATE_PROFILE_RUNNERS } from "./jobs/migrate_profile.ts";
import { HEALTH_ROLLBACK_RUNNERS, runHealthRollbackJob } from "./jobs/health_rollback.ts";
import { SKILL_HEALTH_RUNNERS } from "./jobs/skill_health.ts";
import { FAILURE_NOTES_RUNNERS, FAILURE_NOTES_UNDO_RE, undoFailureNotes } from "./jobs/failure_notes.ts";
import { SAVE_CHECK_RUNNERS, saveCheck, saveCheckIO, type SaveCheckAsk } from "./save_check.ts";
import { SLEEP_RUNNERS, SLEEP_UNDO_RE, undoSleep } from "./jobs/sleep.ts";
// jobs/lessons.ts imports readTurn / outcomeOf / digestFromEvents from here: runLessonJob is a function declaration, so it is
// ready for JOB_RUNNERS below whichever of the two files is loaded first.
import { runLessonJob } from "./jobs/lessons.ts";
// jobs/workflow.ts imports readTurn / outcomeOf / digestFromEvents from here too (runWorkflowJob: a function declaration).
import { runWorkflowJob } from "./jobs/workflow.ts";
import { SHARE_RUNNERS } from "./jobs/share.ts";

/** A job as bg.next hands it out (aux-node background.ts BgHandedJob). */
export interface BgJob {
  job_id: string;
  kind: string;
  for_agent?: string;
  ref: string;
  attempt: number;
  /** What earlier tries of this job already wrote (a stopped or failed try's changes). */
  earlier_changes?: string[];
  /** v1.1.2 M11/M12: what only node.db knows, handed out with the job (workflow: {runs}; share: {lessons, private}; aux-node background.ts). */
  input?: unknown;
}

export interface JobEnv {
  /** The bus to this node's aux-node. */
  bus: BusCaller;
  coreEndpoint: string;
  catalog: readonly CatalogModel[];
  profile: ResolvedProfile;
  /** The background agent's own skills folder (a copy of the node's shared skills). */
  skills: SkillStore;
  home: string;
  workspace: string;
  now?: () => Date;
}

export interface JobCtx {
  job: BgJob;
  signal: AbortSignal;
  /** Records one model call's usage (lane + job_id) and counts it for bg.done. */
  usage(u: UsageEventPayload | (Omit<UsageEventPayload, "lane"> & { lane: string })): Promise<void>;
  /** Marks progress for the watchdog (a tool run or a bus answer). */
  touch(): void;
}

export interface JobResult {
  status: "done" | "failed" | "skipped";
  changes: string[];
  error?: string;
}

export type JobRunner = (env: JobEnv, ctx: JobCtx) => Promise<JobResult>;

// --- the turn, read back from the ledger through aux-node ---

interface TurnRead {
  events: LedgerEvent[];
  next_user_text?: string;
}

function payloadOf(ev: LedgerEvent): Record<string, unknown> {
  return ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload) ? (ev.payload as Record<string, unknown>) : {};
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: string; text: string } => !!b && typeof b === "object" && (b as { type?: unknown }).type === "text")
    .map((b) => (typeof b.text === "string" ? b.text : ""))
    .join("");
}

/** The first turn_outcome of the turn (not the late update). */
export function outcomeOf(events: readonly LedgerEvent[]): TurnOutcomePayload | undefined {
  const ev = events.find((e) => e.kind === "turn_outcome" && payloadOf(e).update !== true);
  return ev ? (payloadOf(ev) as unknown as TurnOutcomePayload) : undefined;
}

/**
 * The review digest rebuilt from the turn's ledger events (design 6.1): the owner's text, the tools in the order they
 * ended (ok or not), the owner's messages during the turn, the final answer (progress lines left out), the result.
 */
export function digestFromEvents(events: readonly LedgerEvent[], outcome?: TurnOutcomePayload): TurnDigest {
  const names = new Map<string, string>();
  const tools: TurnDigest["tools"] = [];
  const steers: string[] = [];
  let userText = "";
  let assistantText = "";
  for (const ev of events) {
    const p = payloadOf(ev);
    if (ev.kind === "user_msg" && userText === "") userText = textOf(p.content) || (typeof p.text === "string" ? p.text : "");
    else if (ev.kind === "tool_call" && typeof p.tool_call_id === "string") names.set(p.tool_call_id, typeof p.tool === "string" ? p.tool : "tool");
    else if (ev.kind === "tool_result" && typeof p.tool_call_id === "string") tools.push({ name: names.get(p.tool_call_id) ?? "tool", ok: p.ok !== false, args: "" });
    else if (ev.kind === "steer" && typeof p.text === "string") steers.push(p.text);
    else if (ev.kind === "assistant_msg" && p.progress !== true) {
      const t = textOf(p.content);
      if (t) assistantText = t;
    }
  }
  const result = outcome?.result;
  const stopReason = result === "error" ? "error" : result === "cancelled" ? "cancelled" : (result ?? "end");
  return { userText, assistantText, tools, steers, stopReason };
}

/** One turn of `agent` read back from its ledger through aux-node (history.turn); review, usage_fold and lesson jobs use it. */
export async function readTurn(env: JobEnv, ctx: JobCtx, agent: string, turnId: string): Promise<TurnRead> {
  const r = await env.bus.request<TurnRead>("history.turn", { agent, turn_id: turnId });
  ctx.touch();
  return { events: Array.isArray(r?.events) ? r.events : [], ...(typeof r?.next_user_text === "string" ? { next_user_text: r.next_user_text } : {}) };
}

// --- review ---

/** Hermes background_review.py _DO_NOT_CAPTURE_BLOCK, in plain words (one copy, in review.ts; C15 added the skill-failure line). */
export const DO_NOT_SAVE = DO_NOT_CAPTURE;

/** The line a repeated review gets: what its earlier tries already saved (design 6.3 "Resume later"). */
export function alreadySavedLine(earlier: readonly string[]): string {
  return `Already saved by an earlier try of this review, do not repeat: ${earlier.join("; ")}.`;
}

/** The chat with extra lines after the review prompt (review.ts stays unchanged): what not to save, what is already saved. */
export function withPromptTail(chat: LaneChatFn, tail: string): LaneChatFn {
  return (req) => {
    const [first, ...rest] = req.messages;
    if (!first || first.role !== "user" || !tail) return chat(req);
    const content = Array.isArray(first.content) ? first.content : [{ type: "text" as const, text: String(first.content) }];
    const head: Message = { ...first, content: [...content, { type: "text", text: `\n\n${tail}` }] } as Message;
    return chat({ ...req, messages: [head, ...rest] });
  };
}

/** One saved write as a plain line (what a repeated try is told not to repeat): the fact, the note, the skill. */
export function changeLine(tool: string, args: Record<string, unknown>): string | null {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (tool === "remember") return `saved fact "${s(args.text)}"`;
  if (tool === "notes") return `${s(args.action) || "changed"} ${s(args.file) || "memory"} note "${s(args.text) || s(args.old_text)}"`;
  if (tool === "skill_manage" && ["create", "patch", "write_file"].includes(s(args.action))) return `skill ${s(args.action)} ${s(args.name)}`;
  return null;
}

/**
 * D2: the save check of an item the review just saved (the same saveCheck as the save_check job). Lines are added only when
 * the check changed something (the "saved fact" line already says the item was added); a check that cannot run (an older
 * aux-node, a failed write) leaves the save as it is: it never fails the review.
 */
export async function checkReviewSave(env: JobEnv, ctx: JobCtx, agent: string, itemId: string, saved: string[], ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk): Promise<void> {
  try {
    const r = await saveCheck(saveCheckIO(env, ctx, ask), agent, itemId);
    if (r.action !== "add" && r.action !== "skipped") saved.push(...r.lines);
  } catch {
    /* the item stays saved as the review wrote it */
  }
}

/** The memory / notes / skills tools of the review, acting for `agent` through aux-node; each saved write is added to `saved`. Exported for tests. */
export async function reviewTools(env: JobEnv, ctx: JobCtx, agent: string, sessionId: string, turnId: string, userMsgId: string | undefined, saved: string[], ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk): Promise<Map<string, ReviewTool>> {
  const forAgent: BusCaller = {
    request: async (method, params) => {
      const p = params && typeof params === "object" ? { ...(params as Record<string, unknown>), agent } : { agent };
      const r = await env.bus.request(method, p);
      ctx.touch();
      return r as never;
    },
  };
  const notesSpec = new Notes({ home: env.home, append: async () => undefined }).tool();
  const notesForAgent: ToolSpec = {
    ...notesSpec,
    async run(a) {
      const r = await forAgent.request<{ text?: string }>("notes.write", a);
      return { text: r?.text ?? "saved" };
    },
  };
  const registry = createDefaultRegistry();
  for (const t of [...busTools({ bus: forAgent, currentUserMsgId: () => userMsgId }), notesForAgent, ...skillTools(env.skills)]) registry.register(t);
  const toolCtx: ToolContext = { agentId: "background", sessionId, turnId, workspace: env.workspace, home: env.home };
  const raw = await registry.toAgentTools(toolCtx, ["memory", "notes", "skills"]);
  const tools = new Map<string, ReviewTool>();
  let n = 0;
  for (const t of raw) {
    if (!(REVIEW_TOOL_NAMES as readonly string[]).includes(t.name)) continue;
    tools.set(t.name, {
      declaration: toToolDeclaration(t) as never,
      run: async (args, signal) => {
        const r = (await t.execute(`bg-review-${n++}`, args, signal)) as { content: Array<{ type: string; text?: string }>; isError?: boolean; details?: unknown };
        ctx.touch();
        const line = r.isError === true ? null : changeLine(t.name, args);
        if (line) saved.push(line.slice(0, 200));
        // D2: the review's own remember goes through the save check too. The registry (tools/src/registry.ts capResult)
        // wraps a tool's own details as {tool, isError, data}: remember's {item_id} is under details.data.
        const itemId = (r.details as { data?: { item_id?: unknown } } | undefined)?.data?.item_id;
        if (t.name === "remember" && r.isError !== true && typeof itemId === "string" && itemId) await checkReviewSave(env, ctx, agent, itemId, saved, ask);
        return { text: r.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n"), isError: r.isError === true };
      },
    });
  }
  return tools;
}

export interface ReviewJobOptions {
  /** The review's chat (tests: a stub). Default: the curation lane (makeLaneChat). */
  chat?: (env: JobEnv, ctx: JobCtx) => LaneChatFn;
  /** The save check's model call (tests: a stub). Default: one curation-lane call. */
  ask?: (env: JobEnv, ctx: JobCtx) => SaveCheckAsk;
}

export function makeReviewJob(o: ReviewJobOptions = {}): JobRunner {
  return (env, ctx) => reviewJob(env, ctx, o);
}

const reviewJob = async (env: JobEnv, ctx: JobCtx, o: ReviewJobOptions): Promise<JobResult> => {
  const agent = ctx.job.for_agent;
  // K5: no review of the background agent's own work (reviewOf never sets review for it; a job for it is skipped)
  if (!agent || agent === "background") return { status: "skipped", changes: [], error: "no review for the background agent" };
  const turn = await readTurn(env, ctx, agent, ctx.job.ref);
  const outcome = outcomeOf(turn.events);
  const digest = digestFromEvents(turn.events, outcome);
  const reason = outcome?.review ?? reviewReason(digest);
  if (!outcome || !reason) return { status: "skipped", changes: [], error: "nothing in this turn asks for a review" };
  const userMsg = turn.events.find((e) => e.kind === "user_msg");
  const saved: string[] = [];
  const tools = await reviewTools(env, ctx, agent, outcome.session_id, outcome.turn_id, userMsg?.event_id, saved, o.ask);
  const earlier = ctx.job.earlier_changes ?? [];
  const chat = withPromptTail(
    o.chat ? o.chat(env, ctx) : makeLaneChat({ lane: "curation", config: env.profile.lanes.curation, catalog: env.catalog, coreEndpoint: env.coreEndpoint, onUsage: (u) => ctx.usage(u) }),
    [DO_NOT_SAVE, ...(earlier.length ? [alreadySavedLine(earlier)] : [])].join("\n"),
  );
  const r = await runReview({ chat, tools, digest, reason, signal: ctx.signal });
  if (r.error) return { status: "failed", changes: saved, error: r.error };
  return { status: "done", changes: saved };
};

export const runReviewJob: JobRunner = makeReviewJob();

// --- outcome_signal ---

export const runOutcomeSignalJob: JobRunner = async (env, ctx) => {
  const agent = ctx.job.for_agent;
  if (!agent) return { status: "skipped", changes: [], error: "no agent" };
  const turn = await readTurn(env, ctx, agent, ctx.job.ref);
  const prev = outcomeOf(turn.events);
  if (!prev) return { status: "skipped", changes: [], error: "the turn has no outcome record" };
  if (turn.events.some((e) => e.kind === "turn_outcome" && payloadOf(e).update === true)) return { status: "done", changes: [] };
  if (turn.next_user_text === undefined) return { status: "skipped", changes: [], error: "no later owner message yet" };
  const upd = ownerSignalUpdate(prev, turn.next_user_text);
  if (!upd) return { status: "done", changes: [] };
  await env.bus.request("outcome.update", { agent, payload: upd });
  ctx.touch();
  return { status: "done", changes: [`owner_signal ${upd.owner_signal} for ${agent}'s turn ${prev.turn_id}`] };
};

// --- curator (one daily run per machine) ---

export const CURATOR_PAUSE_FILE = ".curator-paused";

export const runCuratorJob: JobRunner = async (env, ctx) => {
  if (fs.existsSync(path.join(env.skills.dir, CURATOR_PAUSE_FILE))) return { status: "skipped", changes: [], error: "the curator is paused" };
  const rep = await runCuratorIfDue(env.skills, env.now ? { now: env.now } : {});
  ctx.touch();
  if (!rep) return { status: "skipped", changes: [], error: "already ran today" };
  return { status: "done", changes: rep.actions.filter((a) => a.kind !== "skipped").map((a) => `${a.kind} ${a.skill}: ${a.detail}`.slice(0, 200)) };
};

// --- handover (one per agent and level) ---

export const runHandoverJobKind: JobRunner = async (env, ctx) => {
  const agent = ctx.job.for_agent;
  const level = ctx.job.ref;
  if (!agent || (level !== "day" && level !== "week" && level !== "session")) return { status: "skipped", changes: [], error: "bad handover job" };
  const list = await env.bus.request<{ events?: LedgerEvent[] }>("capsule.list", { agent });
  ctx.touch();
  const summarize = makeLaneSummarize({ lane: "compaction", config: env.profile.lanes.compaction, catalog: env.catalog, coreEndpoint: env.coreEndpoint, onUsage: (u) => ctx.usage(u) });
  const res = await runHandoverJob(level, {
    capsules: capsulesOf(list?.events ?? []),
    untilMs: (env.now ?? (() => new Date()))().getTime(),
    summarize: (prompt, o) => summarize(prompt, { ...o, signal: ctx.signal }),
    append: async (events) => {
      await env.bus.request("capsule.append", { agent, events });
      ctx.touch();
    },
    model: env.profile.lanes.compaction.model,
  });
  if (res.capsule_id) return { status: "done", changes: [`${level} capsule ${res.capsule_id} for ${agent}`] };
  return { status: "done", changes: [], ...(res.skipped ? { error: res.skipped } : {}) };
};

// --- usage_fold (skills_used of a turn -> the usage record, C5) ---

export const runUsageFoldJob: JobRunner = async (env, ctx) => {
  const agent = ctx.job.for_agent;
  if (!agent) return { status: "skipped", changes: [], error: "no agent" };
  const out = outcomeOf((await readTurn(env, ctx, agent, ctx.job.ref)).events);
  const used = Array.isArray(out?.skills_used) ? out.skills_used.filter((s): s is string => typeof s === "string") : [];
  for (const name of used) await env.skills.recordUse(name);
  return { status: "done", changes: used.map((s) => `use of ${s}`) };
};

// --- migrate_skill_format (C3, per skill, only when not in use) ---

export const runMigrateSkillFormatJob: JobRunner = async (env, ctx) => {
  const changes: string[] = [];
  let waiting = 0;
  for (const s of await env.skills.list()) {
    if (ctx.signal.aborted) break;
    const inUse = await env.bus.request<{ in_use?: boolean }>("skill.in_use", { skill: s.name }).catch(() => ({ in_use: true }));
    ctx.touch();
    if (inUse?.in_use) {
      waiting++;
      continue;
    }
    const r = await env.skills.migrateFormat(s.name);
    if (r && r.moved.length) changes.push(`${s.name}: front matter moved (${r.moved.join(", ")})`);
  }
  // a skill in use waits: the job fails softly and is tried again later (only the rest were migrated now)
  if (waiting > 0) return { status: "failed", changes, error: `${waiting} skill(s) in use: tried again later` };
  return { status: "done", changes };
};

// --- owner_change (v1.1.0 C9, design 6.4 / 6.5: a risky change the owner asked for in chat) ---

/** What aux-node answers for memory.owner_change (aux-node memory.ts MemoryService.ownerChange). */
export interface OwnerChangeAnswer {
  status: "applied" | "waiting" | "needs_attention" | "skipped";
  line?: string;
}

export const OWNER_CHANGE_METHOD = "memory.owner_change";
/** How long one try waits for the skill to be free before it gives the slot back (asked again every OWNER_CHANGE_POLL_MS). */
export const OWNER_CHANGE_WAIT_MS = 30_000;
export const OWNER_CHANGE_POLL_MS = 1_000;

/**
 * Runs a queued owner change (bg_job {kind: owner_change, for_agent, ref}). ref: "skill:<name> restore|retire|repair|relearn|
 * rollback" or "undo <job_id>". aux-node checks "in use" right before it writes (design 6.4); a skill in use is asked again
 * every second for up to 30 s, then the job fails softly and the queue tries it at the next idle time (C14's pattern).
 * A rollback is the C14 health_rollback job (learn.health_rollback). Nothing here reaches the chat: the change is listed under
 * "Changes made in the background".
 */
export const runOwnerChangeJob: JobRunner = async (env, ctx) => {
  const agent = ctx.job.for_agent;
  const ref = ctx.job.ref.trim();
  if (!agent || !ref) return { status: "skipped", changes: [], error: "no agent or nothing asked" };
  const rb = /^skill:(\S+) rollback$/.exec(ref);
  if (rb) return runHealthRollbackJob(env, { ...ctx, job: { ...ctx.job, ref: rb[1]! } });
  // v1.1.0 C15: "undo background change failure_notes:<run>" puts the closed failure notes back (failure_notes.ts)
  const un = FAILURE_NOTES_UNDO_RE.exec(ref);
  if (un) return undoFailureNotes(env, ctx, un[1]!);
  // v1.1.1 D3: "undo background change sleep:<run>:<agent>" reverses the whole sleep pass (jobs/sleep.ts)
  const us = SLEEP_UNDO_RE.exec(ref);
  if (us) return undoSleep(env, ctx, us[1]!);
  const until = Date.now() + OWNER_CHANGE_WAIT_MS;
  for (;;) {
    if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
    const r = await env.bus.request<OwnerChangeAnswer>(OWNER_CHANGE_METHOD, { agent, ref, job_id: ctx.job.job_id });
    ctx.touch();
    const line = (r?.line ?? ref).slice(0, 200);
    if (r?.status === "applied" || r?.status === "needs_attention") return { status: "done", changes: [line] };
    if (r?.status === "skipped") return { status: "skipped", changes: [], error: line };
    if (r?.status !== "waiting") return { status: "failed", changes: [], error: "aux-node gave no answer for the owner change" };
    if (Date.now() + OWNER_CHANGE_POLL_MS > until) return { status: "failed", changes: [], error: `${line}: tried again later` };
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, OWNER_CHANGE_POLL_MS);
      ctx.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });
  }
};

export const JOB_RUNNERS: Readonly<Record<string, JobRunner>> = Object.freeze({
  review: runReviewJob,
  outcome_signal: runOutcomeSignalJob,
  curator: runCuratorJob,
  handover: runHandoverJobKind,
  usage_fold: runUsageFoldJob,
  migrate_skill_format: runMigrateSkillFormatJob,
  // v1.1.0 C8: the one-time merge of the agents' USER.md copies (aux-node queues it at install)
  ...MIGRATE_PROFILE_RUNNERS,
  // v1.1.0 C14: the rollback of a skill that worked and then failed (inert until listed here)
  ...HEALTH_ROLLBACK_RUNNERS,
  // v1.1.0 C9: a risky change the owner asked for in chat (memory_manage / skill_health queue it)
  owner_change: runOwnerChangeJob,
  // v1.1.0 C15: the skill health review (one skill, or the daily health_sweep pass) and the duplicate failure-note clean-up
  ...SKILL_HEALTH_RUNNERS,
  ...FAILURE_NOTES_RUNNERS,
  // v1.1.1 D2: the save check of a new memory item (add / update / delete / no change; conflicts flagged on both sides)
  ...SAVE_CHECK_RUNNERS,
  // v1.1.1 D3: the nightly sleep pass (the day's owner turns -> facts and lessons through the save check; stale importance)
  ...SLEEP_RUNNERS,
  // v1.1.2 M10: up to 2 strategy lessons per finished task, ok and failed (queued by memory/src/projection.ts queueLesson)
  lesson: runLessonJob,
  // v1.1.2 M11: the daily workflow pass: two ok runs with the same steps -> one candidate skill (created_by workflow)
  workflow: runWorkflowJob,
  // v1.1.2 M12: the daily share pass: lessons and kept workflow skills to the fleet, after the privacy check
  ...SHARE_RUNNERS,
});
