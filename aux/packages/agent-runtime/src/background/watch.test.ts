// v1.1.0 C18 V4: the background job watchdog (watch.ts evaluate), a port of VAOS watchdog.py evaluate. Run through the
// bridge import in src/sub_agent.test.ts (the package runs only src/*.test.ts).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DEFAULT_WATCH, evaluate, triggerReason } from "./watch.ts";

describe("background watchdog evaluate", () => {
  const cfg = { wallMs: 1000, stallMs: 100 };
  const job = { startedAt: 0 };
  test("nothing while the job is young, alive and active", () => {
    assert.equal(evaluate(job, 50, cfg, 40, true), null);
  });
  test("wall_clock first, even when the process is gone or stalled", () => {
    assert.equal(evaluate(job, 1001, cfg, 0, false), "wall_clock");
  });
  test("process_lost before stalled", () => {
    assert.equal(evaluate(job, 500, cfg, 0, false), "process_lost");
  });
  test("stalled after stallMs with no activity; activity resets it; no activity counts from the start", () => {
    assert.equal(evaluate(job, 500, cfg, 300, true), "stalled");
    assert.equal(evaluate(job, 500, cfg, 450, true), null);
    assert.equal(evaluate(job, 150, cfg, undefined, true), "stalled");
  });
  test("defaults and plain reasons; spend is never a trigger (R189)", () => {
    assert.equal(DEFAULT_WATCH.wallMs, 20 * 60_000);
    assert.match(triggerReason("stalled", DEFAULT_WATCH), /no progress for 5 min/);
    assert.match(triggerReason("wall_clock", DEFAULT_WATCH), /longer than 20 min/);
    assert.equal(evaluate.length, 5, "evaluate(job, now, cfg, lastActivity, alive): no cost input");
  });
});
