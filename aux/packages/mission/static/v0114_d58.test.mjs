// D58 (v0.11.4): the Open app box is never hidden behind or cut off by another panel (overlord and minion pages).
// Reads both CSS files and asserts the rules; run through src/ui/v0114_d58.static.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const files = { "operate.css": readFileSync(new URL("./operate.css", import.meta.url), "utf8"), "minion-operate.css": readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8") };

// Declarations of the rule whose selector list contains exactly `selector` (comments stripped).
function ruleBody(css, selector) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  const bodies = [];
  while ((m = re.exec(clean))) {
    const sels = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (sels.includes(selector)) bodies.push(m[2]);
  }
  return bodies.join("\n");
}
const decl = (body, prop) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1].trim();
const LIFTED = ".canvas-panel:has(.open-app-form:not([hidden]))";

for (const [name, css] of Object.entries(files)) {
  test(`D58 ${name}: the panel holding an open Open app box is lifted above its sibling panels and not clipped`, () => {
    const body = ruleBody(css, LIFTED);
    assert.ok(body, `${name} has the ${LIFTED} rule`);
    const z = Number(decl(body, "z-index"));
    assert.ok(z > 1, "lifted z-index is above the normal panel z-index 1");
    assert.equal(decl(body, "overflow"), "visible");
    assert.equal(decl(ruleBody(css, ".canvas-panel"), "z-index"), "1", "plain panels stay at 1");
  });

  test(`D58 ${name}: the box keeps to the space left in the window and scrolls inside itself`, () => {
    const body = ruleBody(css, ".open-app-form");
    assert.match(decl(body, "max-height") ?? "", /vh|dvh|svh/, "max-height is a share of the window height");
    assert.ok(["auto", "scroll"].includes(decl(body, "overflow-y")), "the box scrolls by itself");
  });

  test(`D58 ${name}: Menu, drawer and dialogs stay above the lifted panel`, () => {
    const lifted = Number(decl(ruleBody(css, LIFTED), "z-index"));
    assert.ok(Number(decl(ruleBody(css, ".topbar"), "z-index")) > lifted, "header (holds the Menu) above the lifted panel");
    const menu = Number(decl(ruleBody(css, "#operate-menu"), "z-index") ?? decl(ruleBody(css, ".operate-menu"), "z-index") ?? 50);
    assert.ok(menu > lifted || Number(decl(ruleBody(css, ".topbar"), "z-index")) > lifted);
    const backdrop = Number(decl(ruleBody(css, ".dialog-backdrop"), "z-index"));
    assert.ok(backdrop > lifted, "dialogs above the lifted panel");
    if (name === "operate.css") assert.ok(Number(decl(ruleBody(css, ".ops-drawer"), "z-index")) > lifted, "ops drawer above the lifted panel");
  });
}
