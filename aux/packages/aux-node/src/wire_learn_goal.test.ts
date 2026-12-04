// D94: the agent's run_skill gets a plain failure that carries the hand-over (goal, failed step, what the page shows).
import assert from "node:assert/strict";
import { test } from "node:test";
import { toSkillRunResult } from "./wire_learn.ts";

test("D94: a needs_agent replay reaches the agent's run_skill as a failed run whose message holds the hand-over", () => {
  const res = {
    skill: "s",
    title: "Flights: Turn on live flight",
    status: "needs_agent" as const,
    steps: [{ index: 1, kind: "click" as const, ok: false, via: "none", error: "Live Flights: OFF not found" }],
    message: "Step 2: Live Flights: OFF not found. Goal: Turn on live flight. Finish it with pane_snapshot and pane_act.",
    goal: "Turn on live flight",
  };
  const out = toSkillRunResult(res);
  assert.equal(out.status, "failed");
  assert.equal(out.title, "Flights: Turn on live flight");
  assert.match(out.message, /Goal: Turn on live flight/);
  assert.match(out.message, /pane_snapshot/);
});

test("D94: done and needs_input pass through unchanged", () => {
  const base = { skill: "s", title: "t", steps: [], message: "m" };
  assert.equal(toSkillRunResult({ ...base, status: "done" }).status, "done");
  assert.equal(toSkillRunResult({ ...base, status: "needs_input" }).status, "needs_input");
});
