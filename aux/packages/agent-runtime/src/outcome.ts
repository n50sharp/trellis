// C4 (Kheira v1.1.0, M2): the outcome record of every turn. docs/78-v110-design.md section 1 M2, section 2 C4, 6.1 and 6.9.
// loop.ts finalizeTurn builds one `turn_outcome` from data the turn already holds and appends it AFTER turn_end is sent,
// never awaited by the reply. Everything here is a pure function (microseconds): no model call, no ledger read.
//
// Reused, not invented:
// - kheira agent-runtime/src/review.ts: TurnDigest, reviewReason (the `review` field is exactly the post-turn review's
//   reason) and looksLikeCorrection (the late owner_signal).
// - kheira agent-runtime/src/usage.ts: UsageEventPayload / addTurnUsage field names (input, output, cache_read,
//   cache_write, cost): sumUsage adds the same `usage` events the ledger holds for this turn, every lane.
// - kheira aux-sdk/src/redact.ts (K2): the one masking module, for `goal`.
// - Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) agent/memory_cron_retention.py cron_reply_is_undelivered
//   and gateway/response_filters.py is_autonomous_silence_response (loose rule): a scheduled run whose reply is empty, a
//   placeholder or a [SILENT] marker delivered nothing, so it never feeds memory (review unset). Hermes agent/review_signals.py
//   gave the counter naming (tool iterations, user turns); its nudge intervals do not apply (Kheira reviews per turn).
//
// C13 (docs/78-v110-design.md 5.1 'Hooks'): textSkillRuns turns the skills_used of a turn into one `skill_run {skill_kind: text,
// via: turn}` per skill (Hermes tools/skill_usage.py bump_use: one record per use, best effort). The failure fingerprint is the
// one of aux-sdk/src/fingerprint.ts (C12); never a second copy.
import { redactSensitiveText } from "../../aux-sdk/src/redact.ts";
import { failureFingerprint } from "../../aux-sdk/src/fingerprint.ts";
import type { OwnerSignal, SkillRunPayload, SkillRunResult, TurnOutcomePayload, TurnOutcomeResult } from "../../aux-sdk/src/types.ts";
import { looksLikeCorrection, reviewReason, REVIEW_MIN_TOOL_CALLS, type TurnDigest } from "./review.ts";
import type { TurnStopReason } from "./types.ts";
import type { UsageEventPayload } from "./usage.ts";

/** The built-in profile of the one background agent per machine (design 6.2): its turns never feed memory. */
export const BACKGROUND_AGENT_ID = "background";
/** `goal` keeps at most this many characters of the (masked) owner text. */
export const GOAL_MAX_CHARS = 300;

/** How the turn ended, from its stop reason. */
export function resultOf(stop: TurnStopReason): TurnOutcomeResult {
  switch (stop) {
    case "end":
      return "done";
    case "error":
      return "failed";
    case "cancelled":
      return "stopped";
    case "clarify":
      return "asked";
    case "tool_cap":
    case "turn_cap":
    case "token_cap":
    case "wall_cap":
      return "capped";
  }
}

export interface UsageSum {
  tokens_in: number;
  tokens_out: number;
  cache_read: number;
  cache_write: number;
  cost_usd: number;
  /** M3's cache-hit number: cache_read / (tokens_in + cache_read); 0 when nothing was read. */
  cache_hit: number;
}

/** The sum of a turn's `usage` events (same order as the ledger, so the float sum is the one a ledger replay gets). */
export function sumUsage(calls: readonly UsageEventPayload[]): UsageSum {
  const s = { tokens_in: 0, tokens_out: 0, cache_read: 0, cache_write: 0, cost_usd: 0 };
  for (const c of calls) {
    s.tokens_in += c.input || 0;
    s.tokens_out += c.output || 0;
    s.cache_read += c.cache_read || 0;
    s.cache_write += c.cache_write || 0;
    s.cost_usd += c.cost || 0;
  }
  const denom = s.tokens_in + s.cache_read;
  return { ...s, cache_hit: denom > 0 ? s.cache_read / denom : 0 };
}

/** The owner's text head, masked first (a cut must never leave half a secret), then cut to GOAL_MAX_CHARS. */
export function goalOf(userText: string): string {
  return redactSensitiveText(userText.trim()).slice(0, GOAL_MAX_CHARS);
}

