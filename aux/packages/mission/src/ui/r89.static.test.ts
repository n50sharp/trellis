// R89: verify static assist-panel exports one 'Talk to' select and no Agent/Machine selects.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("R89: assist-panel.mjs renders one 'Talk to' select and no .at-agent or .at-machine", () => {
  const mjs = readFileSync(new URL("../../static/assist-panel.mjs", import.meta.url), "utf8");
  assert.match(mjs, /setAttribute\("aria-label", "Talk to"\)/);
  assert.match(mjs, /field\("Talk to", sel\)/);
  assert.doesNotMatch(mjs, /at-agent|at-machine/);
});
