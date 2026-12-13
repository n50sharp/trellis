// The one lint-style test over the /mission/ page source (v1.2 card N41): a module writes no HTML, its sheet uses
// ember tokens and paints no page background. What a page does is tested in static/*.test.mjs (kit: static/test-kit.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (name: string): string => readFileSync(new URL(`../../static/${name}`, import.meta.url), "utf8");
const HTML_SINKS = /innerHTML|outerHTML|insertAdjacentHTML|document\.write/i;
const PAGE_BACKGROUND = /\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i;

interface Policy {
  title: string;
  js: string[];
  css?: string;
  /** The module writes its text with textContent. */
  textContent?: boolean;
  never?: RegExp;
  /** Every line that names localStorage matches this (R124: Agent Chat keeps only the verbose choice). */
  storageLine?: RegExp;
  cssHas?: RegExp[];
}

const POLICIES: Policy[] = [
  { title: "audit-tab.mjs never uses innerHTML or HTML sinks, and audit.css uses ember tokens without page background", js: ["audit-tab.mjs"], css: "audit.css", textContent: true, never: /STUB\(T166\)/ },
  { title: "mode.mjs never uses innerHTML or HTML sinks, and mode.css uses ember tokens without page background", js: ["mode.mjs"], css: "mode.css", textContent: true },
  { title: "rules-tab.mjs never uses innerHTML or HTML sinks, and rules.css uses ember tokens without page background", js: ["rules-tab.mjs"], css: "rules.css", textContent: true, never: /STUB\(T184\)/ },
  { title: "stage-bar.mjs never uses innerHTML or HTML sinks, and stage-bar.css uses ember tokens without page background", js: ["stage-bar.mjs"], css: "stage-bar.css", textContent: true },
  { title: "stop.mjs never uses innerHTML or HTML sinks, and stop.css uses ember tokens without page background", js: ["stop.mjs"], css: "stop.css", textContent: true, cssHas: [/var\(--estop\b/] },
  { title: "loading.mjs never uses innerHTML and loading.css uses ember tokens", js: ["loading.mjs"], css: "loading.css", cssHas: [/var\(--grad/, /\.trellis-progress-bar/, /\.trellis-spinner/] },
  { title: "learn.mjs and learn.css use no HTML sinks and ember tokens, no page background", js: ["learn.mjs"], css: "learn.css" },
  { title: "assist-panel.mjs uses textContent only and assist-panel.css uses ember tokens", js: ["assist-panel.mjs"], css: "assist-panel.css", never: /ryzen/i, storageLine: /opts\.storage \?\? win\?\.localStorage/, cssHas: [/\[hidden\]\s*\{[^}]*display:\s*none\s*!important/] },
  { title: "kanban.mjs and tabs.mjs never use innerHTML", js: ["kanban.mjs", "tabs.mjs", "tabs-builtin.mjs"] },
  { title: "voice-player: no innerHTML in voice-player.mjs", js: ["voice-player.mjs"] },
  { title: "voice: no innerHTML in voice.mjs", js: ["voice.mjs"] },
  { title: "setup.mjs never uses innerHTML or hard-codes demo host names", js: ["setup.mjs"], never: /ryzen/i },
];

for (const p of POLICIES) {
  test(p.title, () => {
    for (const name of p.js) {
      const js = read(name);
      assert.doesNotMatch(js, HTML_SINKS, name);
      if (p.never) assert.doesNotMatch(js, p.never, name);
      for (const line of p.storageLine ? js.split("\n").filter((l) => l.includes("localStorage")) : []) assert.match(line, p.storageLine!, name);
      if (p.textContent) assert.match(js, /\.textContent\b/, name);
    }
    if (!p.css) return;
    const css = read(p.css);
    for (const want of [/var\(--/, ...(p.cssHas ?? [])]) assert.match(css, want, p.css);
    assert.doesNotMatch(css, PAGE_BACKGROUND, p.css);
  });
}
