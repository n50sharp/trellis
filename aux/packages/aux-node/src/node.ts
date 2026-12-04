// Minimal node service lifecycle, core.v1 heartbeat loop, and health state for trellis-aux.
// Specification references:
// - docs/spec/03-architecture.md section 3.1 (line 85, process table row: trellis-aux as trellis-svc)
// - specs/002-m1-one-node/spec.md scenarios 2 and 5 (launch as trellis-svc, 3 missed beats trigger restart)
// - docs/spec/05-design.md section 2.1 & 2.2 (core.hello, health.ping over Unix socket / named pipe)

import { CoreClient, CoreError, DEFAULT_CLIENT_VERSION } from "@trellis/aux-sdk";

export const DEFAULT_INTERVAL_MS = 5000;
export const DEFAULT_INITIAL_BACKOFF_MS = 250;
export const DEFAULT_MAX_BACKOFF_MS = 5000;
export const DEFAULT_MAX_FAILURES = 3;
export const DEFAULT_CALL_TIMEOUT_MS = 5000;
export const EXIT_CODE_HEARTBEAT_FAILURE = 3;

export type NodeState = "starting" | "ok" | "degraded";
export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  ts: string;
  level: LogLevel;
  msg: string;
  [key: string]: unknown;
}

export interface NodeHealth {
  state: NodeState;
  beats: number;
  lastBeatAt: string | null;
  failures: number;
}

export interface FatalErrorInfo {
  failures: number;
  error: string;
  code?: string;
  exitCode: number;
}

export interface StartNodeOptions {
  socket: string;
  intervalMs?: number;
  clientVersion?: string;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  maxConsecutiveFailures?: number;
  callTimeoutMs?: number;
  onReady?: () => void;
  onFatal?: (info: FatalErrorInfo) => void;
  log?: (entry: LogEntry) => void;
}

export interface NodeHandle {
  health(): NodeHealth;
  stop(): Promise<void>;
}

/**
 * Writes a single structured JSON log line to stderr (never stdout).
 */
export function writeLogLine(entry: Omit<LogEntry, "ts"> & { ts?: string }): void {
  const line: LogEntry = {
    ts: entry.ts ?? new Date().toISOString(),
    ...entry,
  };
  process.stderr.write(JSON.stringify(line) + "\n");
}

/**
 * Computes exponential backoff starting at initialMs and doubling up to maxMs.
 */
