// R104a: Kheira v0.1.0 branding tests across mission, canvas, and browser-ext static assets.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { initStartupScreen } from "./startup.mjs";
import { insertVersionInBrand } from "./version-label.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packagesDir = path.resolve(__dirname, "..", "..");
const missionStaticDir = __dirname;
const canvasIndexHtml = path.join(packagesDir, "canvas", "static", "index.html");
const browserExtDir = path.join(packagesDir, "browser-ext", "static");
const browserExtSidepanelHtml = path.join(browserExtDir, "sidepanel.html");
const browserExtManifest = path.join(browserExtDir, "manifest.json");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function extractStringLiterals(source) {
  const clean = stripComments(source);
  const literals = [];
  const re = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    literals.push(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return literals;
}

function listMissionHtmlFiles() {
  return fs
    .readdirSync(missionStaticDir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .map((f) => path.join(missionStaticDir, f));
}

function checkHtmlForTrellis(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const stripped = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");

  const hits = [];

  const titleMatch = stripped.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch && /\bTrellis\b/i.test(titleMatch[1])) {
    hits.push(`<title>: ${titleMatch[1].trim()}`);
  }

  // Visible text nodes between > and <
  const textRe = />([^<]+)</g;
  let m;
  while ((m = textRe.exec(stripped)) !== null) {
    const text = m[1].trim();
    if (text && /\bTrellis\b/i.test(text)) {
      hits.push(`text: ${text}`);
    }
  }

  // Attributes: title, aria-label, placeholder, alt
  const attrRe = /\b(title|aria-label|placeholder|alt)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  while ((m = attrRe.exec(stripped)) !== null) {
    const val = m[2] ?? m[3] ?? "";
    if (/\bTrellis\b/i.test(val)) {
      hits.push(`${m[1]}: ${val}`);
    }
  }

  return hits;
}

test("R104a: HTML files contain no visible Trellis brand references", () => {
  const htmlFiles = [
    ...listMissionHtmlFiles(),
    canvasIndexHtml,
    browserExtSidepanelHtml,
  ];
  const failures = [];
  for (const filePath of htmlFiles) {
    const hits = checkHtmlForTrellis(filePath);
    if (hits.length > 0) {
      failures.push(`${path.relative(packagesDir, filePath)}: ${hits.join(" | ")}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("R104a: version-label.mjs inserts version into Kheira brand titles", () => {
  assert.equal(
    insertVersionInBrand("Kheira beta · Operation", "1.0.0"),
    "Kheira beta v1.0.0 · Operation",
  );
  assert.equal(
    insertVersionInBrand("Kheira minion beta · Operation", "1.0.0"),
    "Kheira minion beta v1.0.0 · Operation",
  );
});

test("R104a: loading.mjs does not contain 'Trellis is slow to answer'", () => {
  const src = fs.readFileSync(path.join(missionStaticDir, "loading.mjs"), "utf8");
  assert.equal(src.includes("Trellis is slow to answer"), false);
});

test("R104a: restart.mjs contains no Trellis in any string literal", () => {
  const src = fs.readFileSync(path.join(missionStaticDir, "restart.mjs"), "utf8");
  const literals = extractStringLiterals(src);
  const bad = literals.filter((s) => /\bTrellis\b/i.test(s));
  assert.deepEqual(bad, []);
});

test("R104a: startup.mjs initStartupScreen sets Kheira aria-label and title", () => {
  const doc = new FakeDocument();
  const win = {
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const timers = {
    now: () => 0,
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const ctrl = initStartupScreen({
    doc,
    win,
    storage: null,
    fetchFn: null,
    timers,
  });
  try {
    const stage = doc.body.children.find((el) => el.className?.includes("startup-stage"));
    assert.ok(stage, "startup-stage element should be mounted");
    const ariaLabel = stage.getAttribute("aria-label");
    assert.equal(ariaLabel, "Kheira starting up");
    assert.equal(/\bTrellis\b/i.test(ariaLabel), false);

    const h1 = stage.querySelector("h1");
    assert.ok(h1, "startup h1 title should exist");
    assert.equal(h1.textContent, "Kheira");
    assert.equal(/\bTrellis\b/i.test(h1.textContent), false);
  } finally {
    ctrl?.destroy?.();
  }
});

test("R104a: welcome.mjs, team.mjs, and assist-panel.mjs have no visible Trellis text", () => {
  const files = ["welcome.mjs", "team.mjs", "assist-panel.mjs"];
  const visibleTrellisRe = /(?<![-_.\w])Trellis(?![-_.\w])/i;
  const failures = [];
  for (const name of files) {
    const src = fs.readFileSync(path.join(missionStaticDir, name), "utf8");
    const literals = extractStringLiterals(src);
    for (const s of literals) {
      if (visibleTrellisRe.test(s)) {
        failures.push(`${name}: ${JSON.stringify(s)}`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("R104a: browser-ext manifest.json uses Kheira branding", () => {
  const manifest = JSON.parse(fs.readFileSync(browserExtManifest, "utf8"));
  assert.equal(manifest.name, "Kheira Browser Extension Beta");
  assert.equal(manifest.short_name, "Kheira beta");
  assert.equal(manifest.action?.default_title, "Kheira Browser Extension Beta");
  assert.equal(/\bTrellis\b/i.test(manifest.description ?? ""), false);
  assert.equal(/\bKheira\b/.test(manifest.description ?? ""), true);
});
