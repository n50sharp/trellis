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

// v1.0.14 lows (review t99bb8177 re-check) and the owner rule "Fallback is still working not no live feed"
test("v1.0.14 lows: FALLBACK with any reason text is a working ON, with or without a count", () => {
  for (const page of [['switch "Live Flights: FALLBACK (no live feed)"'], ['switch "Live Flights: FALLBACK (no live feed)"', 'text "69 aircraft"'], ['switch "Live Flights: FALLBACK (feed failed, not live)"'], ['switch "Live Flights: FALLBACK"']]) {
    const v = lenientVerdict({ step: liveStep, page, said, readable: true });
    assert.equal(v.accept, true, `${page.join(" | ")} refused: ${v.failure ?? v.evidence}`);
  }
});

test("v1.0.14 lows: a negation counts only just before the ON word; a control that says [on] wins; failure wording still refused", () => {
  assert.equal(lenientVerdict({ step: liveStep, page: ['switch "Live Flights" [on]', 'status "Live Flights: not enabled"'], said, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step: liveStep, page: ['status "Live Flights: ON (not limited)"'], said, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step: liveStep, page: ['status "Live Flights: ON, no problem"'], said, readable: true }).accept, true);
  for (const row of ['switch "Live Flights: not enabled"', 'status "Live Flights: could not turn on"', 'status "Live Flights: failed to turn on"', 'status "Live Flights: never active"']) {
    assert.equal(lenientVerdict({ step: liveStep, page: [row], said, readable: true }).accept, false, row);
  }
});