const UNDELIVERED_PLACEHOLDERS = new Set(["(No response generated)"]);
const SILENT = "[SILENT]";

/** A line with code marks and emphasis taken off (models wrap the marker in `...`, ``` fences or **...**). */
function bare(line: string): string {
  return line.replace(/[`*_]/g, "").trim();
}

/**
 * Hermes cron_reply_is_undelivered: true when a scheduled run's final reply delivers nothing: empty, a placeholder, or a
 * [SILENT] marker on its own first or last line or opening the reply. A marker inside a sentence is still a reply.
 */
export function replyIsUndelivered(reply: unknown): boolean {
  const text = typeof reply === "string" ? reply.trim() : "";
  if (!text || UNDELIVERED_PLACEHOLDERS.has(text)) return true;
  const lines = text.split(/\r?\n/).map(bare).filter((l) => l.length > 0);
  if (lines.length === 0) return true;
  if (lines[0] === SILENT || lines[lines.length - 1] === SILENT) return true;
  return bare(text).startsWith(SILENT);
}

/**
 * Skills really used this turn: the `/skill` of the owner text, then each skill_view call that worked, in first-use order.
 * A skill only offered in the skill index (and never opened) is not counted: count real use, never infer it.
 */
export function skillsUsed(
  slashSkill: string | undefined,
  calls: ReadonlyArray<{ tool: string; args: unknown; ok: boolean }>,
): string[] {
  const out: string[] = [];
  const add = (name: unknown) => {
    if (typeof name === "string" && name.trim() !== "" && !out.includes(name.trim())) out.push(name.trim());
  };
  add(slashSkill);
  for (const c of calls) {
    if (c.tool !== "skill_view" || !c.ok) continue;
    add((c.args as { name?: unknown } | null | undefined)?.name);
  }
  return out;
}

const THANKS_RE = /^\s*(thanks|thank you|thank u|thx|ty|cheers|merci|perfect|great job|good job|well done|nice work|awesome)\b/i;

/** What the owner's next message says about the turn before it. A correction wins over thanks ("no thanks, ..."). */
export function ownerSignalOf(nextUserText: string): OwnerSignal {
  if (looksLikeCorrection(nextUserText)) return "correction";
  if (THANKS_RE.test(nextUserText)) return "thanks";
  return "none";
}

/**
 * The late owner_signal (run by the background job of card C18, never inside a turn): the second `turn_outcome` for the
 * same turn_id with `update: true`, or null when the next message says nothing about it or the turn already has a signal.
 * The update carries the first record's numbers (the projection only takes its owner_signal) and no `review`, so it never
 * asks for a second review.
 */
export function ownerSignalUpdate(prev: TurnOutcomePayload, nextUserText: string): TurnOutcomePayload | null {
  if (prev.owner_signal !== "none") return null;
  const owner_signal = ownerSignalOf(nextUserText);
  if (owner_signal === "none") return null;
  const out: TurnOutcomePayload = { ...prev, owner_signal, update: true };
  delete out.review;
  return out;
}

export interface OutcomeInput {
  turnId: string;
  sessionId: string;
  agentId: string;
  mission?: { mission_id?: string; task_id?: string };
  userText: string;
  stopReason: TurnStopReason;
  /** The review digest's tool list (call order, ok or not). */
  tools: TurnDigest["tools"];
  steers: string[];
  assistantText: string;
  /** This turn's `usage` event payloads, as appended to the ledger. */
  usage: readonly UsageEventPayload[];
  recallIds: readonly string[];
  /** This turn's tool calls with their arguments (for skills_used). */
  toolCalls: ReadonlyArray<{ tool: string; args: unknown; ok: boolean }>;
  slashSkill?: string;
  /** A scheduled (cron) run: an undelivered reply means the run never feeds memory. */
  scheduled: boolean;
  ms: number;
  /** The profile's `[learning] review` switch; off means no review is asked for. Default on. */
  reviewEnabled?: boolean;
  /** The profile's `[learning] min_tool_calls`. */
  minToolCalls?: number;
}

/** `review`: the post-turn review's reason, unset for a trivial, background or silent scheduled turn. */
export function reviewOf(i: OutcomeInput): string | undefined {
  if (i.reviewEnabled === false) return undefined;
  if (i.agentId === BACKGROUND_AGENT_ID) return undefined;
  if (i.scheduled && replyIsUndelivered(i.assistantText)) return undefined;
  const digest: TurnDigest = {
    userText: i.userText,
    assistantText: i.assistantText,
    tools: i.tools,
    steers: i.steers,
    stopReason: i.stopReason,
  };
  return reviewReason(digest, i.minToolCalls ?? REVIEW_MIN_TOOL_CALLS) ?? undefined;
}

/** The first `turn_outcome` of a turn (owner_signal "none"; the late update comes from ownerSignalUpdate). */
export function buildTurnOutcome(i: OutcomeInput): TurnOutcomePayload {
  const review = reviewOf(i);
  return {
    turn_id: i.turnId,
    session_id: i.sessionId,
    agent_id: i.agentId,
    ...(i.mission?.mission_id ? { mission_id: i.mission.mission_id } : {}),
    ...(i.mission?.task_id ? { task_id: i.mission.task_id } : {}),
    goal: goalOf(i.userText),
    result: resultOf(i.stopReason),
    steps: i.tools.length,
    tools_failed: i.tools.filter((t) => !t.ok).length,
    ...sumUsage(i.usage),
    recall_ids: [...i.recallIds],
    skills_used: skillsUsed(i.slashSkill, i.toolCalls),
    owner_signal: "none",
    ...(review !== undefined ? { review } : {}),
    ms: Math.max(0, Math.round(i.ms)),
  };
}

/** What the turn's runtime knows beyond the outcome record, for the text skill runs (all optional; never guessed). */
export interface TextRunContext {
  model?: string;
  machine?: string;
  kheira_version?: string;
  /** ISO time of the run; now when absent. */
  at?: string;
}

/**
 * C13: the text skill runs of a turn (SKILL.md read with skill_view or /skill): one `skill_run {skill_kind: text, via: turn}` per skill
 * in skills_used. A weak signal (design 5.1, 5.4): worked = done and no owner correction; failed = failed, or the owner's correction
 * (the late update); a stopped, asked or capped turn says nothing either way (untested). It never holds or rolls back a text skill by
 * itself. Pure. The run ids come from the turn and the skill, so the same record twice (a ledger rebuild) is one run; the owner's
 * correction is a run of its own ("<turn>:<skill>:correction"). The late update with no correction (thanks) writes nothing new.
 * FOLLOW-UP (C13 review, a file this card does not own): nothing calls this on the live path yet. loop.ts recordOutcome must append
 * `...textSkillRuns(payload, { model }).map((p) => ({ kind: "skill_run", ... payload: p }))` in the same ledgerAppend as turn_outcome.
 */
export function textSkillRuns(o: TurnOutcomePayload, ctx: TextRunContext = {}): SkillRunPayload[] {
  const skills = o.skills_used ?? [];
  if (skills.length === 0) return [];
  let result: SkillRunResult;
  let suffix = "";
  if (o.update) {
    if (o.owner_signal !== "correction") return [];
    result = "failed";
    suffix = ":correction";
  } else if (o.owner_signal === "correction" || o.result === "failed") result = "failed";
  else if (o.result === "done") result = "worked";
  else result = "untested";
  const at = ctx.at ?? new Date().toISOString();
  const error_code = result === "failed" ? (suffix ? "owner_correction" : "turn_failed") : undefined;
  return skills.map((skill) => ({
    run_id: `${o.turn_id}:${skill}${suffix}`,
    at,
    skill,
    skill_kind: "text",
    via: "turn",
    result,
    ...(error_code ? { error_code } : {}),
    ...(o.agent_id ? { agent_id: o.agent_id } : {}),
    turn_id: o.turn_id,
    ...(ctx.model ? { model: ctx.model } : {}),
    ...(ctx.machine ? { machine: ctx.machine } : {}),
    ...(ctx.kheira_version ? { kheira_version: ctx.kheira_version } : {}),
    ...(o.mission_id ? { mission_id: o.mission_id } : {}),
    ...(o.task_id ? { task_id: o.task_id } : {}),
    ms: o.ms,
    fp: result === "failed" ? failureFingerprint({ skill, error_code: error_code ?? null }) : "",
  }));
}
