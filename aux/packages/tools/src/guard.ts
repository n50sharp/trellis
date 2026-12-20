// Loop guard (story E04-S04, docs/spec/01-prd.md; docs/80-hermes-v10-reuse-for-kheira.md
// row 13 and section 4 K1).
//
// Ported from Hermes Agent v1.0 agent/tool_guardrails.py (MIT, Nous Research): ToolCallGuardrailController
// (per-turn state, before_call / after_call / observe_call), _tracks_successful_replay, _drives_live_ui,
// _replay_result_hash (identifier keys dropped), _detect_identical_cycle and the steer wording. Kheira keeps one
// threshold (3) for every detector instead of Hermes' warn/block config.
//
// Per turn (a new turnId resets every streak) and result-aware:
//   - identical calls whose results change are never a loop;
//   - screen drivers (pane_*, desktop_*, browser_*; desktop_program too, cu14b) and runners (shell, execute_code) always run; the 3rd identical
//     call in a row with the same result gets a steer note appended to its result (count included);
//   - pollers (*_status, *_wait, *_poll, *_get_result, action poll/wait) are never refused or steered;
//   - read tools (replay "safe" or a read-only `action`): after 2 identical calls with the same result the 3rd is
//     not run and the model gets a steer with the count; the turn goes on;
//   - side-effect tools: after 2 identical SUCCESSFUL calls (same result apart from ids and timestamps) the 3rd is
//     refused as a duplicate (E_CAP_REACHED);
//   - an A-B-A-B-A-B cycle (period 2..4, identical arguments and results) is steered on its 3rd lap.
// A result is compared without its step numbers, clock times and view ids (sameResultText).
// Every steer or refusal raises a `guard_notice` payload {kind: "loop", detail, count} (schema/v1/events.json).

import { createHash } from "node:crypto";

export interface GuardNotice {
  /** schema/v1/events.json guard_notice kinds; the loop guard itself only emits "loop". */
  kind: "loop" | "cap" | "budget" | "denial_breaker" | "unavailable";
  detail: string;
  /** Loop guard: how many times the call (or cycle) was repeated. */
  count?: number;
}

/** How the guard treats a tool (Hermes: _drives_live_ui, is_stall_guard_repeatable, FAILURE_TOLERANT, idempotent, side effect). */
export type GuardClass = "live_ui" | "poller" | "runner" | "read" | "effect";

/** Before the run: allow, or answer without running (a steer, or a refused duplicate). */
export type GuardGate =
  | { action: "allow" }
  | { action: "steer" | "refuse"; count: number; text: string; notice: GuardNotice };

/** Kept for the package export (index.ts): the before-run answer. */
export type GuardVerdict = GuardGate;

/** After the run: allow, or append `note` to the result. */
export type GuardSeen = { action: "allow" } | { action: "steer"; count: number; note: string; notice: GuardNotice };

export interface GuardResult {
  text: string;
  isError: boolean;
}

const RUNNERS = new Set(["shell", "execute_code", "process"]);
const POLLER_SUFFIXES = ["_status", "_wait", "_poll", "_get_result"];
const POLL_ACTIONS = new Set(["poll", "wait"]);
/** Hermes _READ_ONLY_ACTIONS: an `action` that only reads state. */
const READ_ONLY_ACTIONS = new Set(["list", "status", "get", "show", "read", "view", "search", "poll", "wait", "log", "logs", "info", "describe"]);
/** Hermes _STALL_GUARD_MAX_CYCLE_PERIOD / _STALL_GUARD_CYCLE_HISTORY. */
const MAX_CYCLE_PERIOD = 4;
const CYCLE_HISTORY = 64;

const CHANGE_COURSE = "Repeating it will not change the outcome. Change your approach (other arguments or another tool) or answer with what you have.";

export function classifyTool(tool: string, args: unknown, replay?: "safe" | "unsafe"): GuardClass {
  const action = actionOf(args);
  if (POLLER_SUFFIXES.some((s) => tool.endsWith(s)) || (action !== undefined && POLL_ACTIONS.has(action))) return "poller";
  if (drivesLiveUi(tool)) return "live_ui";
  if (action !== undefined && READ_ONLY_ACTIONS.has(action)) return "read";
  if (RUNNERS.has(tool)) return "runner";
  return replay === "safe" ? "read" : "effect";
}

