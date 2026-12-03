// Contrast gate for Ember Dusk theme tokens (docs/spec/05-design.md section 11.1, R29 v0.10.1).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function parseRootVars(css) {
  const rootMatch = css.match(/:root\s*\{([^}]*)\}/s);
  assert.ok(rootMatch, ":root block must exist in ember.css");
  const vars = new Map();
  for (const match of rootMatch[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars.set(match[1].trim(), match[2].trim());
  }
  return vars;
}

function parseHex(hex) {
  const clean = hex.trim().replace(/^#/, "");
  assert.match(clean, /^[0-9a-fA-F]{6}$/, `expected 6-digit hex, got ${hex}`);
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function relativeLuminance(hex) {
  const [r, g, b] = parseHex(hex).map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test("ember.css text/background pairs meet WCAG AA (>= 4.5:1)", () => {
  const css = readFileSync(fileURLToPath(new URL("./ember.css", import.meta.url)), "utf8");
  const vars = parseRootVars(css);

  const bg = vars.get("--bg");
  const bg2 = vars.get("--bg-2");
  const card = vars.get("--card");
  assert.ok(bg && bg2 && card, "base background variables must be defined");

  const pairsOnBg = [
    ["--text", vars.get("--text"), "--bg", bg],
    ["--text-2", vars.get("--text-2"), "--bg-2", bg2],
    ["--muted", vars.get("--muted"), "--bg", bg],
    ["--link", vars.get("--link"), "--bg", bg],
    ["--accent", vars.get("--accent"), "--bg", bg],
    ["--ok-text", vars.get("--ok-text"), "--bg", bg],
    ["--attn-text", vars.get("--attn-text"), "--bg", bg],
    ["--block-text", vars.get("--block-text"), "--bg", bg],
    ["--off-text", vars.get("--off-text"), "--bg", bg],
    ["--danger-text", vars.get("--danger-text"), "--bg", bg],
    ["--text", vars.get("--text"), "--card", card],
    ["--text-2", vars.get("--text-2"), "--card", card],
    ["--ok-text", vars.get("--ok-text"), "--card", card],
    ["--attn-text", vars.get("--attn-text"), "--card", card],
    ["--block-text", vars.get("--block-text"), "--card", card],
    ["--estop-text", vars.get("--estop-text"), "--estop", vars.get("--estop")],
  ];

  // Primary button gradient stops with --estop-text / --text.
  const gradBtn = vars.get("--grad-btn") ?? "";
  const gradStops = [...gradBtn.matchAll(/#[0-9a-fA-F]{6}/g)].map((m) => m[0]);
  assert.ok(gradStops.length >= 2, "--grad-btn must have at least 2 hex stops");
  for (const stop of gradStops) {
    pairsOnBg.push(["--estop-text", vars.get("--estop-text"), `--grad-btn(${stop})`, stop]);
    pairsOnBg.push(["--text", vars.get("--text"), `--grad-btn(${stop})`, stop]);
  }

  for (const [fgName, fgVal, bgName, bgVal] of pairsOnBg) {
    assert.ok(fgVal, `missing ${fgName}`);
    assert.ok(bgVal, `missing ${bgName}`);
    const ratio = contrastRatio(fgVal, bgVal);
    assert.ok(
      ratio >= 4.5,
      `contrast ${fgName} (${fgVal}) on ${bgName} (${bgVal}) = ${ratio.toFixed(2)}:1 (< 4.5:1)`,
    );
  }
});

test("R67: ember.css defines new tokens, aliases, glass recipe with fallbacks, type scale, and button states", () => {
  const css = readFileSync(fileURLToPath(new URL("./ember.css", import.meta.url)), "utf8");
  const vars = parseRootVars(css);

  // R67 section 1 tokens + legacy aliases
  const requiredVars = [
    "--bg-ink",
    "--surface-1",
    "--surface-2",
    "--inset",
    "--surface-solid",
    "--line",
    "--line-2",
    "--line-divider",
    "--text-hi",
    "--text",
    "--text-dim",
    "--text-faint",
    "--accent",
    "--accent-deep",
    "--accent-ink",
    "--accent-soft",
    "--ok-soft",
    "--attn-soft",
    "--block-soft",
    "--off-soft",
    "--font-serif",
    "--font-sans",
    "--font-ui",
    "--font-mono",
    "--rad",
    "--rad-sm",
    "--rad-pill",
    "--shadow-panel",
    "--ease",
    "--t-fast",
    "--t-med",
    // Legacy aliases
    "--bg",
    "--bg-2",
    "--card",
    "--card-2",
    "--elev",
    "--card-glass",
    "--border",
    "--border-2",
    "--muted",
    "--faint",
    "--accent-2",
    "--grad",
    "--grad-btn",
  ];
  for (const name of requiredVars) {
    assert.ok(vars.has(name), `missing ${name} in ember.css :root`);
  }

  // AA contrast for R67 text tokens on --surface-solid and --accent-ink on --accent/--accent-deep
  const surfaceSolid = vars.get("--surface-solid");
  assert.ok(contrastRatio(vars.get("--text-hi"), surfaceSolid) >= 4.5, "--text-hi on --surface-solid >= 4.5:1");
  assert.ok(contrastRatio(vars.get("--text-dim"), surfaceSolid) >= 4.5, "--text-dim on --surface-solid >= 4.5:1");
  assert.ok(contrastRatio(vars.get("--text-faint"), surfaceSolid) >= 4.5, "--text-faint on --surface-solid >= 4.5:1");
  assert.ok(contrastRatio(vars.get("--accent-ink"), vars.get("--accent")) >= 4.5, "--accent-ink on --accent >= 4.5:1");
  assert.ok(contrastRatio(vars.get("--accent-ink"), vars.get("--accent-deep")) >= 4.5, "--accent-ink on --accent-deep >= 4.5:1");

  // Glass recipe + solid fallbacks
  assert.match(css, /\.card[\s\S]*\.panel[\s\S]*\.glass/);
  assert.match(css, /backdrop-filter:\s*blur\(14px\)/);
  assert.match(css, /@supports\s+not\s*\(\(backdrop-filter:/);
  assert.match(css, /@media\s*\(prefers-reduced-transparency:\s*reduce\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  // Type scale: serif titles, sans UI
  assert.match(vars.get("--font-serif"), /Spectral/);
  assert.match(vars.get("--font-sans"), /Arial/);

  // Buttons: primary, ghost, danger, sm, hover, active, focus-visible, disabled
  assert.match(css, /\.btn\s*\{[^}]*height:\s*40px/s);
  assert.match(css, /\.btn\.sm[\s\S]*height:\s*32px/s);
  assert.match(css, /\.btn\.primary/);
  assert.match(css, /\.btn\.ghost/);
  assert.match(css, /\.btn\.danger/);
  assert.match(css, /\.btn:hover/);
  assert.match(css, /\.btn:active/);
  assert.match(css, /\.btn:focus-visible/);
  assert.match(css, /\.btn:disabled/);
});

test("R102: ember.css uses pyramid background (startup.jpg) with light overlay (alpha <= 0.45)", () => {
  const css = readFileSync(fileURLToPath(new URL("./ember.css", import.meta.url)), "utf8");
  const bodyBeforeMatch = css.match(/body::before\s*\{([^}]*)\}/s);
  assert.ok(bodyBeforeMatch, "body::before rule block must exist in ember.css");
  const bodyBefore = bodyBeforeMatch[1];

  const urlMatch = bodyBefore.match(/url\(\s*["']?([^"')]*startup\.jpg)["']?\s*\)/);
  assert.ok(urlMatch, "body::before must reference startup.jpg");
  const assetPath = fileURLToPath(new URL(`./${urlMatch[1]}`, import.meta.url));
  assert.ok(existsSync(assetPath), `referenced asset ${urlMatch[1]} must exist on disk`);
  assert.doesNotMatch(css, /bg-shapes-final\.webp/, "ember.css must not reference bg-shapes-final.webp");

  const bgMatch = bodyBefore.match(/background\s*:\s*([^;]+);/s);
  assert.ok(bgMatch, "body::before must define a background property");
  const rgbaMatches = [...bgMatch[1].matchAll(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9]*\.?[0-9]+)\s*\)/g)];
  assert.ok(rgbaMatches.length > 0, "body::before background must include rgba() color stops");
  for (const match of rgbaMatches) {
    const alpha = parseFloat(match[1]);
    assert.ok(
      Number.isFinite(alpha) && alpha <= 0.45,
      `body::before background rgba alpha ${alpha} must be <= 0.45`,
    );
  }
});
