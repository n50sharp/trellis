// `trellis chat`: one streamed turn over aux.v1 chat.send, Ctrl-C cancel, and the line REPL.
// Specification references:
// - schema/v1/aux-api.json methods chat.send / chat.cancel and the `event` notification types
// - docs/spec/01-prd.md story E06-S01 (chat and resume), spec 003 acceptance scenario 4
// - docs/spec/05-design.md section 5.1 (error codes from schema/v1/errors.json in error.data.code)

import readline from "node:readline";
import type { Readable } from "node:stream";

import { CoreError } from "@trellis/aux-sdk";
import type { JsonRpcPeer } from "@trellis/aux-sdk";

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
/** The turn stopped on a cap or a clarify question: the agent is asking. */
export const EXIT_ASKING = 2;
/** The turn was cancelled with Ctrl-C. */
export const EXIT_CANCELLED = 130;

export const STOP_FILE_HINT = "the stop file is set; clear it with trellisd ctl stop --clear";

export interface Out {
  write(chunk: string): unknown;
}

export interface CliIO {
  stdout: Out;
  stderr: Out;
  /** Dim decoration lines with ANSI escapes (stdout is a TTY and NO_COLOR is unset). */
  color: boolean;
  /** --json: raw results and one JSON event per line on stdout, nothing else there. */
  json: boolean;
}

export interface AuxEvent {
  agent: string;
  session_id: string;
  turn_id: string;
  type: string;
  ledger_event_id?: string;
  data?: Record<string, unknown>;
}

export interface TurnOptions {
  agent: string;
  text: string;
  sessionId?: string;
  model?: string;
}

export interface TurnOutcome {
  exitCode: number;
  sessionId?: string;
  stopReason?: string;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v === undefined || v === null ? "" : String(v);
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Default fix hint per error code, used when the server sends none. */
export function hintFor(code: string, message: string): string {
  switch (code) {
    case "E_STOPPED":
      if (/paused/i.test(message)) {
        return "the agent is paused; resume it with trellis agent resume <agent>";
      }
      return STOP_FILE_HINT;
    case "E_FORBIDDEN":
      return "run trellis as root (Linux) or from an Administrator shell (Windows)";
    default:
      return "";
  }
}

/** `error: <code>: <message>` and an optional `hint: <hint>` line, for stderr. */
export function formatError(code: string, message: string, hint?: string): string {
  let out = `error: ${code}: ${message}\n`;
  // E_STOPPED always gets our own line: it names the exact command (agent-side hints are vaguer).
  const h = code !== "E_STOPPED" && hint && hint.trim().length > 0 ? hint : hintFor(code, message);
  if (h) out += `hint: ${h}\n`;
  return out;
}

export function formatCaughtError(err: unknown): string {
  if (err instanceof CoreError) {
    const data = err.data && typeof err.data === "object" ? (err.data as Record<string, unknown>) : {};
    return formatError(err.code, err.message, typeof data.hint === "string" ? data.hint : undefined);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return formatError("E_INTERNAL", msg);
}

/** One-word summary of a tool call's arguments: the path, command or pattern it works on. */
export function summarizeArgs(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  for (const key of ["path", "file", "file_path", "command", "cmd", "pattern", "query", "url"]) {
    if (typeof a[key] === "string" && (a[key] as string).length > 0) {
      return clip(a[key] as string);
    }
  }
  for (const v of Object.values(a)) {
    if (typeof v === "string" && v.length > 0) return clip(v);
  }
  return "";
}

function clip(s: string, max = 60): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}

export function formatUsage(usage: unknown): string {
  const u = (usage && typeof usage === "object" ? usage : {}) as Record<string, unknown>;
  const cost = num(u.cost);
  return (
    `usage: ${num(u.input)} in, ${num(u.output)} out, ` +
    `cache ${num(u.cache_read)} read / ${num(u.cache_write)} write, $${cost.toFixed(4)}`
  );
}

export function exitCodeForStop(stopReason: string): number {
  switch (stopReason) {
    case "end":
      return EXIT_OK;
    case "clarify":
    case "tool_cap":
    case "turn_cap":
    case "token_cap":
    case "wall_cap":
      return EXIT_ASKING;
    case "cancelled":
      return EXIT_CANCELLED;
    default:
      return EXIT_ERROR;
  }
}

/**
 * One chat turn: sends chat.send, streams the turn's events to the output as they arrive, and resolves when
 * the turn ends (turn_end or error event) or the connection drops.
 */
export class ChatTurn {
  private readonly peer: JsonRpcPeer;
  private readonly io: CliIO;
  private readonly opts: TurnOptions;
  private sessionId: string | undefined;
  private turnId: string | undefined;
  private atLineStart = true;
  private readonly tools = new Map<string, { tool: string; arg: string }>();
  private cancelWanted = false;
  private cancelSent = false;
  private done = false;