/** Hermes _drives_live_ui: the same scroll or key press legitimately repeats while the page moves under it. */
function drivesLiveUi(tool: string): boolean {
  const base = tool.includes("__") ? tool.slice(tool.lastIndexOf("__") + 2) : tool;
  return base === "computer_use" || /^(pane|desktop|browser)_/.test(base);
}

function actionOf(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const a = (args as Record<string, unknown>).action;
  return typeof a === "string" ? a.trim().toLowerCase() : undefined;
}

interface Streak {
  sig: string;
  hash: string;
  count: number;
}

export class LoopGuard {
  readonly limit: number;
  private turnId: string | undefined;
  /** Consecutive identical (tool, args, result) calls (Hermes _identical_streak_*). */
  private identical: Streak | undefined;
  /** Consecutive identical successful side-effect calls, ids dropped (Hermes _successful_streak_*). */
  private success: Streak | undefined;
  /** Executed calls of this turn for cycle detection (Hermes _call_history). */
  private history: Array<{ sig: string; hash: string; poller: boolean }> = [];

  constructor(limit = 3) {
    if (!Number.isInteger(limit) || limit < 2) throw new Error("loop guard limit must be an integer >= 2");
    this.limit = limit;
  }

  /** A new turn id resets every streak (Hermes reset_for_turn). An absent id keeps the current turn. */
  startTurn(turnId: string | undefined): void {
    if (turnId === undefined || turnId === this.turnId) return;
    this.turnId = turnId;
    this.reset();
  }

  reset(): void {
    this.identical = undefined;
    this.success = undefined;
    this.history = [];
  }

  /** Before the run (Hermes before_call): only read and side-effect tools can be answered without running. */
  before(tool: string, args: unknown, replay?: "safe" | "unsafe"): GuardGate {
    const cls = classifyTool(tool, args, replay);
    const sig = signature(tool, args);
    if (this.success && this.success.sig !== sig) this.success = undefined;
    if (cls !== "read" && cls !== "effect") return { action: "allow" };

    if (cls === "effect" && this.success && this.success.count >= this.limit - 1) {
      const count = ++this.success.count;
      if (this.identical?.sig === sig) this.identical.count = count;
      const detail = `${tool} called ${count} times in a row with the same arguments and it already succeeded each time; call refused as a duplicate`;
      return { action: "refuse", count, text: `E_CAP_REACHED ${detail}. The action is done: take the next step or answer.`, notice: { kind: "loop", count, detail } };
    }
    if (this.identical?.sig === sig && this.identical.count >= this.limit - 1) {
      const count = ++this.identical.count;
      return {
        action: "steer",
        count,
        text: `Not run again: this is call ${count} of ${tool} with the same arguments, and every run returned the same result (it is above). ${CHANGE_COURSE}`,
        notice: { kind: "loop", count, detail: `${tool} called ${count} times in a row with the same arguments and the same result; not run again, steered` },
      };
    }
    return { action: "allow" };
  }

  /** After the run (Hermes after_call + observe_call): updates the streaks; may steer through a note on the result. */
  after(tool: string, args: unknown, result: GuardResult, replay?: "safe" | "unsafe"): GuardSeen {
    const cls = classifyTool(tool, args, replay);
    const sig = signature(tool, args);
    const hash = sha256(`${result.isError ? "err" : "ok"}\u0000${sameResultText(result.text)}`);

    if (this.identical && this.identical.sig === sig && this.identical.hash === hash) this.identical.count++;
    else this.identical = { sig, hash, count: 1 };

    if (cls === "effect" && !result.isError) {
      const rh = replayResultHash(result.text);
      if (this.success && this.success.sig === sig && this.success.hash === rh) this.success.count++;
      else this.success = { sig, hash: rh, count: 1 };
    } else this.success = undefined;

    this.history.push({ sig, hash, poller: cls === "poller" });
    if (this.history.length > CYCLE_HISTORY) this.history.shift();

    const count = this.identical.count;
    if ((cls === "live_ui" || cls === "runner") && count >= this.limit) {
      return {
        action: "steer",
        count,
        note: `[Kheira note: you called ${tool} ${count} times in a row with the same arguments and got the same result each time. ${CHANGE_COURSE}]`,
        notice: { kind: "loop", count, detail: `${tool} returned the same result ${count} times in a row with the same arguments; steered` },
      };
    }
    if (count >= this.limit) return { action: "allow" };
    const cycle = this.detectIdenticalCycle();
    if (cycle) {
      const { period, laps } = cycle;
      return {
        action: "steer",
        count: laps,
        note: `[Kheira note: you repeated the same cycle of ${period} tool calls (ending with ${tool}) ${laps} times with the same arguments and the same results. ${CHANGE_COURSE}]`,
        notice: { kind: "loop", count: laps, detail: `the same cycle of ${period} tool calls (ending with ${tool}) repeated ${laps} times with the same arguments and results; steered` },
      };
    }
    return { action: "allow" };
  }

