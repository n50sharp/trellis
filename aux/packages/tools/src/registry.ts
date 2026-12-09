// @trellis/tools tool registry.
// Implements docs/spec/05-design.md section 6.1 (`ToolSpec`, `ToolCtx`) as narrowed by card T025
// (specs/003-m1-agent-thinks/tasks.md), stories E04-S01 (registry, availability, result cap, timeout),
// E04-S02 (result over the cap stored as a blob, model sees head + tail + handle) and E04-S03
// (per-tool execution mode). Section 5.2 rule 4: errors to the model are short and carry one next step.
//
// Every run goes through `runTool`: the loop guard is consulted (before and after the run, guard.ts), arguments
// are validated, a timeout aborts the tool's signal, exceptions become error results, and oversized text is cut.
// Nothing is ever thrown into the agent loop.

import { createHash } from "node:crypto";
import { compile, type Validator } from "@earendil-works/pi-schema";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { LoopGuard, type GuardNotice } from "./guard.ts";
import type { PageViews } from "./page_view.ts";
import { decideToolCall, type PolicyAnswer, type PolicyRequest, type ToolPolicy } from "./policy.ts";

export type JsonSchema = Record<string, unknown>;

/** The subset of a WHATWG `Response` that web tools read. */
export interface FetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}
export type AgentFetch = (
  url: string,
  init: { method: string; headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<FetchResponse>;

/**
 * The core client surface tools may use. `blobPut` lands with a later card; tools cope without it.
 * `policyDecide` (core `policy.decide`) gates every tool with a `policy`; without it such tools refuse (T078).
 */
export interface ToolCore {
  blobPut?(data: string | Uint8Array, opts?: { mediaType?: string }): Promise<unknown>;
  policyDecide?(req: PolicyRequest): Promise<PolicyAnswer>;
  /** D14: asks the owner to OK one terminal command (core says ask); resolves approved only on Approve. */
  approveExec?(req: { command: string; workspace: string; tool: string; signal?: AbortSignal }): Promise<{ approved: boolean; message?: string }>;
  /** Appends ledger events as this agent (core `ledger.append`); mission_finding uses it. */
  ledgerAppend?(events: Array<{ kind: string; payload: unknown; session_id?: string; turn_id?: string }>): Promise<Array<{ event_id?: string }>>;
  /**
   * v1.1.0 C9: one request to this node's aux-node over the agent bus (the agent runtime's bus peer). memory_manage
   * (memory.manage) and skill_health (skill.health) use it; without it they answer E_UNAVAILABLE. Set by agent-runtime loop.ts toolCtx.core (only memory.manage and skill.health pass, TOOL_BUS_METHODS).
   */
  busRequest?(method: string, params: Record<string, unknown>): Promise<unknown>;
}

/** The mission task a turn works on, set by the node for a mission task turn (never by the model). */
export interface MissionTurnContext {
  mission_id: string;
  task_id: string;
  /** The pane the node opened for the task (finding evidence is captured from it). */
  pane_id?: string;
}

export interface ToolContext {
  agentId: string;
  sessionId: string;
  turnId?: string;
  /**
   * C13b: the catalog id of the model running the current turn (after a fallback, the new one). Set by the agent runtime
   * (agent-runtime/src/loop.ts, a getter read at each call); absent outside a turn. run_skill's run meta records it.
   */
  model?: string;
  /** Absolute path of the agent workspace; file tools never leave it. */
  workspace: string;
  /** Home used to expand `~` (defaults to os.homedir()). */
  home?: string;
  /** Environment for shell and process tools (defaults to process.env). */
  env?: Record<string, string | undefined>;
  /** The agent's socket fetch (spike X1). web_fetch is hidden without it; global fetch is never used. */
  fetch?: AgentFetch;
  core?: ToolCore;
  /** D108i: what this conversation last saw of each pane; with it the pane tools answer with page changes (page_view.ts). */
  pageViews?: PageViews;
  /** Present only while a mission task turn runs; mission_finding is offered only then. */
  mission?: MissionTurnContext;
  /** Called with a `guard_notice` payload (schema/v1/events.json) when the loop guard steers or refuses a call. */
  onGuardNotice?(n: GuardNotice): void;
  emit?(e: { type: string; [k: string]: unknown }): void;
}

/** Per-session mutable state shared by tools of one session (todo list, background processes, loop guard). */
export interface SessionState {
  readonly sessionId: string;
  readonly guard: LoopGuard;
  todos: TodoItem[];
  processes: Map<string, unknown>;
  nextProcessId: number;
  /** Cleanup hooks run by `Registry.endSession`. */
  cleanups: Array<() => Promise<void> | void>;
}
export interface TodoItem {
  content: string;
  status: "pending" | "in_progress" | "done";
}

export interface RunContext extends ToolContext {
  toolCallId: string;
  state: SessionState;
}

/** What a tool's `run` returns: plain text, or text with details and flags. */
export type ToolOutput =
  | string
  | { text: string; details?: unknown; isError?: boolean; terminate?: boolean };

export interface ToolSpec<A = any> {
  name: string; // [a-z0-9_]{1,64}
  description: string; // never names tools of other toolsets [H§2]
  schema: JsonSchema; // pi-schema builder output
  toolset: string;
  /** true = offered; false or a reason string = hidden from the model. */
  available(ctx: ToolContext): boolean | string | Promise<boolean | string>;
  timeoutMs: number;
  maxResultBytes: number;
  parallelSafe: boolean;
  replay?: "safe" | "unsafe";
  /** R75-4: what this tool returns is data from an app or the web, never an instruction (E10-S06); its results carry `details.untrusted`. */
  untrusted?: boolean;
  /** What the core is asked before the call runs (T078); null or absent = no policy check for this call. */
  policy?(args: A, ctx: ToolContext): ToolPolicy | null;
  run(args: A, ctx: RunContext, signal: AbortSignal): Promise<ToolOutput>;
}

/** Thrown by tools for an expected failure; becomes an error result `<code> <message>`. */
export class ToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

export interface ToolResultDetails {
  tool: string;
  isError: boolean;
  /** The text was written by the registry (a refusal before the run, a timeout), not by the tool: never tool output. */
  byRegistry?: true;
  /** The tool's spec says its answers are untrusted data (R75-4 app_op). */
  untrusted?: true;
  cut?: { totalBytes: number; cutBytes: number; blob?: string };
  data?: unknown;
  /** K1b: the loop guard appended a steer note to this result (the same call or cycle repeated `count` times). */
  steer?: { count: number };
}

export const DEFAULT_TIMEOUT_MS = 60_000;
/** About 8k tokens (E04-S02). */
export const DEFAULT_MAX_RESULT_BYTES = 32_000;
const NAME_RE = /^[a-z0-9_]{1,64}$/;

export class Registry {
  private readonly tools = new Map<string, ToolSpec>();
  private readonly validators = new Map<string, Validator>();
  private readonly sessions = new Map<string, SessionState>();

  register(spec: ToolSpec): this {
    if (!NAME_RE.test(spec.name)) throw new Error(`tool name ${JSON.stringify(spec.name)} must match [a-z0-9_]{1,64}`);
    if (this.tools.has(spec.name)) throw new Error(`tool ${spec.name} already registered`);
    if (!spec.toolset) throw new Error(`tool ${spec.name} has no toolset`);
    this.validators.set(spec.name, compile(spec.schema));
    this.tools.set(spec.name, spec);
    return this;
  }

  get(name: string): ToolSpec | undefined {
    return this.tools.get(name);
  }

  list(): ToolSpec[] {
    return [...this.tools.values()];
  }

  /** Tools whose toolset is in `toolsets`, in registration order. */
  forAgent(toolsets: readonly string[]): ToolSpec[] {
    const want = new Set(toolsets);
    return this.list().filter((t) => want.has(t.toolset));
  }

  /** Tools available in `ctx` with the reason each hidden one is hidden. */
  async availability(ctx: ToolContext, toolsets?: readonly string[]): Promise<{ available: ToolSpec[]; hidden: { name: string; reason: string }[] }> {
    const candidates = toolsets ? this.forAgent(toolsets) : this.list();
    const available: ToolSpec[] = [];
    const hidden: { name: string; reason: string }[] = [];
    for (const t of candidates) {
      let a: boolean | string;
      try {
        a = await t.available(ctx);
      } catch (err) {
        a = `availability check failed: ${errText(err)}`;
      }
      if (a === true) available.push(t);
      else hidden.push({ name: t.name, reason: typeof a === "string" ? a : "not available" });
    }
    return { available, hidden };
  }

  /** pi-agent-core tools for one agent session. Unavailable tools are left out. */
  async toAgentTools(ctx: ToolContext, toolsets?: readonly string[]): Promise<AgentTool<any, ToolResultDetails>[]> {
    const { available } = await this.availability(ctx, toolsets);
    return available.map((spec) => ({
      name: spec.name,
      label: spec.name,
      description: spec.description,
      parameters: spec.schema,
      executionMode: spec.parallelSafe ? "parallel" : "sequential",
      replay: spec.replay === "safe" ? "safe" : "never",
      execute: (toolCallId: string, params: unknown, signal?: AbortSignal) =>
        this.runTool(spec.name, params, { ...ctx, toolCallId }, signal),
    }));
  }

  /** Session state, created on first use. */
  session(sessionId: string): SessionState {
    let s = this.sessions.get(sessionId);
    if (!s) {
      s = { sessionId, guard: new LoopGuard(), todos: [], processes: new Map(), nextProcessId: 1, cleanups: [] };
      this.sessions.set(sessionId, s);
    }
    return s;
  }

  /** Runs cleanups (kills background processes) and forgets the session. */
  async endSession(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    this.sessions.delete(sessionId);
    for (const c of s.cleanups.splice(0)) {
      try {
        await c();
      } catch {
        // best effort
      }
    }
  }

  /** Runs one tool call. Never throws. */
  async runTool(name: string, args: unknown, ctx: ToolContext & { toolCallId: string }, signal?: AbortSignal): Promise<AgentToolResult<ToolResultDetails>> {
    const spec = this.tools.get(name);
    if (!spec) return errorResult(name, `E_NOT_FOUND unknown tool ${name}`);
    const state = this.session(ctx.sessionId);

    // K1b loop guard (guard.ts): per turn and result-aware; it may answer without running (steer or duplicate refusal)
    // or append a steer note to the result after the run.
    state.guard.startTurn(ctx.turnId);
    const gate = state.guard.before(name, args, spec.replay);
    if (gate.action !== "allow") {
      notifyGuard(ctx, gate.notice);
      return errorResult(name, gate.text);
    }
    const res = await this.runChecked(spec, name, args, ctx, state, signal);
    const seen = state.guard.after(name, args, { text: resultText(res), isError: res.isError === true }, spec.replay);
    if (seen.action === "steer") {
      notifyGuard(ctx, seen.notice);
      appendNote(res, seen.note);
      res.details = { ...res.details, steer: { count: seen.count } };
    }
    return res;
  }

  /** Validation, policy, timeout and result cap for one call that the loop guard let through. Never throws. */
  private async runChecked(
    spec: ToolSpec,
    name: string,
    args: unknown,
    ctx: ToolContext & { toolCallId: string },
    state: SessionState,
    signal?: AbortSignal,
  ): Promise<AgentToolResult<ToolResultDetails>> {
    const validator = this.validators.get(name)!;
    if (!validator.check(args)) {
      const errs = validator.errors(args).slice(0, 5).map((e: any) => `${e.path || e.instancePath || "/"} ${e.message ?? ""}`.trim());
      return errorResult(name, `E_BAD_REQUEST invalid arguments for ${name}: ${errs.join("; ") || "schema mismatch"}`);
    }

    let pol: ToolPolicy | null = null;
    try {
      pol = spec.policy?.(args, ctx) ?? null;
    } catch (err) {
      return errorResult(name, `E_INTERNAL ${name} policy mapping failed: ${errText(err)}`);
    }
    if (pol) {
      if (signal?.aborted) return errorResult(name, "E_STOPPED aborted before start");
      const refused = await decideToolCall(name, pol, ctx, signal);
      if (refused) return errorResult(name, refused);
    }

    const ac = new AbortController();
    const onOuterAbort = () => ac.abort(signal?.reason ?? new Error("aborted"));
    if (signal?.aborted) return errorResult(name, "E_STOPPED aborted before start");
    signal?.addEventListener("abort", onOuterAbort, { once: true });

    const timeoutMs = spec.timeoutMs > 0 ? spec.timeoutMs : DEFAULT_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    const TIMEOUT = Symbol("timeout");
    const ABORT = Symbol("abort");
    const timeout = new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
    });
    const aborted = new Promise<typeof ABORT>((resolve) => {
      if (signal) signal.addEventListener("abort", () => resolve(ABORT), { once: true });
    });

    const runCtx: RunContext = { ...ctx, state };
    let out: ToolOutput | typeof TIMEOUT | typeof ABORT;
    try {
      const running = Promise.resolve().then(() => spec.run(args, runCtx, ac.signal));
      running.catch(() => {}); // a late rejection after timeout must not be unhandled
      out = await Promise.race([running, timeout, aborted]);
    } catch (err) {
      const msg = err instanceof ToolError ? `${err.code} ${err.message}` : `E_INTERNAL ${name} failed: ${errText(err)}`;
      return capResult(spec, name, msg, true, undefined, ctx);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onOuterAbort);
    }
    if (out === TIMEOUT) {
      ac.abort(new Error("timeout"));
      return errorResult(name, `E_TIMEOUT ${name} timed out after ${fmtSeconds(timeoutMs)}`);
    }
    if (out === ABORT) return errorResult(name, "E_STOPPED aborted");
    if (typeof out === "string") return capResult(spec, name, out, false, undefined, ctx);
    return capResult(spec, name, out.text, out.isError === true, out.details, ctx, out.terminate);
  }
}

