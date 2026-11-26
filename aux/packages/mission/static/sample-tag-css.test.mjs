// A tag that sets display (flex) beats the hidden attribute, so "Sample data" showed on real-data pages (found live on
// ryzen, 26 Nov). Every page that carries the tag must hide it by CSS when hidden.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

for (const css of ["welcome", "mission-setup", "team", "operate", "terminal"]) {
  test(`${css}.css hides [hidden] sample tags`, () => {
    const text = readFileSync(fileURLToPath(new URL(`./${css}.css`, import.meta.url)), "utf8");
    assert.match(text, /\.sample-tag\[hidden\][^{]*\{[^}]*display:\s*none\s*!important/s);
  });
}
