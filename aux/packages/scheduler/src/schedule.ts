// Schedule parsing and next-run calculation for @trellis/scheduler.
// Specification references:
// - docs/spec/01-prd.md E06-S02 (cron expression, interval, one-shot, time zone)
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 5 (cron lives in aux)

export class ScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleError";
  }
}

export interface CronField {
  values: number[];
  set: Set<number>;
  wildcard: boolean;
}

export interface CronSchedule {
  kind: "cron";
  spec: string;
  minute: CronField;
  hour: CronField;
  dom: CronField;
  month: CronField;
  dow: CronField;
}

export interface IntervalSchedule {
  kind: "interval";
  spec: string;
  intervalMs: number;
}

export interface OneShotSchedule {
  kind: "once";
  spec: string;
  /** Epoch ms when the timestamp has an explicit UTC offset or Z; null when local to tz. */
  instantMs: number | null;
  localParts: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    ms: number;
  } | null;
}

export type ParsedSchedule = CronSchedule | IntervalSchedule | OneShotSchedule;

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DOW_NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const MAX_DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const DURATION_UNITS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

const dtfCache = new Map<string, Intl.DateTimeFormat>();

/** Validate an IANA time zone via Intl.DateTimeFormat and return a cached formatter. */
export function getTimeZoneFormatter(tz: string): Intl.DateTimeFormat {
  if (typeof tz !== "string" || tz.trim() === "") {
    throw new ScheduleError(`invalid time zone: ${JSON.stringify(tz)}`);
  }
  const cached = dtfCache.get(tz);
  if (cached !== undefined) return cached;
  try {
    const dtf = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    // Probe once so non-canonical or invalid zones fail loudly right away.
    dtf.formatToParts(0);
    dtfCache.set(tz, dtf);
    return dtf;
  } catch (err) {
    throw new ScheduleError(
      `invalid time zone ${JSON.stringify(tz)}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Validate an IANA time zone name; throws ScheduleError if unsupported. */
export function validateTimeZone(tz: string): void {
  getTimeZoneFormatter(tz);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return MAX_DAYS_IN_MONTH[month]!;
}

function dayOfWeek(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function parseAtom(
  raw: string,
  min: number,
  max: number,
  names: Record<string, number> | null,
  fieldName: string,
): number {
  const lower = raw.toLowerCase();
  if (names !== null && Object.prototype.hasOwnProperty.call(names, lower)) {
    return names[lower]!;
  }
  if (!/^\d+$/.test(raw)) {
    throw new ScheduleError(`invalid ${fieldName} value ${JSON.stringify(raw)}`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ScheduleError(`${fieldName} value ${n} out of range ${min}..${max}`);
  }
  return n;
}

function parseCronField(
  expr: string,
  min: number,
  max: number,
  names: Record<string, number> | null,
  fieldName: string,
  mapValue?: (v: number) => number,
): CronField {
  if (expr === "") {
    throw new ScheduleError(`empty ${fieldName} field`);
  }
  const wildcard = expr === "*";
  const parts = expr.split(",");
  const set = new Set<number>();

  for (const part of parts) {
    if (part === "") {
      throw new ScheduleError(`empty item in ${fieldName} list ${JSON.stringify(expr)}`);
    }
    const slashIdx = part.indexOf("/");
    let rangeStr = part;
    let step = 1;
    if (slashIdx !== -1) {
      if (part.indexOf("/", slashIdx + 1) !== -1) {
        throw new ScheduleError(`invalid step syntax in ${fieldName}: ${JSON.stringify(part)}`);
      }
      rangeStr = part.slice(0, slashIdx);
      const stepStr = part.slice(slashIdx + 1);
      if (!/^\d+$/.test(stepStr)) {
        throw new ScheduleError(`invalid step in ${fieldName}: ${JSON.stringify(part)}`);
      }
      step = Number(stepStr);
      if (!Number.isInteger(step) || step <= 0) {
        throw new ScheduleError(`step must be >= 1 in ${fieldName}: ${JSON.stringify(part)}`);
      }
    }

    let start: number;
    let end: number;
    if (rangeStr === "*") {
      start = min;
      end = max;
    } else if (rangeStr.includes("-")) {
      const dashIdx = rangeStr.indexOf("-");
      if (rangeStr.indexOf("-", dashIdx + 1) !== -1) {
        throw new ScheduleError(`invalid range in ${fieldName}: ${JSON.stringify(part)}`);
      }
      const left = rangeStr.slice(0, dashIdx);
      const right = rangeStr.slice(dashIdx + 1);
      if (left === "" || right === "") {
        throw new ScheduleError(`invalid range in ${fieldName}: ${JSON.stringify(part)}`);
      }
      start = parseAtom(left, min, max, names, fieldName);
      end = parseAtom(right, min, max, names, fieldName);
      if (start > end) {
        throw new ScheduleError(`range start > end in ${fieldName}: ${JSON.stringify(part)}`);
      }
    } else {
      start = parseAtom(rangeStr, min, max, names, fieldName);
      end = slashIdx !== -1 ? max : start;
    }

    for (let v = start; v <= end; v += step) {
      set.add(mapValue ? mapValue(v) : v);
    }
  }

  const values = [...set].sort((a, b) => a - b);
  return { values, set, wildcard };
}

function parseInterval(spec: string): IntervalSchedule {
  const rest = spec.slice(5).trim();
  if (rest === "") {
    throw new ScheduleError(`invalid interval spec ${JSON.stringify(spec)}: missing duration`);
  }
  const tokenRe = /(\d+)(ms|s|m|h|d|w)/gi;
  let totalMs = 0;
  let lastIndex = 0;
  let matched = false;
  for (const m of rest.matchAll(tokenRe)) {
    const gap = rest.slice(lastIndex, m.index).trim();
    if (gap !== "") {
      throw new ScheduleError(`invalid interval spec ${JSON.stringify(spec)}`);
    }
    matched = true;
    const qty = Number(m[1]);
    const unit = m[2]!.toLowerCase();
    const mult = DURATION_UNITS[unit]!;
    totalMs += qty * mult;
    lastIndex = m.index! + m[0].length;
  }
  if (!matched || rest.slice(lastIndex).trim() !== "" || !Number.isSafeInteger(totalMs) || totalMs <= 0) {
    throw new ScheduleError(`invalid interval spec ${JSON.stringify(spec)}: expected positive duration like "every 30m"`);
  }
  return { kind: "interval", spec, intervalMs: totalMs };
}

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/;

function parseOneShot(spec: string): OneShotSchedule {
  const m = ISO_RE.exec(spec);
  if (!m) {
    throw new ScheduleError(`invalid one-shot ISO timestamp ${JSON.stringify(spec)}`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] !== undefined ? Number(m[6]) : 0;
  const ms = m[7] !== undefined ? Number(m[7].padEnd(3, "0")) : 0;
  const zone = m[8];

  if (month < 1 || month > 12) {
    throw new ScheduleError(`invalid month in ISO timestamp ${JSON.stringify(spec)}`);
  }
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new ScheduleError(`invalid day ${day} for ${year}-${String(month).padStart(2, "0")} in ${JSON.stringify(spec)}`);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    throw new ScheduleError(`invalid time in ISO timestamp ${JSON.stringify(spec)}`);
  }

  if (zone !== undefined) {
    let offsetMs = 0;
    if (zone !== "Z") {
      const sign = zone[0] === "+" ? 1 : -1;
      const offH = Number(zone.slice(1, 3));
      const offM = Number(zone.slice(4, 6));
      if (offH > 23 || offM > 59) {
        throw new ScheduleError(`invalid UTC offset in ISO timestamp ${JSON.stringify(spec)}`);
      }
      offsetMs = sign * (offH * 60 + offM) * 60_000;
    }
    const instantMs = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMs;
    return { kind: "once", spec, instantMs, localParts: null };
  }

  return {
    kind: "once",
    spec,
    instantMs: null,
    localParts: { year, month, day, hour, minute, second, ms },
  };
}

/** Parse a cron expression, `every <duration>` interval, or ISO 8601 one-shot timestamp. */
export function parseSchedule(spec: string, tz = "UTC"): ParsedSchedule {
  validateTimeZone(tz);
  if (typeof spec !== "string") {
    throw new ScheduleError(`schedule spec must be a string`);
  }
  const trimmed = spec.trim();
  if (trimmed === "") {
    throw new ScheduleError(`schedule spec must not be empty`);
  }

  if (/^every(?:\s|$)/i.test(trimmed)) {
    return parseInterval(trimmed);
  }

  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    return parseOneShot(trimmed);
  }

  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    throw new ScheduleError(
      `invalid schedule spec ${JSON.stringify(spec)}: expected 5-field cron, "every <duration>", or ISO timestamp`,
    );
  }

  const minute = parseCronField(fields[0]!, 0, 59, null, "minute");
  const hour = parseCronField(fields[1]!, 0, 23, null, "hour");
  const dom = parseCronField(fields[2]!, 1, 31, null, "day-of-month");
  const month = parseCronField(fields[3]!, 1, 12, MONTH_NAMES, "month");
  const dow = parseCronField(fields[4]!, 0, 7, DOW_NAMES, "day-of-week", (v) => (v === 7 ? 0 : v));

  if (dow.wildcard) {
    let anyPossible = false;
    for (const m of month.values) {
      const cap = MAX_DAYS_IN_MONTH[m]!;
      for (const d of dom.values) {
        if (d <= cap) {
          anyPossible = true;
          break;
        }
      }
      if (anyPossible) break;
    }
    if (!anyPossible) {
      throw new ScheduleError(`cron spec ${JSON.stringify(spec)} can never match any calendar date`);
    }
  }

  return { kind: "cron", spec: trimmed, minute, hour, dom, month, dow };
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getLocalParts(ms: number, dtf: Intl.DateTimeFormat): LocalParts {
  const parts = dtf.formatToParts(ms);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const p of parts) {
    switch (p.type) {
      case "year":
        year = Number(p.value);
        break;
      case "month":
        month = Number(p.value);
        break;
      case "day":
        day = Number(p.value);
        break;
      case "hour":
        hour = Number(p.value);
        break;
      case "minute":
        minute = Number(p.value);
        break;
      case "second":
        second = Number(p.value);
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

function localOffsetMs(ms: number, dtf: Intl.DateTimeFormat): number {
  const p = getLocalParts(ms, dtf);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * Resolve a local wall-clock timestamp in `tz` to all matching UTC epoch ms (sorted ascending).
 * Returns [] inside a DST spring-forward gap, [t] normally, and [tEarly, tLate] inside a DST fall-back overlap.
 */
function resolveLocalToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  dtf: Intl.DateTimeFormat,
): number[] {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  let t0 = utcGuess - localOffsetMs(utcGuess, dtf);
  t0 = utcGuess - localOffsetMs(t0, dtf);

  const probes = [t0 - 3 * 3_600_000, t0, t0 + 3 * 3_600_000];
  const matches = new Set<number>();
  for (const probe of probes) {
    const cand = utcGuess - localOffsetMs(probe, dtf);
    const p = getLocalParts(cand, dtf);
    if (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute &&
      p.second === second
    ) {
      matches.add(cand);
    }
  }
  return [...matches].sort((a, b) => a - b);
}

function matchesCronDay(cron: CronSchedule, year: number, month: number, day: number): boolean {
  const domMatch = cron.dom.set.has(day);
  const dowMatch = cron.dow.set.has(dayOfWeek(year, month, day));
  if (!cron.dom.wildcard && !cron.dow.wildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

function toEpochMs(after: Date | number | string): number {
  if (after instanceof Date) {
    const ms = after.getTime();
    if (!Number.isFinite(ms)) throw new ScheduleError("after Date is invalid");
    return ms;
  }
  if (typeof after === "number") {
    if (!Number.isFinite(after)) throw new ScheduleError(`after timestamp is invalid: ${after}`);
    return after;
  }
  if (typeof after === "string") {
    const ms = Date.parse(after);
    if (!Number.isFinite(ms)) throw new ScheduleError(`after timestamp is invalid: ${JSON.stringify(after)}`);
    return ms;
  }
  throw new ScheduleError("after must be a Date, epoch ms, or ISO string");
}

function nextCron(afterMs: number, cron: CronSchedule, dtf: Intl.DateTimeFormat): Date {
  const start = getLocalParts(afterMs, dtf);
  let year = start.year;
  let month = start.month;
  let day = start.day;
  const maxYear = year + 400;

  while (year <= maxYear) {
    if (!cron.month.set.has(month)) {
      const nextMonth = cron.month.values.find((m) => m > month);
      if (nextMonth !== undefined) {
        month = nextMonth;
      } else {
        year += 1;
        month = cron.month.values[0]!;
      }
      day = 1;
      continue;
    }

    const dim = daysInMonth(year, month);
    if (day > dim) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      day = 1;
      continue;
    }

    if (!matchesCronDay(cron, year, month, day)) {
      day += 1;
      continue;
    }

    const isStartDay = year === start.year && month === start.month && day === start.day;
    let bestForDay: number | null = null;
    for (const h of cron.hour.values) {
      // On the starting day, allow up to 3h behind local hour to catch a second DST fall-back pass.
      if (isStartDay && h < start.hour - 3) continue;
      for (const m of cron.minute.values) {
        const instants = resolveLocalToUtc(year, month, day, h, m, 0, dtf);
        if (instants.length === 0) continue;
        if (!cron.hour.wildcard) {
          if (instants[0]! > afterMs) return new Date(instants[0]!);
        } else {
          if (instants[0]! > afterMs && bestForDay === null) {
            return new Date(instants[0]!);
          }
          for (const t of instants) {
            if (t > afterMs && (bestForDay === null || t < bestForDay)) {
              bestForDay = t;
            }
          }
        }
      }
    }
    if (bestForDay !== null) return new Date(bestForDay);

    day += 1;
  }

  throw new ScheduleError(`cron spec ${JSON.stringify(cron.spec)} did not match within 400 years`);
}

/**
 * Compute the next run strictly after `after` for a parsed or raw schedule spec in IANA `tz`.
 * Returns `null` when a one-shot timestamp is at or before `after` (or falls in a DST gap).
 */
export function next(after: Date | number | string, spec: string | ParsedSchedule, tz = "UTC"): Date | null {
  const afterMs = toEpochMs(after);
  const dtf = getTimeZoneFormatter(tz);
  const parsed = typeof spec === "string" ? parseSchedule(spec, tz) : spec;

  if (parsed.kind === "interval") {
    return new Date(afterMs + parsed.intervalMs);
  }

  if (parsed.kind === "once") {
    if (parsed.instantMs !== null) {
      return parsed.instantMs > afterMs ? new Date(parsed.instantMs) : null;
    }
    const p = parsed.localParts!;
    const instants = resolveLocalToUtc(p.year, p.month, p.day, p.hour, p.minute, p.second, dtf);
    if (instants.length === 0) {
      throw new ScheduleError(
        `one-shot timestamp ${JSON.stringify(parsed.spec)} does not exist in ${tz} (DST gap)`,
      );
    }
    const target = instants[0]! + p.ms;
    return target > afterMs ? new Date(target) : null;
  }

  return nextCron(afterMs, parsed, dtf);
}
