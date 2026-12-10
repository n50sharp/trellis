// Minion side of `log.tail` (card T103 step 4; PRD E18-S06; docs/spec/05-design.md section 4 row `log.tail`:
// `m.<id>.req.log.tail`, O->M request, origin X, `since`, `level` -> lines). Exported for T106 to wire on the
// node: it is transport-agnostic (a subscribe + reply pair is injected), so the same handler serves the fleet
// request inbox once the core delivers it. Lines are JSON log records (aux-sdk log.ts), newest last, with
// user-content fields refused again at INFO+ (defence in depth for records written by other writers).

import { LogRing, filterRecords, parseLevel, parseSince, readLogFile, redactRecord } from "../../aux-sdk/src/log.ts";
import type { LogLevel, LogRecord, RecordFilter } from "../../aux-sdk/src/log.ts";
import { groupWarnings, type WarningGroup } from "../../aux-sdk/src/warn_groups.ts";

export const LOG_TAIL_KIND = "log.tail";
/** Most lines one reply carries (the newest are kept). */
export const LOG_TAIL_MAX_LINES = 1000;

/** log.tail request payload. `since` is a duration resolved on the minion's clock ("10m") or a timestamp. */
export interface LogTailRequest {
  since?: string;
  level?: string;
  limit?: number;
  grouped?: boolean;
}

/** log.tail reply payload: JSON-encoded records, oldest first. */
export interface LogTailReply {
  lines: string[];
  groups?: WarningGroup[];
  truncated?: boolean;
  error?: { code: string; message: string };
}

/** Where records come from: a ring, a JSON-lines file, or any query function. */
export type LogSource = LogRing | { file: string } | ((f: RecordFilter) => LogRecord[] | Promise<LogRecord[]>);

export interface LogTailOptions {
  now?: () => number;
  maxLines?: number;
}

async function query(src: LogSource, f: RecordFilter): Promise<LogRecord[]> {
  if (src instanceof LogRing) return src.records(f);
  if (typeof src === "function") return filterRecords(await src(f), f);
  return filterRecords(readLogFile(src.file), f);
}

async function queryGrouped(src: LogSource, f: RecordFilter): Promise<WarningGroup[]> {
  if (src instanceof LogRing) return src.groups(f);
  return groupWarnings(await query(src, f));
}

function decodePayload(p: unknown): unknown {
  if (typeof p === "string") {
    const t = p.trim();
    if (t.startsWith("{")) return JSON.parse(t);
    return JSON.parse(Buffer.from(t, "base64").toString("utf8"));
  }
  return p;
}

/** Builds the log.tail handler: request payload in, reply payload out (never throws). */
export function createLogTailHandler(src: LogSource, opts: LogTailOptions = {}): (payload: unknown) => Promise<LogTailReply> {
  const now = opts.now ?? Date.now;
  const cap = opts.maxLines ?? LOG_TAIL_MAX_LINES;
  return async (payload) => {
    let filter: RecordFilter;
    let limit = cap;
    let grouped = false;
    try {
      const req = (decodePayload(payload) ?? {}) as LogTailRequest;
      if (typeof req !== "object" || Array.isArray(req)) throw new Error("log.tail payload must be an object");
      const level: LogLevel = req.level === undefined || req.level === "" ? "info" : parseLevel(String(req.level));
      filter = { level };
      if (req.since !== undefined && req.since !== "") filter.sinceMs = parseSince(String(req.since), now());
      if (req.limit !== undefined) {
        if (!Number.isInteger(req.limit) || req.limit < 1) throw new Error("log.tail limit must be a positive integer");
        limit = Math.min(req.limit, cap);
      }
      if (req.grouped !== undefined) {
        if (typeof req.grouped !== "boolean") throw new Error("log.tail grouped must be a boolean");
        grouped = req.grouped;
      }
    } catch (err) {
      return { lines: [], error: { code: "E_BAD_REQUEST", message: err instanceof Error ? err.message : String(err) } };
    }
    try {
      if (grouped) {
        const groups = await queryGrouped(src, filter);
        const kept = groups.length > limit ? groups.slice(0, limit) : groups;
        const reply: LogTailReply = { lines: [], groups: kept };
        if (kept.length < groups.length) reply.truncated = true;
        return reply;
      }
      const recs = await query(src, filter);
      const kept = recs.length > limit ? recs.slice(recs.length - limit) : recs;
      const reply: LogTailReply = { lines: kept.map((r) => JSON.stringify(redactRecord(r))) };
      if (kept.length < recs.length) reply.truncated = true;
      return reply;
    } catch (err) {
      return { lines: [], error: { code: "E_INTERNAL", message: err instanceof Error ? err.message : String(err) } };
    }
  };
}

/** A delivered fleet request as the aux sees it (the shape the node's subscribe callbacks receive). */
export interface InboundRequest {
  header: { corr_id?: string; kind?: string };
  body: unknown;
}

/** The two calls the handler needs from the node's core API; T106 adapts the real one. */
export interface RequestInbox {
  subscribe(kinds: string[], cb: (m: InboundRequest) => void): () => void;
  reply(corrId: string, payload: LogTailReply): Promise<void>;
}

/** Serves log.tail on an inbox until the returned function is called. */
export function attachLogTail(
  inbox: RequestInbox,
  handler: (payload: unknown) => Promise<LogTailReply>,
  onError?: (err: unknown) => void,
): () => void {
  return inbox.subscribe([LOG_TAIL_KIND], (m) => {
    void (async () => {
      try {
        const reply = await handler(m.body);
        if (m.header.corr_id) await inbox.reply(m.header.corr_id, reply);
      } catch (err) {
        onError?.(err);
      }
    })();
  });
}
