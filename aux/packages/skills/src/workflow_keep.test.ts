// v1.1.2 M11b: a workflow candidate is kept after 2 ok uses and retired after 2 failed ones (never while in use; kept skills are never retired by this rule).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideWorkflowCandidate, WORKFLOW_KEEP_RUNS, WORKFLOW_RETIRE_FAILS } from "./health_review.ts";

const r = (result: string) => ({ result });

test("M11b constants: keep and retire thresholds are both 2", () => {
  assert.equal(WORKFLOW_KEEP_RUNS, 2);
  assert.equal(WORKFLOW_RETIRE_FAILS, 2);
});

test("M11b: 2 ok runs keep the candidate (even with a failure in between or failures after)", () => {
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("worked"), r("worked")] }).action, "keep");
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("worked"), r("failed"), r("worked")] }).action, "keep");
  assert.equal(
    decideWorkflowCandidate({ state: "candidate", runs: [r("worked"), r("worked"), r("failed"), r("failed")] }).action,
    "keep",
    "2 ok runs happened first",
  );
  // even if in_use is true, keeping only promotes state and is allowed
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("worked"), r("worked")], in_use: true }).action, "keep");
});

test("M11b: 2 failed runs first retire when idle and wait when in use", () => {
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("failed"), r("failed")] }).action, "retire");
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("failed"), r("failed")], in_use: false }).action, "retire");
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("failed"), r("worked"), r("failed")] }).action, "retire");
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("needs_agent"), r("failed")] }).action, "retire");

  // never retire during a run
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("failed"), r("failed")], in_use: true }).action, "wait");
  assert.equal(decideWorkflowCandidate({ state: "candidate", runs: [r("needs_agent"), r("failed")], in_use: true }).action, "wait");
});

test("M11b: unjudged runs (untested, held, needs_input) do not count toward keep or retire", () => {
  assert.equal(
    decideWorkflowCandidate({ state: "candidate", runs: [r("worked"), r("untested"), r("untested")] }).action,
    "wait",
  );
  assert.equal(
    decideWorkflowCandidate({ state: "candidate", runs: [r("failed"), r("held"), r("needs_input")] }).action,
    "wait",
  );
  assert.equal(
    decideWorkflowCandidate({ state: "candidate", runs: [r("untested"), r("held"), r("needs_input")] }).action,
    "wait",
  );
  assert.equal(
    decideWorkflowCandidate({ state: "candidate", runs: [r("worked"), r("held"), r("needs_input"), r("worked")] }).action,
    "keep",
  );
  assert.equal(
    decideWorkflowCandidate({ state: "candidate", runs: [r("failed"), r("untested"), r("needs_input"), r("failed")] }).action,
    "retire",
  );
});

test("M11b: aggregate counts (good_runs, bad_runs, health_state) decide keep / retire / wait", () => {
  assert.equal(decideWorkflowCandidate({ state: "candidate", good_runs: 2, bad_runs: 0, health_state: "working" }).action, "keep");
  assert.equal(decideWorkflowCandidate({ state: "candidate", good_runs: 0, bad_runs: 2, health_state: "never_worked" }).action, "retire");
  assert.equal(
    decideWorkflowCandidate({ state: "candidate", good_runs: 0, bad_runs: 2, health_state: "never_worked", in_use: true }).action,
    "wait",
  );
  assert.equal(decideWorkflowCandidate({ state: "candidate", good_runs: 1, bad_runs: 1, health_state: "working" }).action, "wait");
  assert.equal(decideWorkflowCandidate({ state: "candidate", good_runs: 0, bad_runs: 0, health_state: "untested" }).action, "wait");
});

test("M11b: a kept skill (state active) is never retired by this rule", () => {
  assert.equal(decideWorkflowCandidate({ state: "active", runs: [r("failed"), r("failed"), r("failed")] }).action, "none");
  assert.equal(decideWorkflowCandidate({ state: "active", good_runs: 0, bad_runs: 5, health_state: "never_worked" }).action, "none");
  assert.equal(decideWorkflowCandidate({ state: "active", good_runs: 2, bad_runs: 0, health_state: "working" }).action, "none");
});
