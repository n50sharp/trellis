// Warning grouping for Kheira's own warn and error log records (v1.1.1 D8; R188).
// Reuses failureFingerprint and normaliseErrorText from ./fingerprint.ts byte for byte; never add a second normaliser.

import { failureFingerprint } from "./fingerprint.ts";
import { levelRank, redactRecord, type LogLevel, type LogRecord, type RecordFilter } from "./log.ts";
import { isSecretFieldName, maskSecret, redactSensitiveText } from "./redact.ts";

/** Maximum number of distinct warning groups kept in a bounded WarnGroups store (oldest out). */
export const DEFAULT_MAX_WARN_GROUPS = 500;

export type WarningLevel = "warn" | "error";

export interface WarningKey {
  component: string;
  code: string;
  text: string;
}

export interface WarningGroup {
  fp: string;
  level: WarningLevel;
  component: string;
  code: string;
  count: number;
  first_at: string;
  last_at: string;
  sample: LogRecord;
}

export function isWarningLevel(level: LogLevel): level is WarningLevel {
  return level === "warn" || level === "error";
}

function nonEmptyString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

function extractErrorText(rec: LogRecord, code: string): string {
  const err = rec.err;
  if (err && typeof err === "object") {
    const msg = nonEmptyString((err as { message?: unknown }).message);
    if (msg) return msg;
  }
  const direct =
    nonEmptyString(rec.error) ??
    nonEmptyString(rec.message) ??
    nonEmptyString(rec.reason) ??
    nonEmptyString(rec.detail);
  if (direct) return direct;
  return code !== rec.msg ? rec.msg : "";
}

/** Extracts (component, code or message key, masked text) from a warn/error log record. */
export function extractWarningKey(rec: LogRecord): WarningKey {
  const safe = redactRecord(rec);
  const dot = safe.msg.indexOf(".");
  const component = nonEmptyString(safe.component) ?? (dot > 0 ? safe.msg.slice(0, dot) : "");
  const errCode =
    safe.err && typeof safe.err === "object" ? nonEmptyString((safe.err as { code?: unknown }).code) : undefined;
  const code = nonEmptyString(safe.code) ?? nonEmptyString(safe.error_code) ?? errCode ?? safe.msg;
  const rawText = extractErrorText(safe, code);
  return {
    component,
    code,
    text: redactSensitiveText(rawText),
  };
}

/** Computes the D8 warning fingerprint using the shared C12 failureFingerprint. */
export function warningFingerprint(rec: LogRecord): string {
  const key = extractWarningKey(rec);
  return failureFingerprint({
    skill: key.component,
    error_code: key.code,
    error_text: key.text,
  });
}

function maskValue(key: string, value: unknown, depth = 0): unknown {
  if (depth > 8) return value;
  if (typeof value === "string") {
    return isSecretFieldName(key) ? maskSecret(value) : redactSensitiveText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => maskValue(key, item, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = maskValue(k, v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Returns a copy of a LogRecord with user-content fields refused and secret shapes masked. */
export function maskWarningSample(rec: LogRecord): LogRecord {
  const safe = redactRecord(rec);
  const out: LogRecord = {
    ts: safe.ts,
    level: safe.level,
    msg: redactSensitiveText(safe.msg),
  };
  for (const [k, v] of Object.entries(safe)) {
    if (k === "ts" || k === "level" || k === "msg") continue;
    out[k] = maskValue(k, v);
  }
  return out;
}

function pickTimestamp(a: string, b: string, pickMin: boolean): string {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    return pickMin ? (tb < ta ? b : a) : (tb >= ta ? b : a);
  }
  return pickMin ? (b < a ? b : a) : (b >= a ? b : a);
}

/** Bounded (LRU, oldest-out) store of grouped warn/error log records. */
export class WarnGroups {
  readonly maxGroups: number;
  #groups = new Map<string, WarningGroup>();

  constructor(maxGroups = DEFAULT_MAX_WARN_GROUPS) {
    this.maxGroups = Math.max(1, maxGroups);
  }

  get size(): number {
    return this.#groups.size;
  }

  push(rec: LogRecord): WarningGroup | undefined {
    if (!isWarningLevel(rec.level)) return undefined;
    const key = extractWarningKey(rec);
    const fp = failureFingerprint({
      skill: key.component,
      error_code: key.code,
      error_text: key.text,
    });

    const existing = this.#groups.get(fp);
    if (existing) {
      existing.count += 1;
      existing.first_at = pickTimestamp(existing.first_at, rec.ts, true);
      existing.last_at = pickTimestamp(existing.last_at, rec.ts, false);
      if (rec.level === "error") existing.level = "error";
      // Refresh LRU position so active recurring warnings are not evicted as oldest.
      this.#groups.delete(fp);
      this.#groups.set(fp, existing);
      return existing;
    }

    const group: WarningGroup = {
      fp,
      level: rec.level,
      component: key.component,
      code: key.code,
      count: 1,
      first_at: rec.ts,
      last_at: rec.ts,
      sample: maskWarningSample(rec),
    };
    this.#groups.set(fp, group);
    while (this.#groups.size > this.maxGroups) {
      const oldest = this.#groups.keys().next().value;
      if (oldest === undefined) break;
      this.#groups.delete(oldest);
    }
    return group;
  }

  list(f: RecordFilter = {}): WarningGroup[] {
    const minRank = levelRank(f.level ?? "warn");
    const out: WarningGroup[] = [];
    for (const g of this.#groups.values()) {
      if (levelRank(g.level) < minRank) continue;
      if (f.sinceMs !== undefined) {
        const t = Date.parse(g.last_at);
        if (!(t >= f.sinceMs)) continue;
      }
      out.push({ ...g });
    }
    out.sort((a, b) => b.count - a.count || Date.parse(b.last_at) - Date.parse(a.last_at));
    return out;
  }
}

/** Groups an iterable of log records into sorted WarningGroup entries (count descending). */
export function groupWarnings(recs: Iterable<LogRecord>, maxGroups = DEFAULT_MAX_WARN_GROUPS): WarningGroup[] {
  const store = new WarnGroups(maxGroups);
  for (const r of recs) store.push(r);
  return store.list();
}
