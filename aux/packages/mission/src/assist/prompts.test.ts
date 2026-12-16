// K7: the operate and browser prompts tell the model where pane_open goes and how "in the canvas" is asked for.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as prompts from "./prompts.ts";
import { assistNote, assistPrompt, retryPrompt } from "./prompts.ts";

for (const screen of ["operate", "browser"] as const) {
  test(`K7: the ${screen} prompt says in the canvas / in Kheira means real_browser false`, () => {
    const p = assistPrompt(screen, "open example.com", {});
    assert.match(p, /in the canvas/);
    assert.match(p, /real_browser false/);
  });
}

test("K7: the mission and team prompts say nothing about it", () => {
  for (const screen of ["mission", "team"] as const) assert.doesNotMatch(assistPrompt(screen, "open example.com", {}), /real_browser false/, screen);
});

// CC6 (docs/v1.3.0/k62-overlord-vs-minion.md 5.2): operate and browser run one native turn; their prompt is the turn's context note
for (const screen of ["operate", "browser"] as const) {
  test(`CC6: the ${screen} note carries no JSON answer shape and leaves the owner's words to the turn`, () => {
    const n = assistNote(screen, {});
    assert.match(n, /^You are the overlord assistant\./);
    assert.doesNotMatch(n, /Answer with JSON|patch shape|"say"|patch is always null/);
    assert.doesNotMatch(n, /Owner: /);
    assert.doesNotMatch(n, /in pane_act/);
  });
}

test("CC6: the mission and team prompts keep the JSON form patch and end with the owner's words and the answer shape", () => {
  for (const screen of ["mission", "team"] as const) {
    const p = assistPrompt(screen, "fill it in", {});
    assert.ok(p.startsWith(assistNote(screen, {})), screen);
    assert.match(p, /Owner: fill it in\n\nAnswer with JSON only, no prose/, screen);
  }
});

test("CC7: the retry asks for say and patch only, and the follow-up and hand-off prompts are gone", () => {
  const p = retryPrompt("fill it in");
  assert.match(p, /Owner: fill it in/);
  assert.match(p, /"say"/);
  assert.match(p, /"patch"/);
  assert.doesNotMatch(p, /pane_act/);
  assert.equal("followUpPrompt" in prompts, false);
  assert.equal("handoffPrompt" in prompts, false);
});
