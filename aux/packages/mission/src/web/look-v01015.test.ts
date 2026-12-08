// Card t_95009881 (v0.10.15 D35 + D37): look leftovers and keeping the war-room background picture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AUX_PACKAGES = path.resolve(HERE, "../../..");
const read = (rel: string): string => readFileSync(path.join(AUX_PACKAGES, rel), "utf8");

function mediaBlock(css: string, query: string): string {
  const idx = css.indexOf(query);
  if (idx === -1) return "";
  const open = css.indexOf("{", idx);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return "";
}

test("D37: background.css keeps url(./img/startup.jpg) under prefers-reduced-transparency and lightens overlay to 0.40-0.56", () => {
  const css = read("mission/static/background.css");
  assert.match(css, /rgba\(28,\s*18,\s*13,\s*0\.40\)/);
  assert.match(css, /rgba\(20,\s*12,\s*8,\s*0\.56\)/);
  const reduced = mediaBlock(css, "prefers-reduced-transparency: reduce");
  assert.ok(reduced.length > 0, "prefers-reduced-transparency block should exist");
  assert.match(reduced, /url\(["']?\.\/img\/startup\.jpg["']?\)/);
  assert.doesNotMatch(reduced, /background-image:\s*none/);
  assert.doesNotMatch(reduced, /background:\s*var\(--bg\)/);
});

test("D37: canvas ember.css drops panel blur under prefers-reduced-transparency without dropping background picture, and has no bg-shapes in <=640px", () => {
  const css = read("canvas/static/theme/ember.css");
  const reduced = mediaBlock(css, "prefers-reduced-transparency: reduce");
  assert.ok(reduced.length > 0, "prefers-reduced-transparency block should exist");
  assert.match(reduced, /backdrop-filter:\s*none/);
  assert.match(reduced, /background:\s*var\(--surface-solid\)/);
  assert.doesNotMatch(reduced, /background-image:\s*none/);
  assert.doesNotMatch(reduced, /background:\s*var\(--bg\)/);

  const narrow = mediaBlock(css, "max-width: 640px");
  assert.doesNotMatch(narrow, /bg-shapes/);
});

test("D35: dark themed scrollbars (scrollbar-color + ::-webkit-scrollbar) on overlord, minion, and side panel", () => {
  for (const file of [
    "canvas/static/theme/ember.css",
    "browser-ext/static/ember.css",
    "browser-ext/static/sidepanel.css",
    "mission/static/terminal.css",
    "mission/static/assist-panel.css",
    "mission/static/operate.css",
    "mission/static/minion-operate.css",
    "mission/static/kanban.css",
  ]) {
    const css = read(file);
    assert.match(css, /scrollbar-color:/, `${file} should define scrollbar-color`);
    assert.match(css, /::-webkit-scrollbar\b/, `${file} should define ::-webkit-scrollbar`);
    assert.match(css, /::-webkit-scrollbar-thumb\b/, `${file} should define ::-webkit-scrollbar-thumb`);
  }
});

test("D35: the canvas header stays on one line, Terminal placeholder is not clipped, and Context used sits inside the chat card", () => {
  const operate = read("mission/static/operate.css");
  assert.match(operate, /\.panel-header\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(operate, /\.panel-header\s+h2[^}]*text-overflow:\s*ellipsis/s);
  assert.match(operate, /#canvas-main\b/);
  assert.doesNotMatch(operate, /#canvas-second\b/);
  assert.match(operate, /#assist-panel\s*>\s*\.assist-slot\b/);
  assert.match(operate, /#assist-panel\s*>\s*\.context-meter\b/);

  const minion = read("mission/static/minion-operate.css");
  assert.match(minion, /#assist-panel\s*>\s*\.assist-slot\b/);
  assert.match(minion, /#assist-panel\s*>\s*\.context-meter\b/);

  const terminal = read("mission/static/terminal.css");
  assert.match(terminal, /\.term-input\s*\{[^}]*min-width:\s*0/s);
  assert.match(terminal, /\.term-input::placeholder\b/);
});
