// Structured aux logs (card T103 steps 1-2).
// Specification references:
// - docs/spec/01-prd.md E18-S06: structured logs with no user content at INFO and above; the log lint test finds
//   no message bodies at INFO+; the full error chain is logged for network errors.
// - docs/spec/05-design.md section 4 row `log.tail` (`since`, `level` -> lines): the record format, level and
//   since filters shared by the minion handler (aux-node logtail.ts) and `trellis logs` (cli logs.ts).
// - .specify/memory/constitution.md VII: logs are structured JSON with no secrets.
//
// A record is one JSON object per line: {ts, level, msg, ...fields}. `msg` is a stable message id
// ("fleet.dial_failed"), never free text. Fields named text, body, prompt, content, args or result carry user
// content; at INFO and above they are refused (dropped, their names listed in `refused`). Error values are
// serialized with their whole cause / AggregateError chain.

import fs from "node:fs";
import path from "node:path";
import { DEFAULT_MAX_WARN_GROUPS, WarnGroups, type WarningGroup } from "./warn_groups.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";
export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

/** Field names that carry user content; refused at INFO and above. */
export const USER_CONTENT_FIELDS = ["text", "body", "prompt", "content", "args", "result"] as const;
const USER_FIELDS: ReadonlySet<string> = new Set(USER_CONTENT_FIELDS);

export interface LogRecord {
  ts: string;
  level: LogLevel;
  msg: string;
  [field: string]: unknown;
}

export type LogFields = Record<string, unknown>;
export type LogSink = (rec: LogRecord) => void;

export function levelRank(l: LogLevel): number {
  return LOG_LEVELS.indexOf(l);
}

export function isLogLevel(s: unknown): s is LogLevel {
  return typeof s === "string" && (LOG_LEVELS as readonly string[]).includes(s);
}

/** Parses a level name (case-insensitive; "warning" is "warn"). Throws on an unknown name. */
export function parseLevel(s: string): LogLevel {
  const l = s.trim().toLowerCase();
  const v = l === "warning" ? "warn" : l;
  if (!isLogLevel(v)) throw new Error(`unknown log level ${JSON.stringify(s)} (want ${LOG_LEVELS.join(", ")})`);
  return v;
}

// ---- errors -----------------------------------------------------------------------------------------------

export interface ErrorInfo {
  name: string;
  message: string;
  code?: string | number;
  errno?: number;
  syscall?: string;
  address?: string;
  port?: number;
  hostname?: string;
}

const MAX_CHAIN = 32;

function errorInfo(e: unknown): ErrorInfo {
  if (!(e instanceof Error)) return { name: typeof e, message: String(e) };
  const info: ErrorInfo = { name: e.name, message: e.message };
  const x = e as Error & Record<string, unknown>;
  if (typeof x.code === "string" || typeof x.code === "number") info.code = x.code;
  if (typeof x.errno === "number") info.errno = x.errno;
  if (typeof x.syscall === "string") info.syscall = x.syscall;
  if (typeof x.address === "string") info.address = x.address;
  if (typeof x.port === "number") info.port = x.port;
  if (typeof x.hostname === "string") info.hostname = x.hostname;
  return info;
}

/** The full error chain, depth first: the error, its cause chain, and every AggregateError member. */
export function errorChain(err: unknown): ErrorInfo[] {
  const out: ErrorInfo[] = [];
  const seen = new Set<unknown>();
  const visit = (e: unknown): void => {
    if (out.length >= MAX_CHAIN || e === undefined || e === null || seen.has(e)) return;
    seen.add(e);
    out.push(errorInfo(e));
    if (!(e instanceof Error)) return;
    if (e instanceof AggregateError && Array.isArray(e.errors)) for (const m of e.errors) visit(m);
    visit((e as { cause?: unknown }).cause);
  };
  visit(err);
  return out;
}

/** An Error as a JSON-safe value: the top error's fields plus `chain` (the whole chain, top first). */
export function serializeError(err: unknown): ErrorInfo & { chain: ErrorInfo[] } {
  const chain = errorChain(err);
  return { ...(chain[0] ?? { name: "Error", message: "" }), chain };
}

