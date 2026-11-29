// R67 shared CSS tests for mission static stylesheets (background.css + setup flow).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function readCss(relPath) {
  return readFileSync(fileURLToPath(new URL(relPath, import.meta.url)), "utf8");
}

test("R67: background.css retains img/startup.jpg and reduced-transparency fallback", () => {
  const css = readCss("./background.css");
  assert.match(css, /url\(["']?\.\/img\/startup\.jpg["']?\)/);
  assert.doesNotMatch(css, /bg-human-|bg-shapes-/);
  assert.match(css, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/);
});

test("R67: setup flow CSS files use R67 tokens, serif headings, and sans UI without raw page backgrounds", () => {
  const pages = [
    "./welcome.css",
    "./team.css",
    "./setup.css",
    "./join.css",
    "./mission-setup.css",
  ];
  for (const file of pages) {
    const css = readCss(file);
    assert.equal(
      /\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css),
      false,
      `${file} must not set a page background on html/body`,
    );
    assert.match(css, /var\(--font-serif\)/, `${file} should use --font-serif for headings`);
    assert.match(css, /var\(--text-dim\)|var\(--text-faint\)/, `${file} should use R67 text contrast tokens`);
  }

  const flowNav = readCss("./flow-nav.css");
  assert.match(flowNav, /var\(--accent\)/);
  assert.match(flowNav, /var\(--text-dim\)/);

  const stageBar = readCss("./stage-bar.css");
  assert.match(stageBar, /var\(--accent-ink\)/);
  assert.match(stageBar, /var\(--text-dim\)/);
});
