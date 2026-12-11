// R83 (v0.11.2): runs the static tests of the minion task list (Clear finished, Show older) and the Terminal Clear button
// under the package test glob "src/**/*.test.ts". terminal.test.mjs and minion-operate.test.mjs are bridged by their own files
// (terminal.static.test.ts, operate.static.test.ts); this one checks the pieces the minion page must serve.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const read = (rel: string): string => fs.readFileSync(new URL(`../../static/${rel}`, import.meta.url), "utf8");

test("R83 + R198-E: the minion page has no Clear finished or Show older button (the chat does it); the Terminal keeps its Clear button", () => {
  const html = read("minion-operate.html");
  assert.match(html, /id="tasks-count"/);
  assert.doesNotMatch(html, /id="tasks-clear"/);
  assert.doesNotMatch(html, /id="tasks-older"/);
  assert.doesNotMatch(html, /Clear finished|Show older/);
  assert.match(read("terminal.mjs"), /term-clear/);
});

test("R83: terminal.mjs and minion-operate.mjs import no module the minion page does not serve (live-feed.mjs stays out)", () => {
  for (const f of ["terminal.mjs", "minion-operate.mjs"]) assert.equal(/live-feed\.mjs/.test(read(f)), false, f);
});