export function fmtSeconds(ms: number): string {
  const s = ms / 1000;
  return `${Number.isInteger(s) ? s : Number(s.toFixed(1))}s`;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function notifyGuard(ctx: ToolContext, notice: GuardNotice): void {
  try {
    ctx.onGuardNotice?.(notice);
  } catch {
    // a broken observer must not break the loop
  }
}

function resultText(r: AgentToolResult<ToolResultDetails>): string {
  return r.content.map((c) => (c.type === "text" ? c.text : "")).join("");
}

/** Appends a loop guard steer to the result's last text block (a new block when there is none). */
function appendNote(r: AgentToolResult<ToolResultDetails>, note: string): void {
  for (let i = r.content.length - 1; i >= 0; i--) {
    const c = r.content[i]!;
    if (c.type === "text") {
      r.content[i] = { ...c, text: c.text ? `${c.text}\n\n${note}` : note };
      return;
    }
  }
  r.content.push({ type: "text", text: note });
}

function errorResult(tool: string, text: string): AgentToolResult<ToolResultDetails> {
  return { content: [{ type: "text", text }], details: { tool, isError: true, byRegistry: true }, isError: true };
}

async function capResult(
  spec: ToolSpec,
  tool: string,
  text: string,
  isError: boolean,
  data: unknown,
  ctx: ToolContext,
  terminate?: boolean,
): Promise<AgentToolResult<ToolResultDetails>> {
  const max = spec.maxResultBytes > 0 ? spec.maxResultBytes : DEFAULT_MAX_RESULT_BYTES;
  const details: ToolResultDetails = { tool, isError };
  if (spec.untrusted) details.untrusted = true;
  if (data !== undefined) details.data = data;
  const capped = await capText(text, max, ctx.core);
  if (capped.cut) details.cut = capped.cut;
  const r: AgentToolResult<ToolResultDetails> = { content: [{ type: "text", text: capped.text }], details };
  if (isError) r.isError = true;
  if (terminate) r.terminate = true;
  return r;
}

/**
 * Cuts `text` to at most about `maxBytes` UTF-8 bytes: head (2/3) and tail (1/3) around a note
 * `[cut: N bytes, full result in blob <sha>]`. The full text is stored with `core.blobPut` when available,
 * otherwise the note says "full result not stored".
 */
export async function capText(
  text: string,
  maxBytes: number,
  core?: ToolCore,
): Promise<{ text: string; cut?: { totalBytes: number; cutBytes: number; blob?: string } }> {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text };
  const headLen = Math.floor((maxBytes * 2) / 3);
  const tailLen = maxBytes - headLen;
  const headEnd = utf8Boundary(buf, headLen);
  const tailStart = utf8Boundary(buf, buf.length - tailLen);
  const cutBytes = tailStart - headEnd;
  let blob: string | undefined;
  if (core?.blobPut) {
    try {
      const r = await core.blobPut(text, { mediaType: "text/plain; charset=utf-8" });
      blob = blobId(r) ?? createHash("sha256").update(buf).digest("hex");
    } catch {
      blob = undefined;
    }
  }
  const note = blob ? `[cut: ${cutBytes} bytes, full result in blob ${blob}]` : `[cut: ${cutBytes} bytes, full result not stored]`;
  const out = `${buf.subarray(0, headEnd).toString("utf8")}\n${note}\n${buf.subarray(tailStart).toString("utf8")}`;
  return { text: out, cut: { totalBytes: buf.length, cutBytes, ...(blob ? { blob } : {}) } };
}

