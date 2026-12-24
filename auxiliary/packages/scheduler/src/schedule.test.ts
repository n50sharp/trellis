import { test } from "node:test";
import assert from "node:assert/strict";
import { next, parseSchedule, ScheduleError } from "./schedule.ts";

test("parses and evaluates standard 5-field cron lists, ranges, steps, names, */n", () => {
  // Every 15 minutes
  assert.equal(
    next("2026-11-21T10:07:30.000Z", "*/15 * * * *", "UTC")?.toISOString(),
    "2026-11-21T10:15:00.000Z",
  );
  // Exact boundary advances strictly after `after`
  assert.equal(
    next("2026-11-21T10:15:00.000Z", "*/15 * * * *", "UTC")?.toISOString(),
    "2026-11-21T10:30:00.000Z",
  );
  // Lists, ranges with step, month and dow names, Sunday as 7
  const spec = "5,35 9-17/2 * jan,NOV mon-fri,7";
  const parsed = parseSchedule(spec, "UTC");
  assert.equal(parsed.kind, "cron");
  // 2026-11-21 is Saturday (6); next matching is Sunday Nov 22 (dow=0 from 7) at 09:05
  assert.equal(
    next("2026-11-21T12:00:00.000Z", spec, "UTC")?.toISOString(),
    "2026-11-22T09:05:00.000Z",
  );
  // Step with offset: 5/20 -> 5, 25, 45
  assert.equal(
    next("2026-11-21T10:06:00.000Z", "5/20 * * * *", "UTC")?.toISOString(),
    "2026-11-21T10:25:00.000Z",
  );
});

test("classic cron dom/dow OR rule vs single-field restriction", () => {
  // 2026-11-01 is Sunday. 2026-11-02 is Monday. 2026-11-15 is Sunday.
  // Both dom=15 and dow=1 restricted -> matches 15th OR any Monday!
  assert.equal(
    next("2026-11-01T12:00:00.000Z", "0 9 15 * mon", "UTC")?.toISOString(),
    "2026-11-02T09:00:00.000Z",
  );
  assert.equal(
    next("2026-11-14T12:00:00.000Z", "0 9 15 * mon", "UTC")?.toISOString(),
    "2026-11-15T09:00:00.000Z",
  );
  // Only dow restricted (dom is *) -> only Mondays
  assert.equal(
    next("2026-11-14T12:00:00.000Z", "0 9 * * mon", "UTC")?.toISOString(),
    "2026-11-16T09:00:00.000Z",
  );
  // Only dom restricted (dow is *) -> only 15th
  assert.equal(
    next("2026-11-01T12:00:00.000Z", "0 9 15 * *", "UTC")?.toISOString(),
    "2026-11-15T09:00:00.000Z",
  );
});

test("month ends and leap day (including century non-leap 2100)", () => {
  // 31st skips Feb, Apr, etc. -> Jan 31 -> Mar 31 -> May 31
  assert.equal(
    next("2026-01-31T10:00:00.000Z", "0 9 31 * *", "UTC")?.toISOString(),
    "2026-03-31T09:00:00.000Z",
  );
  assert.equal(
    next("2026-03-31T10:00:00.000Z", "0 9 31 * *", "UTC")?.toISOString(),
    "2026-05-31T09:00:00.000Z",
  );
  // Leap day Feb 29: 2026 -> 2028-02-29
  assert.equal(
    next("2026-03-01T00:00:00.000Z", "0 12 29 2 *", "UTC")?.toISOString(),
    "2028-02-29T12:00:00.000Z",
  );
  // Century skip: 2096 -> 2104 (2100 is not a leap year)
  assert.equal(
    next("2096-03-01T00:00:00.000Z", "0 12 29 2 *", "UTC")?.toISOString(),
    "2104-02-29T12:00:00.000Z",
  );
});