  constructor(peer: JsonRpcPeer, io: CliIO, opts: TurnOptions) {
    this.peer = peer;
    this.io = io;
    this.opts = opts;
    this.sessionId = opts.sessionId;
  }

  get finished(): boolean {
    return this.done;
  }

  get cancelRequested(): boolean {
    return this.cancelWanted;
  }

  /** Asks the aux to cancel the running turn (chat.cancel); sent once the session id is known. */
  cancel(): void {
    if (this.done || this.cancelWanted) return;
    this.cancelWanted = true;
    if (!this.io.json) this.io.stderr.write("\ncancelling (Ctrl-C again to quit)\n");
    this.atLineStart = true;
    this.maybeSendCancel();
  }

  private maybeSendCancel(): void {
    if (!this.cancelWanted || this.cancelSent || this.done || !this.sessionId || !this.turnId) return;
    this.cancelSent = true;
    this.peer
      .call("chat.cancel", { agent: this.opts.agent, session_id: this.sessionId })
      .catch((err: unknown) => {
        if (!this.done) this.io.stderr.write(formatCaughtError(err));
      });
  }

  run(): Promise<TurnOutcome> {
    return new Promise<TurnOutcome>((resolve) => {
      const buffered: AuxEvent[] = [];

      const finish = (outcome: TurnOutcome): void => {
        if (this.done) return;
        this.done = true;
        offEvent();
        offClose();
        if (!this.atLineStart && !this.io.json) {
          this.io.stdout.write("\n");
          this.atLineStart = true;
        }
        resolve(outcome);
      };

      const onEvent = (raw: unknown): void => {
        if (this.done || !raw || typeof raw !== "object") return;
        const ev = raw as AuxEvent;
        if (this.turnId === undefined) {
          buffered.push(ev);
          return;
        }
        if (ev.turn_id !== this.turnId) return;
        const outcome = this.render(ev);
        if (outcome) finish(outcome);
      };

      const offEvent = this.peer.onNotification("event", onEvent);
      const offClose = this.peer.onClose(() => {
        if (this.done) return;
        this.io.stderr.write(formatError("E_UNAVAILABLE", "connection to trellis-aux closed during the turn"));
        finish({ exitCode: EXIT_ERROR, sessionId: this.sessionId });
      });

      const params: Record<string, unknown> = { agent: this.opts.agent, text: this.opts.text };
      if (this.opts.sessionId) params.session_id = this.opts.sessionId;
      if (this.opts.model) params.model = this.opts.model;

      this.peer.call<{ session_id: string; turn_id: string }>("chat.send", params).then(
        (res) => {
          if (this.done) return;
          this.sessionId = str(res?.session_id) || this.sessionId;
          this.turnId = str(res?.turn_id);
          if (this.io.json) this.io.stdout.write(JSON.stringify(res) + "\n");
          this.maybeSendCancel();
          for (const ev of buffered.splice(0)) {
            if (this.done) break;
            onEvent(ev);
          }
        },
        (err: unknown) => {
          if (this.done) return;
          this.io.stderr.write(formatCaughtError(err));
          finish({ exitCode: EXIT_ERROR, sessionId: this.sessionId });
        },
      );
    });
  }

