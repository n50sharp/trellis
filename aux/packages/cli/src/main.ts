#!/usr/bin/env node
// `trellis`: the operator CLI over the trellis-aux local API (aux.v1).
// Specification references:
// - schema/v1/aux-api.json (methods agent.*, chat.*, session.*, model.*; `event` notifications)
// - docs/spec/01-prd.md stories E06-S01 (chat, sessions, resume), E06-S05 (model list/set), E27-S01 (agent control)
// - specs/003-m1-agent-thinks/spec.md acceptance scenarios 4 (chat), 7 (model selection), 8 (control, E_STOPPED)
// - docs/spec/05-design.md section 5.1 (error enum; `error: <code>: <message>`, exit 1)
//
// Exit codes: 0 ok; 1 error (any errors.json code); 2 usage error, or a chat turn that stopped on a cap or a
// clarify question (the agent is asking); 3 trellis-aux unreachable; 130 chat turn cancelled with Ctrl-C.

import type { Readable } from "node:stream";
import { parseArgs } from "node:util";

import type { JsonRpcPeer } from "@trellis/aux-sdk";

import {
  EXIT_CANCELLED,
  EXIT_ERROR,
  EXIT_OK,
  InterruptController,
  formatCaughtError,
  formatError,
  runRepl,
  runTurn,
} from "./chat.ts";
import type { CliIO, Out } from "./chat.ts";
import { AuxConnectError, EXIT_CONNECT, connectAux, resolveAuxSocket } from "./client.ts";

export const EXIT_USAGE = 2;

export const USAGE = `usage: trellis <command> [options]

  chat <agent> ["<prompt>"] [--session <id> | --resume <id>] [--model <id>]
                                 one turn (streamed); with no prompt on a terminal, a line REPL
  session list <agent>           sessions of an agent
  session show <agent> <id> [--limit n]
                                 messages of a session
  model list                     the model catalog
  model set <agent> <model> [--session <id>]
                                 set the agent's model (or only this session's)
  agent list                     agents and their state
  agent start|pause|resume|stop|kill <agent>

  every command takes --json (raw result on stdout; for chat, one JSON event per line)

exit: 0 ok, 1 error, 2 usage or the agent is asking (cap/clarify), 3 trellis-aux unreachable, 130 cancelled
env: TRELLIS_AUX_SOCKET overrides the aux socket / pipe
`;

export interface Runtime {
  stdout: Out & { isTTY?: boolean };
  stderr: Out;
  stdin: Readable & { isTTY?: boolean };
  env: NodeJS.ProcessEnv;
  /** Opens the aux connection (default connectAux on resolveAuxSocket(env)). */
  connect?: (endpoint: string) => Promise<JsonRpcPeer>;
  /** Installs a Ctrl-C handler, returns its remover (default process.on("SIGINT")). */
  onSigint?: (handler: () => void) => () => void;
  /** Hard exit on a second Ctrl-C (default process.exit). */
  exit?: (code: number) => void;
}

class UsageError extends Error {}

const OPTIONS = {
  json: { type: "boolean" },
  session: { type: "string" },
  resume: { type: "string" },
  model: { type: "string" },
  limit: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

type Parsed = {
  json?: boolean;
  session?: string;
  resume?: string;
  model?: string;
  limit?: string;
  help?: boolean;
};

const SIGNALS = new Set(["pause", "resume", "stop", "kill"]);

function allowOnly(values: Parsed, allowed: string[], cmd: string): void {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || k === "json" || k === "help") continue;
    if (!allowed.includes(k)) throw new UsageError(`${cmd} does not take --${k}`);
  }
}

function need(positionals: string[], count: number, what: string): void {
  if (positionals.length < count) throw new UsageError(`missing ${what}`);
}

function noExtra(positionals: string[], count: number): void {
  if (positionals.length > count) {
    throw new UsageError(`unexpected argument ${JSON.stringify(positionals[count])}`);
  }
}

function pad(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, c.length)));
  return rows
    .map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]!))).join("  ").trimEnd())
    .join("\n") + "\n";
}

function s(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content) {
    if (typeof b === "string") {
      parts.push(b);
      continue;
    }
    if (!b || typeof b !== "object") continue;
    const blk = b as Record<string, unknown>;
    if (blk.type === "text" && typeof blk.text === "string") parts.push(blk.text);
    else if (blk.type === "toolCall") parts.push(`[tool call] ${s(blk.name)}`);
    else if (blk.type === "thinking") continue;
    else if (typeof blk.type === "string") parts.push(`[${blk.type}]`);
  }
  return parts.join("\n");
}

function roleOf(kind: string): string {
  if (kind === "user_msg") return "user";
  if (kind === "assistant_msg") return "assistant";
  return kind;
}

