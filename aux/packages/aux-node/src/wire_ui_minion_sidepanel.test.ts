// R110b review (Kheira v1.0.4 follow-up): the add-on side panel's learning label names the real time limit: 15 minutes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXPLORE_DEFAULT_MS } from "../../mission/src/learn/explore.ts";

const html = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../browser-ext/static/sidepanel.html"), "utf8");

test("R110b review: the side panel's cap label says 15 min (the limit an exploring session has by default)", () => {
  assert.equal(EXPLORE_DEFAULT_MS, 15 * 60_000);
  assert.match(html, /<span id="learn-cap" class="sp-learn-cap">15 min cap<\/span>/);
  assert.doesNotMatch(html, /10 min cap/);
});
