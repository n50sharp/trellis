// R113k (Kheira v1.0.7): a Learn / Watch approval runs out after 15 minutes; the agent is told "ran out of time" (not a no) and nothing is recorded.
import assert from "node:assert/strict";
import { test } from "node:test";

import { limitRunApprovals } from "../../mission/src/assist/approvals.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RAN_OUT_MESSAGE, apiLearnApprove } from "./wire_learn.ts";

const MIN = 60_000;

function fakeClock() {
  let t = Date.parse("2026-12-05T10:00:00.000Z");
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  return {
    now: () => new Date(t),
    timer: (fn: () => void, ms: number) => {
      const e = { at: t + ms, fn, live: true };
      timers.push(e);
      return () => void (e.live = false);
    },
    advance(ms: number) {
      const to = t + ms;
      for (const e of timers.filter((x) => x.live && x.at <= to).sort((a, b) => a.at - b.at)) {
        t = Math.max(t, e.at);
        e.live = false;
        e.fn();
      }
      t = to;
    },
  };
}

test("a Learn API approval nobody answers runs out at 15 minutes: refused, told 'ran out of time', not the owner's no", async () => {
  const clock = fakeClock();
  const ra = createRunApprovals(clock.now);
  limitRunApprovals(ra, { now: clock.now, timer: clock.timer });
  const approve = apiLearnApprove(ra, { minion: "effibit01", mission: () => "m1" });
  const asked = approve({ pane_id: "p1", what: "Learn the Orders API" } as never);
  clock.advance(15 * MIN - 1000);
  assert.equal(ra.pending().length, 1, "still waiting at 14:59");
  clock.advance(1000);
  const out = await asked;
  assert.equal(out.approved, false);
  assert.equal(out.message, RAN_OUT_MESSAGE);
  assert.match(out.message ?? "", /ran out of time/);
  assert.match(out.message ?? "", /not a no/);
  assert.equal(ra.pending().length, 0, "the card is closed");
});

test("a Learn API approval the owner denies keeps the owner's no wording", async () => {
  const clock = fakeClock();
  const ra = createRunApprovals(clock.now);
  limitRunApprovals(ra, { now: clock.now, timer: clock.timer });
  const approve = apiLearnApprove(ra, { minion: "effibit01", mission: () => "m1" });
  const asked = approve({ pane_id: "p1", what: "Learn the Orders API" } as never);
  ra.decide("run:1", "deny", "sam");
  const out = await asked;
  assert.match(out.message ?? "", /did not approve/);
  assert.doesNotMatch(out.message ?? "", /ran out of time/);
});