async function readAll(input: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of input) chunks.push(typeof c === "string" ? Buffer.from(c) : (c as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

export async function run(argv: string[], rt: Runtime): Promise<number> {
  let values: Parsed;
  let positionals: string[];
  try {
    const parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    values = parsed.values as Parsed;
    positionals = parsed.positionals;
  } catch (err: unknown) {
    rt.stderr.write(`error: ${(err as Error).message}\n${USAGE}`);
    return EXIT_USAGE;
  }

  if (values.help) {
    rt.stdout.write(USAGE);
    return EXIT_OK;
  }
  const json = values.json === true;
  const io: CliIO = {
    stdout: rt.stdout,
    stderr: rt.stderr,
    json,
    color: rt.stdout.isTTY === true && !rt.env.NO_COLOR,
  };

  // Validate the whole command line before connecting.
  let action: (peer: JsonRpcPeer) => Promise<number>;
  try {
    action = plan(positionals, values, io, rt);
  } catch (err: unknown) {
    if (err instanceof UsageError) {
      rt.stderr.write(`error: ${err.message}\n${USAGE}`);
      return EXIT_USAGE;
    }
    throw err;
  }

  const endpoint = resolveAuxSocket(rt.env);
  let peer: JsonRpcPeer;
  try {
    peer = await (rt.connect ?? connectAux)(endpoint);
  } catch (err: unknown) {
    if (err instanceof AuxConnectError) {
      rt.stderr.write(`error: ${err.message}\n`);
      return EXIT_CONNECT;
    }
    rt.stderr.write(`error: cannot connect to ${endpoint}: ${(err as Error).message}\n`);
    return EXIT_CONNECT;
  }

  try {
    return await action(peer);
  } catch (err: unknown) {
    rt.stderr.write(formatCaughtError(err));
    return EXIT_ERROR;
  } finally {
    peer.close();
  }
}

function printResult(io: CliIO, result: unknown, text: () => string): void {
  io.stdout.write(io.json ? JSON.stringify(result) + "\n" : text());
}

function plan(
  positionals: string[],
  values: Parsed,
  io: CliIO,
  rt: Runtime,
): (peer: JsonRpcPeer) => Promise<number> {
  const [cmd, sub] = positionals;
  if (!cmd) throw new UsageError("missing command");

  switch (cmd) {
    case "chat":
      return planChat(positionals.slice(1), values, io, rt);

    case "session": {
      if (sub === "list") {
        allowOnly(values, [], "session list");
        need(positionals, 3, "<agent>");
        noExtra(positionals, 3);
        const agent = positionals[2]!;
        return async (peer) => {
          const res = await peer.call<{ sessions?: Array<Record<string, unknown>> }>("session.list", { agent });
          printResult(io, res, () => {
            const sessions = res?.sessions ?? [];
            if (sessions.length === 0) return `no sessions for ${agent}\n`;
            return pad([
              ["SESSION", "STARTED", "LAST SEQ", "TITLE"],
              ...sessions.map((x) => [s(x.session_id), s(x.started_at), s(x.last_event_seq), s(x.title)]),
            ]);
          });
          return EXIT_OK;
        };
      }
      if (sub === "show") {
        allowOnly(values, ["limit"], "session show");
        need(positionals, 4, "<agent> <session id>");
        noExtra(positionals, 4);
        const agent = positionals[2]!;
        const session_id = positionals[3]!;
        const params: Record<string, unknown> = { agent, session_id };
        if (values.limit !== undefined) {
          const n = Number(values.limit);
          if (!Number.isInteger(n) || n <= 0) throw new UsageError("--limit must be a positive integer");
          params.limit = n;
        }
        return async (peer) => {
          const res = await peer.call<{ messages?: Array<Record<string, unknown>> }>("session.history", params);
          printResult(io, res, () => {
            const msgs = res?.messages ?? [];
            if (msgs.length === 0) return `no messages in session ${session_id}\n`;
            return msgs
              .map((m) => {
                const model = m.model ? ` (${s(m.model)})` : "";
                return `[${s(m.ts)}] ${roleOf(s(m.kind))}${model}:\n${blockText(m.content)}\n`;
              })
              .join("\n");
          });
          return EXIT_OK;
        };
      }
      throw new UsageError(sub ? `unknown session command ${JSON.stringify(sub)}` : "missing session command");
    }

    case "model": {
      if (sub === "list") {
        allowOnly(values, [], "model list");
        noExtra(positionals, 2);
        return async (peer) => {
          const res = await peer.call<{ models?: Array<Record<string, unknown>> }>("model.list", {});
          printResult(io, res, () => {
            const models = res?.models ?? [];
            if (models.length === 0) return "no models in the catalog\n";
            return pad([
              ["ID", "PROVIDER", "API", "CONTEXT", "MAX OUT", "IN $/MTOK", "OUT $/MTOK"],
              ...models.map((m) => {
                const cost = (m.cost && typeof m.cost === "object" ? m.cost : {}) as Record<string, unknown>;
                return [
                  s(m.id),
                  s(m.provider),
                  s(m.api),
                  s(m.context_window),
                  s(m.max_output),
                  s(cost.input),
                  s(cost.output),
                ];
              }),
            ]);
          });
          return EXIT_OK;
        };
      }
      if (sub === "set") {
        allowOnly(values, ["session"], "model set");
        need(positionals, 4, "<agent> <model>");
        noExtra(positionals, 4);
        const agent = positionals[2]!;
        const model = positionals[3]!;
        const params: Record<string, unknown> = { agent, model, scope: values.session ? "session" : "agent" };
        if (values.session) params.session_id = values.session;
        return async (peer) => {
          const res = await peer.call<{ ok?: boolean }>("model.set", params);
          if (res?.ok === false) {
            rt.stderr.write(formatError("E_INTERNAL", `model.set for ${agent} was not applied`));
            return EXIT_ERROR;
          }
          printResult(io, res, () =>
            values.session
              ? `${agent}: model for session ${values.session} set to ${model}\n`
              : `${agent}: model set to ${model}\n`,
          );
          return EXIT_OK;
        };
      }
      throw new UsageError(sub ? `unknown model command ${JSON.stringify(sub)}` : "missing model command");
    }

    case "agent": {
      if (sub === "list") {
        allowOnly(values, [], "agent list");
        noExtra(positionals, 2);
        return async (peer) => {
          const res = await peer.call<{ agents?: Array<Record<string, unknown>> }>("agent.list", {});
          printResult(io, res, () => {
            const agents = res?.agents ?? [];
            if (agents.length === 0) return "no agents configured\n";
            return pad([
              ["AGENT", "STATE", "MODEL", "SESSIONS", "LAUNCH"],
              ...agents.map((a) => [s(a.agent), s(a.state), s(a.model), s(a.sessions), s(a.launch_id)]),
            ]);
          });
          return EXIT_OK;
        };
      }
      if (sub === "start" || (sub !== undefined && SIGNALS.has(sub))) {
        allowOnly(values, [], `agent ${sub}`);
        need(positionals, 3, "<agent>");
        noExtra(positionals, 3);
        const agent = positionals[2]!;
        if (sub === "start") {
          return async (peer) => {
            const res = await peer.call<{ launch_id?: string }>("agent.start", { agent });
            printResult(io, res, () => `${agent}: started (launch ${s(res?.launch_id)})\n`);
            return EXIT_OK;
          };
        }
        return async (peer) => {
          const res = await peer.call<{ ok?: boolean }>("agent.signal", { agent, signal: sub });
          if (res?.ok === false) {
            if (io.json) io.stdout.write(JSON.stringify(res) + "\n");
            rt.stderr.write(formatError("E_INTERNAL", `${sub} was not applied to ${agent}`));
            return EXIT_ERROR;
          }
          printResult(io, res, () => `${agent}: ${sub} ok\n`);
          return EXIT_OK;
        };
      }
      throw new UsageError(sub ? `unknown agent command ${JSON.stringify(sub)}` : "missing agent command");
    }

    default:
      throw new UsageError(`unknown command ${JSON.stringify(cmd)}`);
  }
}

function planChat(
  args: string[],
  values: Parsed,
  io: CliIO,
  rt: Runtime,
): (peer: JsonRpcPeer) => Promise<number> {
  allowOnly(values, ["session", "resume", "model"], "chat");
  need(args, 1, "<agent>");
  if (values.session && values.resume && values.session !== values.resume) {
    throw new UsageError("--session and --resume name different sessions (they are the same option)");
  }
  const agent = args[0]!;
  const sessionId = values.session ?? values.resume;
  const model = values.model;
  const promptArg = args.slice(1).join(" ");
  const repl = promptArg.length === 0 && rt.stdin.isTTY === true;

  return async (peer) => {
    const controller = new InterruptController();
    const exit = rt.exit ?? ((code: number) => process.exit(code));
    const onSigint =
      rt.onSigint ??
      ((h: () => void) => {
        process.on("SIGINT", h);
        return () => process.removeListener("SIGINT", h);
      });
    if (repl) {
      // The REPL owns Ctrl-C (readline's keypress SIGINT and the process signal, through one handler); a second
      // process handler here would turn one press into cancel + exit.
      return runRepl(peer, io, {
        agent,
        sessionId,
        model,
        input: rt.stdin,
        terminal: true,
        controller,
        onExit: () => exit(EXIT_CANCELLED),
        onSigint,
      });
    }
    const removeSigint = onSigint(() => {
      if (controller.onInterrupt() === "exit") exit(EXIT_CANCELLED);
    });
    try {
      let text = promptArg;
      if (text.length === 0) {
        text = (await readAll(rt.stdin)).trim();
        if (text.length === 0) {
          rt.stderr.write(`error: missing prompt\n${USAGE}`);
          return 2;
        }
      }
      const outcome = await runTurn(peer, io, { agent, text, sessionId, model }, controller);
      return outcome.exitCode;
    } finally {
      removeSigint();
    }
  };
}

function defaultRuntime(): Runtime {
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    env: process.env,
  };
}

if (import.meta.main) {
  run(process.argv.slice(2), defaultRuntime()).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      process.stderr.write(formatCaughtError(err));
      process.exitCode = EXIT_ERROR;
    },
  );
}
