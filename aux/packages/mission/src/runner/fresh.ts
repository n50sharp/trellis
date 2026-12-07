// R166 (Kheira v1.0.14; CHANGELOG R166): is the data a command or a page answered with LIVE? Nothing here names an app.
//   - stampMs         a value read as a time: an ISO text, epoch seconds or milliseconds (a number or numeric text)
//   - stampInText     the time a sentence names: an ISO time, or "at HH:MM:SSZ" (today's, or yesterday's when that is still ahead)
//   - ageWords        "12:57Z, over an hour old": what the owner is told about old data
//   - parseStaleAfterS the configured limit (seconds) from text such as an environment value
// The limit is a few minutes (DEFAULT_STALE_AFTER_S); the watch (run.ts #runWatch) and the command way (plan/command_step.ts) both use it.

/** Data whose own time is older than this many seconds is not live (5 minutes). */
export const DEFAULT_STALE_AFTER_S = 300;
/** A moving thing whose reading is identical over this many checks in a row is frozen, not still. */
export const FROZEN_AFTER_CHECKS = 3;

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Epoch seconds from the year 2001 on, epoch milliseconds up to the year 5138: anything smaller is a count, not a time. */
const EPOCH_S_MIN = 1e9;
const EPOCH_MS_MIN = 1e11;
const EPOCH_MS_MAX = 1e14;

/** A value read as a time (ms since the epoch); undefined when it is none. */
export function stampMs(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? fromEpoch(v) : undefined;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (t === "") return undefined;
  if (/^\d+(\.\d+)?$/.test(t)) return fromEpoch(Number(t));
  if (!/^\d{4}-\d\d-\d\d/.test(t)) return undefined;
  const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(t) ? t : `${t.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? ms : undefined;
}

function fromEpoch(n: number): number | undefined {
  if (n >= EPOCH_MS_MIN && n < EPOCH_MS_MAX) return Math.round(n);
  if (n >= EPOCH_S_MIN && n < EPOCH_MS_MIN) return Math.round(n * 1000);
  return undefined;
}

/** The time a sentence names: the first ISO time, else the first "HH:MM(:SS)Z" (the latest such time of day that is not in the future of `now`). */
export function stampInText(text: string, now: number): number | undefined {
  const iso = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/.exec(text);
  if (iso) {
    const ms = stampMs(iso[0].length === 16 ? `${iso[0]}:00` : iso[0]);
    if (ms !== undefined) return ms;
  }
  const clock = /\b(\d\d):(\d\d)(?::(\d\d))?\s?Z\b/.exec(text);
  if (!clock) return undefined;
  const [h, m, s] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)];
  if (h > 23 || m > 59 || s > 59) return undefined;
  const day = new Date(now);
  let at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m, s);
  if (at > now + MIN) at -= 24 * HOUR; // a time of day still ahead is the one from yesterday
  return at;
}

const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);

/** "12:57Z, over an hour old": the time the data is from (with its date when not today's) and how old it is. */
export function ageWords(at: number, now: number): string {
  const age = Math.max(0, now - at);
  const same = new Date(at).toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10);
  const when = same ? `${hhmm(at)}Z` : `${new Date(at).toISOString().slice(0, 10)} ${hhmm(at)}Z`;
  let how: string;
  if (age < MIN) how = "under a minute old";
  else if (age < HOUR) how = `${Math.floor(age / MIN)} minute${Math.floor(age / MIN) === 1 ? "" : "s"} old`;
  else if (age < 2 * HOUR) how = "over an hour old";
  else if (age < 48 * HOUR) how = `over ${Math.floor(age / HOUR)} hours old`;
  else how = `over ${Math.floor(age / (24 * HOUR))} days old`;
  return `${when}, ${how}`;
}

/** True when data stamped `at` is older than `limitS` seconds at `now`. */
export function isOld(at: number | undefined, now: number, limitS: number): boolean {
  return at !== undefined && now - at > limitS * 1000;
}

/** The configured limit in seconds from text (an environment value); undefined when it is not a positive number. */
export function parseStaleAfterS(v: string | undefined): number | undefined {
  const n = Number((v ?? "").trim());
  return v && Number.isFinite(n) && n > 0 ? n : undefined;
}