function blobId(r: unknown): string | undefined {
  if (typeof r === "string" && r) return r;
  if (r && typeof r === "object") {
    const o = r as Record<string, unknown>;
    for (const k of ["sha256", "sha", "hash", "id"]) if (typeof o[k] === "string" && o[k]) return o[k] as string;
  }
  return undefined;
}

/** Largest index <= i that does not split a UTF-8 sequence. */
function utf8Boundary(buf: Buffer, i: number): number {
  let j = Math.max(0, Math.min(i, buf.length));
  while (j > 0 && j < buf.length && (buf[j]! & 0xc0) === 0x80) j--;
  return j;
}

/** Names of tools from other toolsets that a tool's description or schema text mentions (E04-S01 rule). */
export function crossToolsetMentions(tools: readonly ToolSpec[]): { tool: string; mentions: string }[] {
  const out: { tool: string; mentions: string }[] = [];
  for (const t of tools) {
    const text = `${t.description}\n${JSON.stringify(t.schema)}`;
    for (const o of tools) {
      if (o.toolset === t.toolset) continue;
      if (new RegExp(`(^|[^a-z0-9_])${o.name}([^a-z0-9_]|$)`, "i").test(text)) out.push({ tool: t.name, mentions: o.name });
    }
  }
  return out;
}
