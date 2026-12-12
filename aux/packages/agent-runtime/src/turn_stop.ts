// v1.2.0 N11 (research/v1.2/03-thermo-nuclear.md item 18; docs/spec/05-design.md 2.2 turn_end, 5.1 errors): why a turn
// stopped is one value. It replaces eight flags (budgetStop, capHit, wallCapHit, denialBreakerDetail, visionStopDetail,
// errorResult, cancelled, clarifyText) whose if/else order in finalizeTurn was the policy. STOP_TABLE below is that order
// and says, per cause, the stop reason, the closing text, the guard notice and the error event (turn_stop.test.ts pins it).
import type { TextContent } from "@earendil-works/pi-ai";
import { isWaitCall, type GuardNotice } from "@trellis/tools";
import { NO_VISION_DETAILS_KEY } from "../../tools/src/vision.ts";
import { CARRY_ON_TIMES, keepGoingLine, stillWorkingLine } from "./carry_on.ts";
import { DENIAL_BREAKER_TEXT, denialBreakerMessage, isDenial, resultCode } from "./denial.ts";
import type { AgentRuntime } from "./loop.ts";
import type { ActiveTurnState } from "./session_store.ts";
import { EXPLORE_SKILL_REFUSAL, type TurnStopReason } from "./types.ts";

export type CapReason = "turn_cap" | "tool_cap" | "token_cap" | "wall_cap";

/** The `error` event of a turn that failed (shared error enum, design 5.1). */
export interface TurnError {
  code: string;
  class?: string;
  message: string;
  hint: string;
  details?: Record<string, unknown>;
}

export type TurnStop =
  /** The core budget gate refused the model (`fresh`), or a stop seen earlier still holds (the turn failed fast). */
  | { kind: "budget"; period: string; budget?: Record<string, unknown>; line: string; fresh: boolean }
  | { kind: "cap"; reason: CapReason; detail: string }
  /** T078: the denial breaker tripped (its guard notice was sent when it tripped). */
  | { kind: "denial"; limit: number }
  /** R87: the agent kept looking at the screen with no image model. */
  | { kind: "vision" }
  | { kind: "error"; error: TurnError }
  | { kind: "cancelled" }
  | { kind: "clarify"; text: string };

/** What finalizeTurn does for a stop: in this order, the guard notice, the closing text, the error event. */
export interface StopPlan {
  reason: TurnStopReason;
  guard?: { kind: "budget" | "cap"; detail: string; budget?: Record<string, unknown> };
  text?: string;
  error?: TurnError;
}

/** What a closing line needs from the turn. */
export interface StopTurnView {
  ownerChat: boolean;
  toolCallsStarted: number;
  ask: string;
}

/** R87: the one line the owner gets when the agent kept looking after the block. */
export const VISION_STOP_TEXT =
  "No model on this machine can read images, so I stopped looking at the screen. Add an image model (Welcome page / models list) if you want me to look at pages.";

type Row<K extends TurnStop["kind"]> = (stop: Extract<TurnStop, { kind: K }>, turn: StopTurnView) => StopPlan;

/** One row per cause, strongest first: when a turn has two causes the earlier row decides. */
const STOP_TABLE: { [K in TurnStop["kind"]]: Row<K> } = {
  budget: (s) => ({
    reason: "error",
    ...(s.fresh ? { guard: { kind: "budget", detail: s.line, ...(s.budget ? { budget: s.budget } : {}) } } : {}),
    text: s.line,
    error: { code: "E_CAP_REACHED", message: s.line, hint: "trellis budget set", ...(s.budget ? { details: { budget: s.budget } } : {}) },
  }),
  cap: (s, t) => ({
    reason: s.reason,
    guard: { kind: "cap", detail: s.detail },
    text:
      s.reason === "tool_cap" && t.ownerChat
        ? keepGoingLine(t.toolCallsStarted, t.ask) // R125: only after CARRY_ON_TIMES the limit
        : `Stopped: reached ${s.reason} (${s.detail}). Send a follow-up message to continue or raise the cap in the agent profile.`,
  }),
  denial: (s) => ({ reason: "end", text: denialBreakerMessage(s.limit) }),
  vision: () => ({ reason: "end", text: VISION_STOP_TEXT }),
  error: (s) => ({ reason: "error", error: s.error }),
  cancelled: () => ({ reason: "cancelled" }),
  clarify: (s) => ({ reason: "clarify", text: s.text }),
};

const RANK = Object.keys(STOP_TABLE) as Array<TurnStop["kind"]>;

/** Records why the turn stops. A stronger cause replaces a weaker one; of two of the same kind the first stays. */
export function stopTurn(turn: { stop?: TurnStop }, stop: TurnStop): void {
  if (!turn.stop || RANK.indexOf(stop.kind) < RANK.indexOf(turn.stop.kind)) turn.stop = stop;
}

/** The stop reason and what is said for the turn's stop (none: the model just finished). */
export function stopPlan(stop: TurnStop | undefined, turn: StopTurnView): StopPlan {
  return stop ? (STOP_TABLE[stop.kind] as Row<TurnStop["kind"]>)(stop, turn) : { reason: "end" };
}