// ---- records ----------------------------------------------------------------------------------------------

/** Drops user-content fields from a record at INFO and above (listing them in `refused`). */
export function redactRecord(rec: LogRecord): LogRecord {
  if (levelRank(rec.level) < levelRank("info")) return rec;
  let refused: string[] | undefined;
  const out: LogRecord = { ts: rec.ts, level: rec.level, msg: rec.msg };
  for (const [k, v] of Object.entries(rec)) {
    if (k === "ts" || k === "level" || k === "msg" || k === "refused") continue;
    if (USER_FIELDS.has(k)) (refused ??= []).push(k);
    else out[k] = v;
  }
  const prior = Array.isArray(rec.refused) ? rec.refused.filter((x): x is string => typeof x === "string") : [];
  if (refused || prior.length) out.refused = [...new Set([...prior, ...(refused ?? [])])];
  return out;
}

/** Parses one JSON log line; undefined when it is not a record. */
export function parseLogLine(line: string): LogRecord | undefined {
  const t = line.trim();
  if (!t.startsWith("{")) return undefined;
  try {
    const v = JSON.parse(t) as Record<string, unknown>;
    if (typeof v.ts !== "string" || !isLogLevel(v.level) || typeof v.msg !== "string") return undefined;
    return v as LogRecord;
  } catch {
    return undefined;
  }
}

function fmtValue(v: unknown): string {
  if (typeof v === "string") return /^[\w.:/@+-]+$/.test(v) ? v : JSON.stringify(v);
  return JSON.stringify(v) ?? String(v);
}

/** One human line: `<ts> <LEVEL> <msg> k=v ...`. */
export function formatRecord(rec: LogRecord): string {
  const parts = [rec.ts, rec.level.toUpperCase().padEnd(5), rec.msg];
  for (const [k, v] of Object.entries(rec)) {
    if (k === "ts" || k === "level" || k === "msg") continue;
    parts.push(`${k}=${fmtValue(v)}`);
  }
  return parts.join(" ");
}

export interface RecordFilter {
  /** Keep records at or after this epoch ms. */
  sinceMs?: number;
  /** Keep records at or above this level (default debug: all). */
  level?: LogLevel;
}

export function filterRecords(recs: Iterable<LogRecord>, f: RecordFilter): LogRecord[] {
  const min = levelRank(f.level ?? "debug");
  const out: LogRecord[] = [];
  for (const r of recs) {
    if (levelRank(r.level) < min) continue;
    if (f.sinceMs !== undefined) {
      const t = Date.parse(r.ts);
      if (!(t >= f.sinceMs)) continue;
    }
    out.push(r);
  }
  return out;
}

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** `--since`: a duration back from now ("90s", "10m", "2h", "1d") or an absolute timestamp. Epoch ms. */
export function parseSince(s: string, nowMs: number = Date.now()): number {
  const t = s.trim();
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(t);
  if (m) return nowMs - Number(m[1]) * UNIT_MS[m[2]];
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) {
    const abs = Date.parse(t);
    if (!Number.isNaN(abs)) return abs;
  }
  throw new Error(`bad since ${JSON.stringify(s)} (want a duration like 10m, 2h, 1d or a timestamp)`);
}

// ---- sinks ------------------------------------------------------------------------------------------------

/** A sink writing one JSON line per record to a stream (default stderr). */
export function streamSink(out: { write(s: string): unknown } = process.stderr): LogSink {
  return (rec) => {
    out.write(JSON.stringify(rec) + "\n");
  };
}

/** A sink appending JSON lines to a file (directory created on first use). */
export function fileSink(file: string): LogSink {
  let ready = false;
  return (rec) => {
    if (!ready) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      ready = true;
    }
    fs.appendFileSync(file, JSON.stringify(rec) + "\n");
  };
}

