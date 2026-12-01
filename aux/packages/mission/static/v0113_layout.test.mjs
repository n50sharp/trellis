// v0.11.3 layout rules (D56, D57, R92, R93). Reads both stylesheets so a later edit cannot drop a rule silently.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const FILES = ["operate.css", "minion-operate.css"];

function load(name) {
  return readFileSync(new URL(`./${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

// Every declaration of every plain rule whose selector list contains `selector` exactly (no @media, no nesting).
function declsFor(css, selector) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css)) !== null) {
    const list = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (!list.includes(selector)) continue;
    for (const part of m[2].split(";")) {
      const i = part.indexOf(":");
      if (i < 0) continue;
      out.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim().replace(/\s+/g, " ")]);
    }
  }
  return out;
}

function lastValue(css, selector, prop) {
  const hits = declsFor(css, selector).filter(([p]) => p === prop);
  return hits.length ? hits[hits.length - 1][1] : undefined;
}

for (const file of FILES) {
  const css = load(file);

  test(`D56 ${file}: .canvas-shot is letterboxed 16 / 9 so it never makes a scrollbar`, () => {
    assert.equal(lastValue(css, ".canvas-shot", "aspect-ratio"), "16 / 9");
    assert.equal(lastValue(css, ".canvas-shot", "object-fit"), "contain");
    // dark letterbox, not the white of the old rule
    const bg = lastValue(css, ".canvas-shot", "background") ?? "";
    assert.doesNotMatch(bg, /#fff\b|#ffffff|white/i);
  });

  test(`D57 ${file}: .browser-facts dd wraps a long address`, () => {
    assert.equal(lastValue(css, ".browser-facts dd", "min-width"), "0");
    assert.equal(lastValue(css, ".browser-facts dd", "overflow-wrap"), "anywhere");
    assert.equal(lastValue(css, ".browser-facts dd", "word-break"), "break-word");
  });

  test(`R92 ${file}: all-minimized grid keeps the strip at the top, one row high`, () => {
    const sel = ".operate-left.has-minimized.all-minimized";
    assert.equal(lastValue(css, sel, "align-content"), "start");
    assert.equal(lastValue(css, ".operate-left.has-maximized.all-minimized", "align-content"), "start");
    // the strip is not told to stretch
    assert.notEqual(lastValue(css, ".minimized-strip", "align-self"), "stretch");
    assert.equal(lastValue(css, ".minimized-strip", "align-self"), "start");
  });
}

test("R93 operate.css: .operate-menu is 95% solid, background alpha only", () => {
  const css = load("operate.css");
  const bg = lastValue(css, ".operate-menu", "background") ?? "";
  assert.match(bg, /^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0?\.95\s*\)$/);
  assert.equal(lastValue(css, ".operate-menu", "opacity"), undefined);
});

test("R93 minion-operate.css: .menu is 95% solid, background alpha only", () => {
  const css = load("minion-operate.css");
  const bg = lastValue(css, ".menu", "background") ?? "";
  assert.match(bg, /^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0?\.95\s*\)$/);
  assert.equal(lastValue(css, ".menu", "opacity"), undefined);
});