  private line(text: string): void {
    if (!this.atLineStart) this.io.stdout.write("\n");
    const body = this.io.color ? `\x1b[2m${text}\x1b[0m` : text;
    this.io.stdout.write(body + "\n");
    this.atLineStart = true;
  }

  /** Renders one event; returns the outcome when the event ends the turn. */
  private render(ev: AuxEvent): TurnOutcome | undefined {
    const data = ev.data ?? {};
    if (this.io.json) {
      this.io.stdout.write(JSON.stringify(ev) + "\n");
    }

    switch (ev.type) {
      case "message_update": {
        const delta = str(data.delta);
        if (!this.io.json && delta.length > 0) {
          this.io.stdout.write(delta);
          this.atLineStart = delta.endsWith("\n");
        }
        return undefined;
      }
      case "message_end": {
        if (!this.io.json && !this.atLineStart) {
          this.io.stdout.write("\n");
          this.atLineStart = true;
        }
        return undefined;
      }
      case "tool_execution_start": {
        const tool = str(data.tool) || "tool";
        const arg = summarizeArgs(data.args);
        this.tools.set(str(data.tool_call_id), { tool, arg });
        if (!this.io.json) this.line(`[tool] ${tool}${arg ? " " + arg : ""}`);
        return undefined;
      }
      case "tool_execution_end": {
        if (!this.io.json) {
          const known = this.tools.get(str(data.tool_call_id));
          const name = known ? `${known.tool}${known.arg ? " " + known.arg : ""}` : str(data.tool) || "tool";
          const ok = data.ok === true;
          let text = `[tool] ${name} ${ok ? "ok" : "failed"} ${num(data.duration_ms)} ms`;
          const summary = str(data.summary);
          if (!ok && summary) text += `: ${clip(summary, 120)}`;
          this.line(text);
        }
        return undefined;
      }
      case "guard_notice": {
        if (!this.io.json) {
          const kind = str(data.kind);
          const detail = str(data.detail);
          this.line(`[guard] ${kind}${kind && detail ? ": " : ""}${detail}`);
        }
        return undefined;
      }
      case "error": {
        if (!this.atLineStart && !this.io.json) {
          this.io.stdout.write("\n");
          this.atLineStart = true;
        }
        this.io.stderr.write(formatError(str(data.code) || "E_INTERNAL", str(data.message), str(data.hint)));
        if (!this.io.json && this.sessionId) this.io.stderr.write(`session: ${this.sessionId}\n`);
        return { exitCode: EXIT_ERROR, sessionId: this.sessionId, stopReason: "error" };
      }
      case "turn_end": {
        const stopReason = str(data.stop_reason) || "end";
        if (!this.atLineStart && !this.io.json) {
          this.io.stdout.write("\n");
          this.atLineStart = true;
        }
        if (!this.io.json) {
          const sid = str(ev.session_id) || this.sessionId || "";
          this.io.stderr.write(`session: ${sid}\n`);
          this.io.stderr.write(formatUsage(data.usage) + "\n");
          if (stopReason === "clarify") {
            this.io.stderr.write(
              `the agent is asking a question; answer with: trellis chat ${this.opts.agent} --session ${sid} "<reply>"\n`,
            );
          } else if (exitCodeForStop(stopReason) === EXIT_ASKING) {
            this.io.stderr.write(
              `stopped: ${stopReason}; the agent is asking how to go on: trellis chat ${this.opts.agent} --session ${sid} "<reply>"\n`,
            );
          } else if (stopReason === "cancelled") {
            this.io.stderr.write("stopped: cancelled\n");
          } else if (stopReason !== "end") {
            this.io.stderr.write(`stopped: ${stopReason}\n`);
          }
        }
        return { exitCode: exitCodeForStop(stopReason), sessionId: str(ev.session_id) || this.sessionId, stopReason };
      }
      default:
        return undefined;
    }
  }
}

export type InterruptAction = "cancel" | "exit";

/**
 * Ctrl-C policy: the first Ctrl-C cancels the running turn (chat.cancel); a second Ctrl-C, or a Ctrl-C with no
 * turn running, exits. Kept free of process signals so it can be tested directly on every OS.
 */
export class InterruptController {
  private current: ChatTurn | null = null;

