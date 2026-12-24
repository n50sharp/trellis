import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("canvas app.mjs answers in plain words for x- tab canvas input and take_over, never an error code", () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, "app.mjs"), "utf8");
  const plainMsg = "This is a tab of your own browser: use it directly; the agent is paused";
  assert.ok(src.includes(plainMsg), "expected plain-language pause message in app.mjs");
  assert.match(src, /state\.selectedPane\.startsWith\("x-"\)/, "expected x- prefix check for add-on panes");
  assert.match(
    src,
    /op === "take_over" && state\.selectedPane\.startsWith\("x-"\)/,
    "expected take_over on x- pane to show plain-language pause message",
  );
  assert.doesNotMatch(src, /startsWith\("ext-"\)/, "stale ext- prefix check should be removed");
});