test("IANA time zones, DST spring-forward gap, and DST fall-back overlap", () => {
  // America/New_York: 2026-03-08 02:00 springs forward to 03:00 EDT (-04:00).
  // 02:30 does not exist on 2026-03-08 -> skipped to 2026-03-09 02:30 EDT (06:30Z).
  assert.equal(
    next("2026-03-08T05:00:00.000Z", "30 2 * * *", "America/New_York")?.toISOString(),
    "2026-03-09T06:30:00.000Z",
  );
  // 03:00 EDT exists on 2026-03-08 (07:00Z).
  assert.equal(
    next("2026-03-08T06:30:00.000Z", "0 3 * * *", "America/New_York")?.toISOString(),
    "2026-03-08T07:00:00.000Z",
  );

  // America/New_York: 2026-11-01 01:00..01:59 occurs twice: EDT (-04:00, 05:00Z) then EST (-05:00, 06:00Z).
  // Fixed hour (30 1 * * *): fires once on the first occurrence (05:30Z), then next day (2026-11-02T06:30Z).
  const first = next("2026-11-01T04:00:00.000Z", "30 1 * * *", "America/New_York");
  assert.equal(first?.toISOString(), "2026-11-01T05:30:00.000Z");
  const second = next(first!, "30 1 * * *", "America/New_York");
  assert.equal(second?.toISOString(), "2026-11-02T06:30:00.000Z");

  // Wildcard hour (*/30 * * * *): continues firing every 30 real minutes across fall-back!
  const a = next("2026-11-01T05:00:00.000Z", "*/30 * * * *", "America/New_York");
  assert.equal(a?.toISOString(), "2026-11-01T05:30:00.000Z"); // 01:30 EDT
  const b = next(a!, "*/30 * * * *", "America/New_York");
  assert.equal(b?.toISOString(), "2026-11-01T06:00:00.000Z"); // 01:00 EST
  const c = next(b!, "*/30 * * * *", "America/New_York");
  assert.equal(c?.toISOString(), "2026-11-01T06:30:00.000Z"); // 01:30 EST

  // Non-UTC timezone wall-clock (Asia/Tokyo, UTC+9): 03:00 JST = 18:00 UTC prev day
  assert.equal(
    next("2026-11-21T17:00:00.000Z", "0 3 * * *", "Asia/Tokyo")?.toISOString(),
    "2026-11-21T18:00:00.000Z",
  );
});

test("intervals and one-shot ISO timestamps", () => {
  assert.equal(
    next("2026-11-21T10:00:00.000Z", "every 30m", "UTC")?.toISOString(),
    "2026-11-21T10:30:00.000Z",
  );
  assert.equal(
    next("2026-11-21T10:00:00.000Z", "every 1h30m", "UTC")?.toISOString(),
    "2026-11-21T11:30:00.000Z",
  );
  // One-shot in future returns target, at or past returns null
  assert.equal(
    next("2026-11-21T10:00:00.000Z", "2026-11-21T12:00:00Z", "UTC")?.toISOString(),
    "2026-11-21T12:00:00.000Z",
  );
  assert.equal(next("2026-11-21T12:00:00.000Z", "2026-11-21T12:00:00Z", "UTC"), null);
  assert.equal(next("2026-11-21T13:00:00.000Z", "2026-11-21T12:00:00Z", "UTC"), null);
  // One-shot without offset uses tz
  assert.equal(
    next("2026-11-21T00:00:00.000Z", "2026-11-21T12:00:00", "Asia/Tokyo")?.toISOString(),
    "2026-11-21T03:00:00.000Z",
  );
});

test("rejects invalid specs, impossible dates, and invalid time zones with clear errors", () => {
  const bad = [
    "",
    "   ",
    "* * *",
    "* * * * * *",
    "60 * * * *",
    "* 24 * * *",
    "* * 0 * *",
    "* * 32 * *",
    "* * * 13 *",
    "* * * * 8",
    "5-2 * * * *",
    "*/0 * * * *",
    "1,,2 * * * *",
    "* * * foo *",
    "0 0 30 2 *",
    "0 0 31 4 *",
    "every",
    "every 0m",
    "every -5m",
    "every 10x",
    "2026-02-29T12:00:00Z",
    "2026-13-01T00:00:00Z",
  ];
  for (const spec of bad) {
    assert.throws(() => parseSchedule(spec, "UTC"), ScheduleError, `expected ScheduleError for ${JSON.stringify(spec)}`);
  }
  assert.throws(() => parseSchedule("* * * * *", "Mars/Olympus_Mons"), ScheduleError);
  assert.throws(
    () => next("2026-03-08T06:00:00.000Z", "2026-03-08T02:30:00", "America/New_York"),
    ScheduleError,
  );
});