/** Reads a JSON-lines log file; missing file is empty, non-record lines are skipped. */
export function readLogFile(file: string): LogRecord[] {
  let data: string;
  try {
    data = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const out: LogRecord[] = [];
  for (const line of data.split("\n")) {
    const r = parseLogLine(line);
    if (r) out.push(r);
  }
  return out;
}

/** An in-memory ring of the newest records, the default source for log.tail. */
export class LogRing {
  readonly capacity: number;
  #buf: LogRecord[] = [];
  #groups: WarnGroups;
  readonly sink: LogSink;

  constructor(capacity = 2000, maxWarnGroups = DEFAULT_MAX_WARN_GROUPS) {
    this.capacity = Math.max(1, capacity);
    this.#groups = new WarnGroups(maxWarnGroups);
    this.sink = (rec) => this.push(rec);
  }

  push(rec: LogRecord): void {
    this.#buf.push(rec);
    if (this.#buf.length > this.capacity) this.#buf.splice(0, this.#buf.length - this.capacity);
    this.#groups.push(rec);
  }

  records(f: RecordFilter = {}): LogRecord[] {
    return filterRecords(this.#buf, f);
  }

  groups(f: RecordFilter = {}): WarningGroup[] {
    return this.#groups.list(f);
  }
}

// ---- logger -----------------------------------------------------------------------------------------------

export interface LoggerOptions {
  /** Minimum level written (default info). */
  level?: LogLevel;
  /** Where records go (default one JSON line each on stderr). */
  sinks?: LogSink[];
  /** Base fields added to every record. */
  fields?: LogFields;
  now?: () => Date;
}

function normalize(v: unknown): unknown {
  return v instanceof Error ? serializeError(v) : v;
}

export class Logger {
  readonly level: LogLevel;
  #sinks: LogSink[];
  #fields: LogFields;
  #now: () => Date;

  constructor(opts: LoggerOptions = {}) {
    this.level = opts.level ?? "info";
    this.#sinks = opts.sinks ?? [streamSink()];
    this.#fields = opts.fields ?? {};
    this.#now = opts.now ?? (() => new Date());
  }

  log(level: LogLevel, msg: string, fields?: LogFields): void {
    if (levelRank(level) < levelRank(this.level)) return;
    const rec: LogRecord = { ts: this.#now().toISOString(), level, msg };
    for (const src of [this.#fields, fields ?? {}]) {
      for (const [k, v] of Object.entries(src)) {
        if (k === "ts" || k === "level" || k === "msg") continue;
        rec[k] = normalize(v);
      }
    }
    const out = redactRecord(rec);
    for (const s of this.#sinks) {
      try {
        s(out);
      } catch {
        // A broken sink must not break the caller.
      }
    }
  }

  debug(msg: string, fields?: LogFields): void {
    this.log("debug", msg, fields);
  }
  info(msg: string, fields?: LogFields): void {
    this.log("info", msg, fields);
  }
  warn(msg: string, fields?: LogFields): void {
    this.log("warn", msg, fields);
  }
  error(msg: string, fields?: LogFields): void {
    this.log("error", msg, fields);
  }

  /** A logger with extra base fields and the same level and sinks. */
  child(fields: LogFields): Logger {
    return new Logger({ level: this.level, sinks: this.#sinks, fields: { ...this.#fields, ...fields }, now: this.#now });
  }
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  return new Logger(opts);
}

// ---- lint -------------------------------------------------------------------------------------------------

export interface LintFinding {
  file: string;
  /** Line of the logger call. */
  line: number;
  level: "info" | "warn" | "error";
  field: string;
}

/**
 * Source with comments and string/template text blanked to spaces (template `${...}` code kept), same length,
 * so offsets and line numbers still match the original.
 */
export function blankStringsAndComments(src: string): string {
  const out = src.split("");
  const blank = (i: number) => {
    if (out[i] !== "\n") out[i] = " ";
  };
  // Stack of brace depths for open template-literal substitutions.
  const tmpl: number[] = [];
  let depth = 0;
  let i = 0;
  const n = src.length;
  const inTemplate = (): void => {
    // At the char after a backtick (or after the closing } of a substitution).
    while (i < n) {
      const c = src[i];
      if (c === "\\") {
        blank(i);
        if (i + 1 < n) blank(i + 1);
        i += 2;
      } else if (c === "`") {
        i++;
        return;
      } else if (c === "$" && src[i + 1] === "{") {
        i += 2;
        tmpl.push(depth);
        depth++;
        return;
      } else {
        blank(i);
        i++;
      }
    }
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") blank(i++);
    } else if (c === "/" && d === "*") {
      blank(i++);
      blank(i++);
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) blank(i++);
      if (i < n) {
        blank(i++);
        blank(i++);
      }
    } else if (c === '"' || c === "'") {
      i++;
      while (i < n && src[i] !== c && src[i] !== "\n") {
        if (src[i] === "\\") blank(i++);
        if (i < n) blank(i++);
      }
      i++;
    } else if (c === "`") {
      i++;
      inTemplate();
    } else if (c === "{") {
      depth++;
      i++;
    } else if (c === "}") {
      depth--;
      i++;
      if (tmpl.length && tmpl[tmpl.length - 1] === depth) {
        tmpl.pop();
        inTemplate();
      }
    } else {
      i++;
    }
  }
  return out.join("");
}

const CALL_RE = /(?<![\w$])(?:[\w$]*(?:Log|Logger)|log|logger)\s*\.\s*(info|warn|error)\s*\(/g;
const FIELD_ALT = USER_CONTENT_FIELDS.join("|");
const BARE_KEY_RE = new RegExp(`[{,]\\s*(${FIELD_ALT})\\s*(?=[:,}])`, "g");
const QUOTED_KEY_RE = new RegExp(`[{,]\\s*(["'])(${FIELD_ALT})\\1\\s*:`, "g");

function lineAt(src: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx; i++) if (src.charCodeAt(i) === 10) line++;
  return line;
}

/** Finds logger calls at INFO+ whose arguments carry a user-content field (bare, shorthand or quoted key). */
export function lintSource(src: string, file: string): LintFinding[] {
  const code = blankStringsAndComments(src);
  const found: LintFinding[] = [];
  CALL_RE.lastIndex = 0;
  for (let m = CALL_RE.exec(code); m; m = CALL_RE.exec(code)) {
    const start = m.index + m[0].length;
    let depth = 1;
    let end = start;
    while (end < code.length && depth > 0) {
      const c = code[end];
      if (c === "(") depth++;
      else if (c === ")") depth--;
      end++;
    }
    const argsCode = code.slice(start, end - 1);
    const argsSrc = src.slice(start, end - 1);
    const fields = new Set<string>();
    for (const k of argsCode.matchAll(BARE_KEY_RE)) fields.add(k[1]);
    for (const k of argsSrc.matchAll(QUOTED_KEY_RE)) {
      // The quote must be code (a real quoted key), not text inside a string.
      const q = k.index! + k[0].indexOf(k[1]);
      if (argsCode[q] === k[1]) fields.add(k[2]);
    }
    const line = lineAt(src, m.index);
    for (const field of [...fields].sort()) found.push({ file, line, level: m[1] as LintFinding["level"], field });
  }
  return found;
}

const LINT_EXT = /\.(?:ts|mts|cts|js|mjs|cjs)$/;

/** Lints every non-test source file under the given roots (node_modules skipped). */
export function lintLogCalls(roots: string[]): LintFinding[] {
  const files: string[] = [];
  const walk = (p: string): void => {
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      if (path.basename(p) === "node_modules") return;
      for (const e of fs.readdirSync(p).sort()) walk(path.join(p, e));
    } else if (LINT_EXT.test(p) && !/\.test\.[cm]?[jt]s$/.test(p) && !p.endsWith(".d.ts")) {
      files.push(p);
    }
  };
  for (const r of roots) walk(r);
  return files.flatMap((f) => lintSource(fs.readFileSync(f, "utf8"), f));
}