/** The wall time cap of a turn of `wallS` seconds. */
export function wallCap(wallS: number | undefined): TurnStop {
  return { kind: "cap", reason: "wall_cap", detail: `wall time cap (${wallS}s) reached` };
}

/** Tool result the model gets for clarify in an unattended (cron) run. */
export const CRON_CLARIFY_REFUSAL =
  "clarify is unavailable: this is an unattended scheduled (cron) run and nobody can answer. " +
  "Decide with the information you have, or stop and say plainly why the job cannot be done.";

/** R87: after this many "no image model" answers in one turn, further vision_analyze calls are blocked at the gate. */
const VISION_NO_MODEL_LIMIT = 3;
const VISION_BLOCKED_REASON =
  "E_CAP_REACHED No model on this machine can read images, and vision_analyze already said so. Do not look at the screen again in this task; use the page text tools, or tell the owner once that an image model is needed.";

/** Arguments as one string with sorted keys, so {a,b} and {b,a} compare equal. */
function stableArgs(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableArgs).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableArgs((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * R181: the tools that only look (they change nothing), so a second identical call in one reply can only repeat the first. An act
 * (a click, typing, a command) is never de-duplicated: two identical clicks in one reply may be meant.
 */
const LOOK_ONLY_TOOLS = new Set([
  "pane_snapshot", "pane_list", "desktop_snapshot", "read_display", "read_file", "list_dir", "search_files", "web_fetch",
  "vision_analyze", "skills_list", "skill_view", "history_search", "history_grep", "history_expand", "escalation_status", "mcp_tool_search",
]);

/**
 * R181: an earlier tool call of the same reply with the same look-only tool and the same arguments (seen: one pane_snapshot asked
 * twice in one reply), or undefined. Only the first of identical calls runs.
 */
export function sameCallEarlier(
  reply: { content?: ReadonlyArray<unknown> } | undefined,
  call: { id: string; name: string; arguments?: unknown },
): { id: string; name: string } | undefined {
  if (!LOOK_ONLY_TOOLS.has(call.name)) return undefined;
  const want = stableArgs(call.arguments ?? {});
  for (const c of reply?.content ?? []) {
    const tc = c as { type?: string; id?: string; name?: string; arguments?: unknown };
    if (tc?.type !== "toolCall" || typeof tc.id !== "string") continue;
    if (tc.id === call.id) return undefined; // reached this call: nothing identical before it
    if (tc.name === call.name && stableArgs(tc.arguments ?? {}) === want) return { id: tc.id, name: tc.name };
  }
  return undefined;
}

/** The tool result of a duplicate call: it did not run; the first identical call's result stands. */
export function duplicateCallReason(twin: { id: string; name: string }): string {
  return `Not run: the same ${twin.name} call with the same arguments is already in this reply (call ${twin.id}); use its result.`;
}

/**
 * The one rule of a long task (R125, D108i): an owner chat turn may use CARRY_ON_TIMES of each of caps.tool_calls, caps.turns
 * and the input-token cap; any other turn gets each once. An exploring turn has no step limit (D73: it runs by time).
 */
export function limitsOf(rt: AgentRuntime, turn: ActiveTurnState): { steps: number | undefined; turns: number | undefined; input: number } {
  const caps = rt.profile.caps;
  const times = turn.ownerChat ? CARRY_ON_TIMES : 1;
  return {
    steps: caps?.tool_calls === undefined || turn.explore ? undefined : caps.tool_calls * times,
    turns: caps?.turns === undefined ? undefined : caps.turns * times,
    input: rt.turnInputCapOf(turn.effectiveModel) * times,
  };
}

/**
 * Counts one step that is about to start (the caller has checked the limit). The first step past caps.tool_calls says
 * "still working on" once: to the screens and the ledger only, never into the model's transcript (it would sit between a
 * tool call and its result), so the rebuild skips it too (payload `progress`).
 */
export async function countStep(rt: AgentRuntime, turn: ActiveTurnState): Promise<void> {
  const cap = rt.profile.caps?.tool_calls;
  const used = turn.toolCallsStarted++;
  if (cap === undefined || turn.explore || !turn.ownerChat || turn.stillWorkingSaid || used < cap) return;
  turn.stillWorkingSaid = true; // set before the first await: parallel calls say it once
  const content: TextContent[] = [{ type: "text", text: stillWorkingLine(cap, turn.ask) }];
  try {
    const receipt = await rt.appendLedgerReceipt("assistant_msg", { content, model: turn.effectiveModel.id, progress: true }, turn.sessionId, turn.turnId);
    rt.emitBusEvent(turn.sessionId, turn.turnId, "message_end", { content, progress: true }, receipt.event_id);
  } catch (err) {
    console.error(JSON.stringify({ level: "warn", msg: "still-working line not written", agent: rt.agentId, detail: err instanceof Error ? err.message : String(err) }));
  }
}

const wallPassed = (turn: ActiveTurnState): boolean => turn.wallS !== undefined && (Date.now() - turn.startedAt) / 1000 >= turn.wallS;

/** Before each tool call: the wall cap, a duplicate look, the exploring time, the step limit, the vision block, cron clarify. */
export async function beforeTool(
  rt: AgentRuntime,
  turn: ActiveTurnState,
  reply: { content?: ReadonlyArray<unknown> } | undefined,
  call: { id: string; name: string; arguments?: unknown },
  args: unknown,
): Promise<{ block: boolean; reason: string; terminate?: boolean } | undefined> {
  if (wallPassed(turn)) {
    stopTurn(turn, wallCap(turn.wallS));
    return { block: true, reason: `E_CAP_REACHED wall time cap (${turn.wallS}s) reached`, terminate: true };
  }
  // R181: the same call twice in one reply (seen: pane_snapshot of one pane, twice) runs once; the copy is answered without running
  // and is not counted as a step
  const twin = sameCallEarlier(reply, call);
  if (twin) return { block: true, reason: duplicateCallReason(twin) };
  // D73: inside an exploring session the turn runs by time, not by steps: no tool_calls cap, a hard stop at the session's limit,
  // and the agent's own skill tool is refused (what it finds is saved with app_learn save, into Learned skills)
  if (turn.explore) {
    if (Date.now() >= turn.explore.until) {
      stopTurn(turn, { kind: "cap", reason: "wall_cap", detail: "the exploring time is over" });
      return { block: true, reason: "E_CAP_REACHED the exploring time is over", terminate: true };
    }
    if (call.name === "skill_manage") return { block: true, reason: EXPLORE_SKILL_REFUSAL };
  }
  const wait = isWaitCall(call.name, args);
  const limit = limitsOf(rt, turn).steps;
  if (!wait && limit !== undefined && turn.toolCallsStarted >= limit) {
    stopTurn(turn, { kind: "cap", reason: "tool_cap", detail: `tool_calls cap (${limit}) reached before ${call.name}` });
    return { block: true, reason: `E_CAP_REACHED tool_calls cap (${limit}) reached`, terminate: true };
  }
  // R87: the 3rd "no image model" answer has been given; looking again is blocked (not counted as a tool call), the 2nd block ends the turn.
  if (call.name === "vision_analyze" && turn.noVisionAnswers >= VISION_NO_MODEL_LIMIT) {
    turn.visionBlocked++;
    if (turn.visionBlocked < 2) return { block: true, reason: VISION_BLOCKED_REASON };
    stopTurn(turn, { kind: "vision" });
    return { block: true, reason: VISION_BLOCKED_REASON, terminate: true };
  }
  if (!wait) await countStep(rt, turn);
  if (turn.unattended && call.name === "clarify") return { block: true, reason: CRON_CLARIFY_REFUSAL };
  return undefined;
}

/** After each model reply (pi finishTurn): a stop already set ends the loop; else the wall, input-token and turns caps. */
export function finishCheck(rt: AgentRuntime, turn: ActiveTurnState, hadToolResults: boolean): { action: "end" } | undefined {
  // a cancel alone still lets a cap be noted below, as before the one-value stop
  if (turn.stop && turn.stop.kind !== "cancelled") return { action: "end" };
  if (wallPassed(turn)) {
    stopTurn(turn, wallCap(turn.wallS));
    return { action: "end" };
  }
  const { input, turns } = limitsOf(rt, turn);
  // H1 (R189): a task helper's tokens never count toward the parent turn's input cap
  const ownInput = turn.turnUsage.input - turn.childInput;
  if (ownInput >= input) {
    stopTurn(turn, { kind: "cap", reason: "token_cap", detail: `input_tokens cap (${input}) reached (used ${ownInput})` });
    return { action: "end" };
  }
  if (turns !== undefined && hadToolResults && turn.turnsUsed >= turns) {
    stopTurn(turn, { kind: "cap", reason: "turn_cap", detail: `turns cap (${turns}) reached` });
    return { action: "end" };
  }
  return undefined;
}

/**
 * After each tool result: R87 counts the vision tool's "no image model" answers (the tool marks them in `details.data`); the
 * T078 denial breaker counts denials and, on the tripping one, sends guard_notice {denial_breaker}, adds the fixed
 * stop-and-ask text for the model and marks the result terminating so the turn ends.
 */
export function afterTool<R extends { content: Array<{ type: string; text?: string } | Record<string, unknown>>; details?: unknown; terminate?: boolean }>(
  turn: ActiveTurnState | undefined,
  toolName: string,
  r: R,
  notice: (n: GuardNotice) => void,
): R {
  if (!turn) return r;
  const data = (r.details as { data?: Record<string, unknown> } | undefined)?.data;
  if (toolName === "vision_analyze" && data?.[NO_VISION_DETAILS_KEY] === true) turn.noVisionAnswers++;
  if (!turn.denials.record(isDenial(toolName, r as never))) return r;
  stopTurn(turn, { kind: "denial", limit: turn.denials.limit });
  notice({ kind: "denial_breaker", detail: `${turn.denials.limit} denied tool calls in a row; last ${toolName} ${resultCode(r as never) ?? "denied"}` });
  return { ...r, content: [...r.content, { type: "text", text: DENIAL_BREAKER_TEXT }], terminate: true };
}
