// v1.0.14: guards around the review t99bb8177 fix (lenientVerdict): what must still be accepted, and the "before" position.
import assert from "node:assert/strict";
import { test } from "node:test";

import { LIVE, SEARCH } from "../learn/r158_changi.test-util.ts";
import { lenientVerdict } from "./step_check.ts";

const said = "I did the step. Step done: yes";
const liveStep = { instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when };
const offStep = { instruction: "Turn the Live Flights layer off.", goal: "Live Flights hidden", done_when: "The Live Flights layer is OFF" };

test("v1.0.14: ON, active and FALLBACK with a count are still accepted; 'no errors' is not a failure", () => {
  for (const page of [['switch "Live Flights: ON"'], ['switch "Live Flights: active"'], ['switch "Live Flights: FALLBACK"', 'text "76 aircraft"'], ['status "Live Flights: ON, no errors"']]) {
    const v = lenientVerdict({ step: liveStep, page, said, readable: true });
    assert.equal(v.accept, true, `${page.join(" | ")} refused: ${v.failure ?? v.evidence}`);
  }
});

test("v1.0.14: a turn-off step is accepted when the switch says [off], refused when it says [on]", () => {
  assert.equal(lenientVerdict({ step: offStep, page: ['switch "Live Flights" [off]'], said, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step: offStep, page: ['switch "Live Flights" [on]'], said, readable: true }).accept, false);
  assert.equal(lenientVerdict({ step: offStep, page: ['switch "Live Flights" [on]', 'text "Live Flights: off"'], said, readable: true }).accept, false);
});

test("v1.0.14: no known coordinates: a readout equal to the one before the step is not the map having moved; a new one is", () => {
  const step = { instruction: SEARCH.instruction, goal: SEARCH.goal, done_when: SEARCH.done_when };
  const before = ['text "51.50N 0.12W"'];
  assert.equal(lenientVerdict({ step, page: ['text "51.50N 0.12W"'], before, said, readable: true }).accept, false);
  assert.equal(lenientVerdict({ step, page: ['text "1.35N 103.99E"'], before, said, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step, page: ['text "1.35N 103.99E"'], said, readable: true }).accept, true);
});