  /**
   * Hermes _detect_identical_cycle: the smallest period 2..4 whose trailing laps (same signature and result at every
   * position) reach the limit. A cycle made only of pollers is waiting, not a loop.
   */
  private detectIdenticalCycle(): { period: number; laps: number } | undefined {
    const h = this.history;
    for (let period = 2; period <= MAX_CYCLE_PERIOD; period++) {
      if (h.length < period * this.limit) continue;
      const tail = h.slice(h.length - period);
      if (new Set(tail.map((e) => e.sig)).size === 1) continue; // a one-call streak, not a cycle
      let laps = 1;
      for (;;) {
        const base = h.length - period * (laps + 1);
        if (base < 0) break;
        let same = true;
        for (let i = 0; i < period && same; i++) same = h[base + i]!.sig === tail[i]!.sig && h[base + i]!.hash === tail[i]!.hash;
        if (!same) break;
        laps++;
      }
      if (laps >= this.limit) {
        if (tail.every((e) => e.poller)) continue;
        return { period, laps };
      }
    }
    return undefined;
  }
}

function signature(tool: string, args: unknown): string {
  return `${tool}\u0000${canonicalJson(args)}`;
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Hermes _IDENTIFIER_KEYS / _IDENTIFIER_KEY_SUFFIXES: values a repeated state-changing call legitimately refreshes. */
const IDENTIFIER_KEYS = new Set(["id", "ids", "uuid", "guid", "url", "uri", "href", "link", "etag", "timestamp", "created", "updated"]);
const IDENTIFIER_SUFFIXES = ["_id", "_ids", "_url", "_uri", "_at", "_ts", "Id", "Ids", "Url", "At"];

function isIdentifierKey(k: string): boolean {
  return IDENTIFIER_KEYS.has(k.toLowerCase()) || IDENTIFIER_SUFFIXES.some((s) => k.endsWith(s));
}

function withoutIdentifiers(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutIdentifiers);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!isIdentifierKey(k)) out[k] = withoutIdentifiers(x);
    return out;
  }
  return v;
}

/**
 * v1.2.0 K26: a result text for comparing two results only (the model keeps the original). A page tool result carries text that
 * is new on every call, so two identical results never matched: the step number of a step line (pane.ts stepLine), and the
 * clock and view ids of a page view header (page_view.ts). Those become fixed tokens; page content is never touched.
 */
export function sameResultText(text: string): string {
  return text
    .replace(/^step \d+ (?=[a-z_]+:)/gm, "step # ")
    .replace(/^(page (?:view|changes) of \S+(?: since your last read,)? at) \d\d:\d\d:\d\d \[view [^\]\s]+(?: after [^\]\s]+)?\]/gm, "$1 # [view #]")
    .replace(/^(no change in \S+ since your last read) \(\d\d:\d\d:\d\d\)/gm, "$1 (#)");
}

/** Hermes _replay_result_hash: a JSON result is compared without its ids and timestamps; plain text as is. */
export function replayResultHash(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return sha256(text);
  }
  return sha256(canonicalJson(withoutIdentifiers(parsed)));
}

/** JSON with object keys sorted at every level; `undefined` members are dropped as JSON does. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(sortKeys(v)) ?? "null";
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object" && (v as object).constructor === Object) {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) out[k] = sortKeys(o[k]);
    return out;
  }
  return v;
}
