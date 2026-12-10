// `trellis logs [--on <minion>] [--since 10m] [--level info] [--limit N] [--json]` (card T103 step 3).
// Specification references:
// - docs/spec/01-prd.md E18-S06: `trellis logs --on <minion>` so that logs are safe and reachable.
// - docs/spec/05-design.md section 4 row `log.tail` (`m.<id>.req.log.tail`, O->M request, origin X,
//   `since`, `level` -> lines). With --on, the request goes through the core fleet request path
//   (schema/v1/core-api.json `fleet.request`: the fleet.send parameters, returning the verified reply envelope),
//   and the minion's handler is aux-node logtail.ts. Without --on, the local node's JSON-lines log file is read
//   (env TRELLIS_LOG_FILE overrides the default path).
// Lines print as `<ts> <LEVEL> <msg> k=v ...`, or the raw JSON records with --json. User-content fields are
// refused again at INFO+ before printing.

import { parseArgs } from "node:util";

import {
  filterRecords,
  formatRecord,
  parseLevel,
  parseLogLine,
  parseSince,
  readLogFile,
  redactRecord,
  type LogLevel,
  type LogRecord,
} from "../../aux-sdk/src/log.ts";
import { groupWarnings, type WarningGroup } from "../../aux-sdk/src/warn_groups.ts";

import { EXIT_ERROR, EXIT_OK, type CliIO } from "./chat.ts";
import { UsageError } from "./verbs.ts";

export const LOG_TAIL_KIND = "log.tail";
/** The core method that carries log.tail and returns the minion's reply. */
export const LOG_TAIL_METHOD = "fleet.request";
export const LOG_TAIL_TIMEOUT_MS = 10_000;

export const DEFAULT_LINUX_LOG_FILE = "/var/log/trellis/aux.jsonl";
export const DEFAULT_WINDOWS_LOG_FILE = "C:\\ProgramData\\Trellis\\logs\\aux.jsonl";

export const LOGS_USAGE = "usage: trellis logs [--on <minion>] [--since 10m] [--level info] [--limit N] [--grouped] [--json]";

export function resolveLogFile(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const fromEnv = env.TRELLIS_LOG_FILE?.trim();
  if (fromEnv) return fromEnv;
  return platform === "win32" ? DEFAULT_WINDOWS_LOG_FILE : DEFAULT_LINUX_LOG_FILE;
}

export interface LogsArgs {
  on?: string;
  since?: string;
  level: LogLevel;
  limit?: number;
  grouped?: boolean;
  json: boolean;
}

/** Parses the arguments after `logs`. Throws UsageError. */
export function parseLogsArgs(argv: string[]): LogsArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        on: { type: "string" },
        since: { type: "string" },
        level: { type: "string" },
        limit: { type: "string" },
        grouped: { type: "boolean" },
        json: { type: "boolean" },
      },
    });
  } catch (err) {
    throw new UsageError(`logs: ${err instanceof Error ? err.message : String(err)}\n${LOGS_USAGE}`);
  }
  const v = parsed.values;
  const out: LogsArgs = { level: "info", json: v.json === true };
  if (v.grouped) out.grouped = true;
  if (v.on !== undefined) {
    if (!v.on.trim()) throw new UsageError("logs: --on needs a minion id");
    out.on = v.on.trim();
  }
  if (v.level !== undefined) {
    try {
      out.level = parseLevel(v.level);
    } catch (err) {
      throw new UsageError(`logs: ${(err as Error).message}`);
    }
  }
  if (v.since !== undefined) {
    try {
      parseSince(v.since);
    } catch (err) {
      throw new UsageError(`logs: ${(err as Error).message}`);
    }
    out.since = v.since.trim();
  }
  if (v.limit !== undefined) {
    const n = Number(v.limit);
    if (!Number.isInteger(n) || n < 1) throw new UsageError("logs: --limit must be a positive integer");
    out.limit = n;
  }
  return out;
}

/** The part of the core peer logs needs (JsonRpcPeer satisfies it). */
export interface FleetCaller {
  call<T>(method: string, params?: unknown): Promise<T>;
}

export interface LogsDeps {
  /** Local log file (default resolveLogFile()). */
  logFile?: string;
  now?: () => number;
}

interface TailReply {
  lines?: unknown;
  groups?: unknown;
  truncated?: boolean;
  error?: { code?: string; message?: string };
}

function decodePayload(p: unknown): unknown {
  if (typeof p !== "string") return p;
  const t = p.trim();
  return JSON.parse(t.startsWith("{") ? t : Buffer.from(t, "base64").toString("utf8"));
}

