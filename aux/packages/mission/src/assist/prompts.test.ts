// K7: the operate and browser prompts tell the model where pane_open goes and how "in the canvas" is asked for.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assistPrompt } from "./prompts.ts";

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
