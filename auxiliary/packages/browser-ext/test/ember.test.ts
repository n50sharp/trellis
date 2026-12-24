import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extEmberPath = path.resolve(here, "../static/ember.css");
const canvasEmberPath = path.resolve(here, "../../canvas/static/theme/ember.css");

function parseRootVars(css: string): Map<string, string> {
  const rootMatch = css.match(/:root\s*\{([^}]*)\}/s);
  assert.ok(rootMatch, ":root block must exist");
  const vars = new Map<string, string>();
  for (const match of rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const name = match[1].trim();
    const normalizedVal = match[2]
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/,\s*/g, ",")
      .replace(/0\.(\d+)/g, ".$1");
    vars.set(name, normalizedVal);
  }
  return vars;
}

test("browser-ext/static/ember.css has the exact same :root variable values as canvas/static/theme/ember.css", () => {
  const extVars = parseRootVars(fs.readFileSync(extEmberPath, "utf8"));
  const canvasVars = parseRootVars(fs.readFileSync(canvasEmberPath, "utf8"));

  assert.deepEqual([...extVars.keys()].sort(), [...canvasVars.keys()].sort());
  for (const [name, canvasVal] of canvasVars) {
    assert.equal(extVars.get(name), canvasVal, `mismatch for ${name}`);
  }
});

test("R67: browser-ext ember.css and sidepanel.css use R67 glass, buttons, serif titles, and the sans font for chat/UI", () => {
  const extEmber = fs.readFileSync(extEmberPath, "utf8");
  const sidepanelCss = fs.readFileSync(path.resolve(here, "../static/sidepanel.css"), "utf8");

  assert.match(extEmber, /--surface-1:/);
  assert.match(extEmber, /backdrop-filter:\s*blur\(14px\)/);
  assert.match(extEmber, /@supports\s+not\s*\(\(backdrop-filter:/);
  assert.match(extEmber, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/);

  assert.match(sidepanelCss, /var\(--font-serif\)/);
  assert.match(sidepanelCss, /\.assist-panel\s*\{[^}]*font-family:\s*var\(--font-sans\)/s);
  assert.match(sidepanelCss, /var\(--inset\)/);
  assert.match(sidepanelCss, /var\(--accent-ink\)/);
  assert.match(sidepanelCss, /:focus-visible/);
  assert.match(sidepanelCss, /\.sp-btn\s*\{[^}]*height:\s*40px/s);
  assert.match(sidepanelCss, /\.assist-send\s*\{[^}]*height:\s*40px/s);
  assert.match(sidepanelCss, /\.sp-btn-sm\s*\{[^}]*height:\s*32px/s);
});
