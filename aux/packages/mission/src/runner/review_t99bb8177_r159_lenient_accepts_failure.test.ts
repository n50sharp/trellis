// Review t99bb8177 (R159): the lenient step check must not accept a step whose page plainly says it failed.
// Each test asserts the SAFE behaviour (refuse), so it fails while the bug is there. Pure lenientVerdict calls; production StepPort has no
// `confirm` (aux-node wire_learn.ts), so lenientVerdict is what decides every agent-done step on the normal path.
import assert from "node:assert/strict";
import { test } from "node:test";

import { LIVE, SEARCH } from "../learn/r158_changi.test-util.ts";
import { lenientVerdict } from "./step_check.ts";

const said = "I did the step. Step done: yes";
const liveStep = { instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when };

test("review R159: a negated ON word ('not enabled', 'not active') is not the layer being on", () => {
  for (const row of ['switch "Live Flights: not enabled"', 'status "Live Flights: not active"']) {
    const v = lenientVerdict({ step: liveStep, page: [row], said, readable: true });
    assert.equal(v.accept, false, `${row} was accepted with evidence: ${v.evidence}`);
  }
});

test("review R159: 'failed to turn on' / 'unable to turn on' is a failure, not the layer being on", () => {
  for (const row of ['status "Live Flights failed to turn on"', 'text "Live Flights: unable to turn on"']) {
    const v = lenientVerdict({ step: liveStep, page: [row], said, readable: true });
    assert.equal(v.accept, false, `${row} was accepted with evidence: ${v.evidence}`);
  }
});

test("review R159: a switch still [on] is refused for a turn-off step even when another row mentions 'off'", () => {
  const step = { instruction: "Turn the Live Flights layer off.", goal: "Live Flights hidden", done_when: "The Live Flights layer is OFF" };
  const v = lenientVerdict({ step, page: ['switch "Live Flights" [on]', 'status "Live Flights could not be turned off"'], said, readable: true });
  assert.equal(v.accept, false, `accepted with evidence: ${v.evidence}`);
});

test("review R159: a 'not found' message mid-line is error text, and any position readout is not the map having moved there", () => {
  const step = { instruction: SEARCH.instruction, goal: SEARCH.goal, done_when: SEARCH.done_when };
  const v = lenientVerdict({ step, page: ['text "51.50N 0.12W"', 'status "Singapore Changi Airport not found"'], said, readable: true });
  assert.equal(v.accept, false, `accepted with evidence: ${v.evidence}`);
});
