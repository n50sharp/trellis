// CLI entrypoint for trellis-aux (`trellis-svc`): runs the core.v1 heartbeat service.
// Specification references:
// - docs/spec/03-architecture.md section 3.1 (line 85, process table row: trellis-aux as trellis-svc)
// - specs/002-m1-one-node/spec.md scenarios 2 and 5 (launch as trellis-svc, READY, heartbeat resilience)
// - docs/spec/05-design.md section 2.1 & 2.2 (Transport, core.hello, health.ping)

import { Socket } from "node:net";
import { parseArgs } from "node:util";

import { DEFAULT_INTERVAL_MS, startNode, writeLogLine } from "./node.ts";

interface CliConfig {
  socket: string;
  intervalMs: number;
}

// Pipes are asynchronous on Windows: exit only after BOTH stdout (READY) and
// stderr (last log lines) have flushed, so a fast fatal exit cannot drop READY.
function exitAfterStderrFlush(code: number): void {
  process.exitCode = code;
  let pending = 2;
  const done = (): void => {
    if (--pending === 0) process.exit(code);
  };
  process.stdout.write("", done);
  process.stderr.write("", done);
  // Fallback if a flush callback is delayed past the shutdown budget.
  setTimeout(() => process.exit(code), 250).unref();
}

function parseCliArgs(argv: string[]): CliConfig {
  const { values } = parseArgs({
    args: argv,
    options: {
      socket: { type: "string" },
      "interval-ms": { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });

  const rawSocket = values.socket ?? process.env.TRELLIS_CORE_SOCKET ?? "";
  const socket = rawSocket.trim();
  if (!socket) {
    throw new Error("missing core socket: pass --socket <path> or set TRELLIS_CORE_SOCKET");
  }

  let intervalMs = DEFAULT_INTERVAL_MS;
  if (values["interval-ms"] !== undefined) {
    const parsed = Number(values["interval-ms"]);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`invalid --interval-ms value: ${values["interval-ms"]}`);
    }
    intervalMs = parsed;
  }

  return { socket, intervalMs };
}

function main(): void {
  let config: CliConfig;
  try {
    config = parseCliArgs(process.argv.slice(2));
  } catch (err: unknown) {
    writeLogLine({
      level: "error",
      msg: "invalid arguments",
      error: err instanceof Error ? err.message : String(err),
      exit_code: 2,
    });
    exitAfterStderrFlush(2);
    return;
  }

  let shuttingDown = false;
  let fatalExited = false;

  // On Windows the core signals shutdown by closing our stdin pipe. Watch it only
  // when stdin really is a pipe: with stdin ignored (NUL) or a file it reads EOF at
  // once, which would stop the service before its first beat.
  const stdinLifeline =
    process.platform === "win32" && process.stdin instanceof Socket && !process.stdin.isTTY;

  const cleanupListeners = (): void => {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
    if (stdinLifeline) {
      process.stdin.removeListener("end", onStdinClose);
      process.stdin.removeListener("close", onStdinClose);
      process.stdin.pause();
    }
  };

  const node = startNode({
    socket: config.socket,
    intervalMs: config.intervalMs,
    onReady: () => {
      process.stdout.write("READY\n");
    },
    onFatal: (info) => {
      if (shuttingDown || fatalExited) {
        return;
      }
      fatalExited = true;
      cleanupListeners();
      exitAfterStderrFlush(info.exitCode);
    },
  });

  const shutdown = (reason: string): void => {
    if (shuttingDown || fatalExited) {
      return;
    }
    shuttingDown = true;
    cleanupListeners();
    writeLogLine({ level: "info", msg: "shutdown requested", reason });

    // Guarantee exit 0 within 2s even if an underlying handle stalls.
    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 1500);
    forceTimer.unref();

    void node.stop().finally(() => {
      clearTimeout(forceTimer);
      exitAfterStderrFlush(0);
    });
  };

  const onSigint = (): void => shutdown("SIGINT");
  const onSigterm = (): void => shutdown("SIGTERM");
  const onStdinClose = (): void => shutdown("stdin_closed");

  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  if (stdinLifeline) {
    process.stdin.resume();
    process.stdin.once("end", onStdinClose);
    process.stdin.once("close", onStdinClose);
  }

  process.on("uncaughtException", (err: Error) => {
    writeLogLine({
      level: "error",
      msg: "uncaught exception",
      error: err.message,
      exit_code: 1,
    });
    cleanupListeners();
    exitAfterStderrFlush(1);
  });

  process.on("unhandledRejection", (reason: unknown) => {
    writeLogLine({
      level: "error",
      msg: "unhandled rejection",
      error: reason instanceof Error ? reason.message : String(reason),
      exit_code: 1,
    });
    cleanupListeners();
    exitAfterStderrFlush(1);
  });
}

main();