function errText(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && typeof (err as { code: unknown }).code === "string") {
    return `${(err as { code: string }).code}: ${(err as Error).message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

function print(io: CliIO, recs: LogRecord[], json: boolean): void {
  for (const r of recs) {
    const safe = redactRecord(r);
    io.stdout.write((json ? JSON.stringify(safe) : formatRecord(safe)) + "\n");
  }
}

function formatGroupTime(ts: string): string {
  const t = Date.parse(ts);
  if (!Number.isFinite(t)) return ts;
  return new Date(t).toISOString().slice(11, 16);
}

/** Formats one grouped warning as `x14 <first line>  (first 09:12, last 11:40)`. */
export function formatWarningGroup(g: WarningGroup): string {
  const firstLine = formatRecord(redactRecord(g.sample)).split(/\r?\n/, 1)[0];
  return `x${g.count} ${firstLine}  (first ${formatGroupTime(g.first_at)}, last ${formatGroupTime(g.last_at)})`;
}

function printGroups(io: CliIO, groups: WarningGroup[], json: boolean): void {
  for (const g of groups) {
    io.stdout.write((json ? JSON.stringify(g) : formatWarningGroup(g)) + "\n");
  }
}

/** Asks one minion for its log lines over log.tail. */
export async function tailRemote(peer: FleetCaller, a: LogsArgs, io: CliIO): Promise<number> {
  const payload: Record<string, unknown> = { level: a.level };
  if (a.since !== undefined) payload.since = a.since;
  if (a.limit !== undefined) payload.limit = a.limit;
  if (a.grouped) payload.grouped = true;
  let res: { reply?: { payload?: unknown } };
  try {
    res = await peer.call(LOG_TAIL_METHOD, { kind: LOG_TAIL_KIND, to: a.on, payload, timeout_ms: LOG_TAIL_TIMEOUT_MS });
  } catch (err) {
    io.stderr.write(`trellis logs: ${a.on}: ${errText(err)}\n`);
    return EXIT_ERROR;
  }
  let body: TailReply;
  try {
    body = (decodePayload(res?.reply?.payload) ?? {}) as TailReply;
  } catch (err) {
    io.stderr.write(`trellis logs: ${a.on}: bad log.tail reply: ${errText(err)}\n`);
    return EXIT_ERROR;
  }
  if (body.error) {
    io.stderr.write(`trellis logs: ${a.on}: ${body.error.code ?? "E_INTERNAL"}: ${body.error.message ?? ""}\n`);
    return EXIT_ERROR;
  }
  if (a.grouped) {
    const groups = Array.isArray(body.groups) ? (body.groups as WarningGroup[]) : [];
    printGroups(io, groups, a.json);
  } else {
    const recs: LogRecord[] = [];
    for (const l of Array.isArray(body.lines) ? body.lines : []) {
      const r = typeof l === "string" ? parseLogLine(l) : parseLogLine(JSON.stringify(l));
      if (r) recs.push(r);
    }
    print(io, recs, a.json);
  }
  if (body.truncated) io.stderr.write(`trellis logs: ${a.on}: older lines omitted (use --since or --limit)\n`);
  return EXIT_OK;
}

/** Reads this node's own log file. */
export function tailLocal(a: LogsArgs, io: CliIO, deps: LogsDeps = {}): number {
  const file = deps.logFile ?? resolveLogFile();
  const now = (deps.now ?? Date.now)();
  let recs: LogRecord[];
  try {
    recs = readLogFile(file);
  } catch (err) {
    io.stderr.write(`trellis logs: ${file}: ${errText(err)}\n`);
    return EXIT_ERROR;
  }
  recs = filterRecords(recs, { level: a.level, sinceMs: a.since === undefined ? undefined : parseSince(a.since, now) });
  if (a.grouped) {
    let groups = groupWarnings(recs);
    if (a.limit !== undefined && groups.length > a.limit) groups = groups.slice(0, a.limit);
    printGroups(io, groups, a.json);
    return EXIT_OK;
  }
  if (a.limit !== undefined && recs.length > a.limit) recs = recs.slice(recs.length - a.limit);
  print(io, recs, a.json);
  return EXIT_OK;
}

export interface PlannedLogs {
  /** True when the run needs a core peer (--on); local reads need none. */
  remote: boolean;
  run: (peer?: FleetCaller) => Promise<number>;
}

/** Plans `trellis logs <argv>` for the CLI dispatcher (wired in main.ts by a later card). */
export function planLogs(argv: string[], io: CliIO, deps: LogsDeps = {}): PlannedLogs {
  const a = parseLogsArgs(argv);
  if (io.json) a.json = true;
  if (a.on === undefined) return { remote: false, run: async () => tailLocal(a, io, deps) };
  return {
    remote: true,
    run: async (peer) => {
      if (!peer) throw new Error("trellis logs --on needs a core peer");
      return tailRemote(peer, a, io);
    },
  };
}