export function computeBackoffMs(
  consecutiveFailures: number,
  initialMs = DEFAULT_INITIAL_BACKOFF_MS,
  maxMs = DEFAULT_MAX_BACKOFF_MS,
): number {
  const exp = Math.max(0, Math.floor(consecutiveFailures) - 1);
  return Math.min(initialMs * 2 ** exp, maxMs);
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Settles within ms even when the underlying call never does (a dead pipe that neither answers nor
 * errors), so the heartbeat loop can never hang on one call (D87).
 */
function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new CoreError({ code: "E_UNAVAILABLE", message: `${what} timed out after ${ms}ms`, retryable: true }),
      );
    }, ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function normalizePositiveNumber(value: number | undefined, fallback: number, name: string): number {
  const v = value ?? fallback;
  if (!Number.isFinite(v) || v <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
  return v;
}

/**
 * Starts the aux-node service loop against core.v1 and returns health/stop controls.
 */
export function startNode(opts: StartNodeOptions): NodeHandle {
  const socket = typeof opts.socket === "string" ? opts.socket.trim() : "";
  if (!socket) {
    throw new Error("startNode requires a non-empty socket path or named pipe");
  }

  const intervalMs = normalizePositiveNumber(opts.intervalMs, DEFAULT_INTERVAL_MS, "intervalMs");
  const initialBackoffMs = normalizePositiveNumber(
    opts.initialBackoffMs,
    DEFAULT_INITIAL_BACKOFF_MS,
    "initialBackoffMs",
  );
  const maxBackoffMs = normalizePositiveNumber(
    opts.maxBackoffMs,
    DEFAULT_MAX_BACKOFF_MS,
    "maxBackoffMs",
  );
  const maxConsecutiveFailures = Math.floor(
    normalizePositiveNumber(
      opts.maxConsecutiveFailures,
      DEFAULT_MAX_FAILURES,
      "maxConsecutiveFailures",
    ),
  );
  const callTimeoutMs = normalizePositiveNumber(
    opts.callTimeoutMs,
    DEFAULT_CALL_TIMEOUT_MS,
    "callTimeoutMs",
  );
  const clientVersion = opts.clientVersion ?? DEFAULT_CLIENT_VERSION;
  const emitLog = opts.log ?? ((entry: LogEntry) => writeLogLine(entry));

  const logEvent = (level: LogLevel, msg: string, fields?: Record<string, unknown>): void => {
    emitLog({
      ts: new Date().toISOString(),
      level,
      msg,
      ...(fields ?? {}),
    });
  };

  const client = new CoreClient({
    endpoint: socket,
    clientVersion,
    defaultTimeoutMs: callTimeoutMs,
  });

  const abortController = new AbortController();
  let state: NodeState = "starting";
  let beats = 0;
  let lastBeatAt: string | null = null;
  let failures = 0;
  let stopPromise: Promise<void> | null = null;

  logEvent("info", "starting aux-node", { socket, interval_ms: intervalMs });

  const loopPromise = (async () => {
    let helloDone = false;
    let readyFired = false;
    let loopSeq = 0;

    while (!abortController.signal.aborted) {
      try {
        if (!helloDone) {
          const helloRes = await withDeadline(
            client.hello(
              { client_version: clientVersion, api: ["core.v1"] },
              { signal: abortController.signal, timeoutMs: callTimeoutMs },
            ),
            callTimeoutMs + 1000,
            "core.hello",
          );
          helloDone = true;
          logEvent("info", "core hello ok", {
            core_version: helloRes.core_version,
            node_id: helloRes.node_id,
            role: helloRes.role,
            principal: helloRes.principal,
          });
        }

        loopSeq += 1;
        const pingRes = await withDeadline(
          client.healthPing(
            { loop_seq: loopSeq, status: "ok" },
            { signal: abortController.signal, timeoutMs: callTimeoutMs },
          ),
          callTimeoutMs + 1000,
          "health.ping",
        );
        if (!pingRes || pingRes.ok !== true) {
          throw new CoreError({
            code: "E_UNAVAILABLE",
            message: "health.ping returned ok=false",
            retryable: true,
          });
        }

        const previousFailures = failures;
        failures = 0;
        beats += 1;
        lastBeatAt = new Date().toISOString();
        state = "ok";

        if (!readyFired) {
          readyFired = true;
          logEvent("info", "aux-node ready", { beats });
          opts.onReady?.();
        } else if (previousFailures > 0) {
          logEvent("info", "heartbeat recovered", {
            beats,
            previous_failures: previousFailures,
          });
        }

        await sleepAbortable(intervalMs, abortController.signal);
      } catch (err: unknown) {
        if (abortController.signal.aborted) {
          break;
        }

        failures += 1;
        state = "degraded";
        // The core may have restarted: its new process knows nothing of our old connection, so the next
        // attempt reconnects and says core.hello again before any health.ping (D87).
        helloDone = false;
        const errCode = err instanceof CoreError ? err.code : undefined;
        const errMessage = err instanceof Error ? err.message : String(err);

        if (failures >= maxConsecutiveFailures) {
          logEvent("error", "consecutive heartbeat failures exceeded limit; exiting", {
            failures,
            max_failures: maxConsecutiveFailures,
            exit_code: EXIT_CODE_HEARTBEAT_FAILURE,
            error: errMessage,
            ...(errCode ? { code: errCode } : {}),
          });
          await client.close();
          opts.onFatal?.({
            failures,
            error: errMessage,
            ...(errCode ? { code: errCode } : {}),
            exitCode: EXIT_CODE_HEARTBEAT_FAILURE,
          });
          break;
        }

        const backoffMs = computeBackoffMs(failures, initialBackoffMs, maxBackoffMs);
        logEvent("warn", "heartbeat failed", {
          failures,
          backoff_ms: backoffMs,
          error: errMessage,
          ...(errCode ? { code: errCode } : {}),
        });

        await sleepAbortable(backoffMs, abortController.signal);
      }
    }
  })();

  const stop = (): Promise<void> => {
    if (stopPromise) {
      return stopPromise;
    }
    stopPromise = (async () => {
      if (!abortController.signal.aborted) {
        abortController.abort(new Error("aux-node stopped"));
      }
      await client.close();
      await loopPromise;
      logEvent("info", "aux-node stopped", { beats, state });
    })();
    return stopPromise;
  };

  const health = (): NodeHealth => ({
    state,
    beats,
    lastBeatAt,
    failures,
  });

  return { health, stop };
}