  setTurn(turn: ChatTurn | null): void {
    this.current = turn;
  }

  onInterrupt(): InterruptAction {
    const turn = this.current;
    if (turn && !turn.finished && !turn.cancelRequested) {
      turn.cancel();
      return "cancel";
    }
    return "exit";
  }
}

export async function runTurn(
  peer: JsonRpcPeer,
  io: CliIO,
  opts: TurnOptions,
  controller?: InterruptController,
): Promise<TurnOutcome> {
  const turn = new ChatTurn(peer, io, opts);
  controller?.setTurn(turn);
  try {
    return await turn.run();
  } finally {
    controller?.setTurn(null);
  }
}

export interface ReplOptions {
  agent: string;
  sessionId?: string;
  model?: string;
  input: Readable;
  /** Treat input as a terminal (readline line editing, Ctrl-C arrives as a readline SIGINT). */
  terminal: boolean;
  controller: InterruptController;
  /** Called when Ctrl-C asks to quit while a turn is running. */
  onExit?: () => void;
  /**
   * Installs a process SIGINT handler and returns its remover (kill -INT from outside). The REPL owns every Ctrl-C
   * source while it runs; callers must not install their own SIGINT handler next to it.
   */
  onSigint?: (handler: () => void) => () => void;
}

/**
 * Interrupts closer together than this are one Ctrl-C seen twice (readline's keypress SIGINT and a process
 * SIGINT), never two presses: a person cannot press Ctrl-C twice within 50 ms.
 */
export const CTRL_C_COALESCE_MS = 50;

/** Line REPL: one turn per line, the session carries over between lines. Resolves with the exit code. */
export async function runRepl(peer: JsonRpcPeer, io: CliIO, opts: ReplOptions): Promise<number> {
  const rl = readline.createInterface({
    input: opts.input,
    output: opts.terminal ? (io.stdout as NodeJS.WritableStream) : undefined,
    terminal: opts.terminal,
    prompt: "> ",
  });
  let sessionId = opts.sessionId;
  let exitCode = EXIT_OK;
  let quitting = false;
  let busy = false;

  const prompt = (): void => {
    if (!io.json && !quitting) {
      if (opts.terminal) rl.prompt();
      else io.stdout.write("> ");
    }
  };

  // One handler for every Ctrl-C source, so one press is one interrupt: the first cancels the running turn
  // (chat.cancel), a second press (or one with no turn running) exits.
  let lastCtrlC = Number.NEGATIVE_INFINITY;
  const ctrlC = (): void => {
    const now = performance.now();
    if (now - lastCtrlC < CTRL_C_COALESCE_MS) return;
    lastCtrlC = now;
    if (opts.controller.onInterrupt() === "exit") {
      quitting = true;
      exitCode = EXIT_CANCELLED;
      rl.close();
      if (busy) opts.onExit?.();
    }
  };
  rl.on("SIGINT", ctrlC);
  const removeSigint = opts.onSigint?.(ctrlC);

  try {
    if (!io.json) {
      io.stderr.write(`chatting with ${opts.agent}; one turn per line, Ctrl-C cancels a turn, Ctrl-D or /exit quits\n`);
    }
    prompt();
    for await (const raw of rl) {
      const text = raw.trim();
      if (text === "/exit" || text === "/quit") break;
      if (text.length === 0) {
        prompt();
        continue;
      }
      busy = true;
      const outcome = await runTurn(peer, io, { agent: opts.agent, text, sessionId, model: opts.model }, opts.controller);
      busy = false;
      if (outcome.sessionId) sessionId = outcome.sessionId;
      if (quitting || peer.isClosed) {
        if (peer.isClosed) exitCode = EXIT_ERROR;
        break;
      }
      prompt();
    }
  } finally {
    rl.close();
    removeSigint?.();
  }
  return exitCode;
}
