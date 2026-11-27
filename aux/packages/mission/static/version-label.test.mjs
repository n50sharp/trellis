// Tests for shared static/version-label.mjs and HTML page wiring (R26).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { applyVersionLabel, formatVersionTag, initVersionLabel, insertVersionInBrand } from "./version-label.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const canvasHtmlPath = path.resolve(__dirname, "../../canvas/static/index.html");

function makeFakeDoc(title, headings) {
  const h1s = headings.map((h) => {
    const firstChild = h.hasChildSpan
      ? { nodeType: 3, nodeValue: h.text }
      : null;
    return {
      firstChild,
      children: h.hasChildSpan ? [{}] : [],
      textContent: h.text,
    };
  });
  return {
    title,
    querySelectorAll(sel) {
      return sel === "h1" ? h1s : [];
    },
    _h1s: h1s,
  };
}

test("formatVersionTag normalizes leading v and rejects empty values", () => {
  assert.equal(formatVersionTag("0.10.1"), "v0.10.1");
  assert.equal(formatVersionTag("v0.10.1"), "v0.10.1");
  assert.equal(formatVersionTag(""), "");
  assert.equal(formatVersionTag(undefined), "");
});

test("insertVersionInBrand formats overlord, minion, and canvas titles without duplicating", () => {
  assert.equal(insertVersionInBrand("Trellis beta · Operation", "0.10.1"), "Trellis beta v0.10.1 · Operation");
  assert.equal(insertVersionInBrand("Trellis beta", "0.10.1"), "Trellis beta v0.10.1");
  assert.equal(insertVersionInBrand("Trellis beta Mission", "0.10.1"), "Trellis beta v0.10.1 Mission");
  assert.equal(insertVersionInBrand("Trellis beta App Canvas", "0.10.1"), "Trellis beta v0.10.1 App Canvas");
  assert.equal(insertVersionInBrand("Trellis beta — First-run setup", "0.10.1"), "Trellis beta v0.10.1 — First-run setup");
  assert.equal(insertVersionInBrand("Trellis minion beta · Operation", "0.10.1"), "Trellis minion beta v0.10.1 · Operation");
  assert.equal(insertVersionInBrand("Trellis minion beta · Join the overlord", "0.10.1"), "Trellis minion beta v0.10.1 · Join the overlord");
  assert.equal(insertVersionInBrand("Trellis minion beta", "0.10.1"), "Trellis minion beta v0.10.1");
  assert.equal(insertVersionInBrand("Set up your fleet.", "0.10.1"), "Set up your fleet.");
  assert.equal(insertVersionInBrand("Trellis beta v0.10.1 · Operation", "0.10.1"), "Trellis beta v0.10.1 · Operation");
});

test("applyVersionLabel updates title and brand h1 while preserving child spans and unrelated h1s", () => {
  const doc = makeFakeDoc("Trellis beta — First-run setup", [
    { text: "Trellis beta", hasChildSpan: false },
    { text: "Set up your fleet.", hasChildSpan: false },
  ]);
  applyVersionLabel(doc, "0.10.1");
  assert.equal(doc.title, "Trellis beta v0.10.1 — First-run setup");
  assert.equal(doc._h1s[0].textContent, "Trellis beta v0.10.1");
  assert.equal(doc._h1s[1].textContent, "Set up your fleet.");

  const minionDoc = makeFakeDoc("Trellis minion beta · Operation", [
    { text: "Trellis minion beta", hasChildSpan: true },
  ]);
  applyVersionLabel(minionDoc, "0.10.1");
  assert.equal(minionDoc.title, "Trellis minion beta v0.10.1 · Operation");
  assert.equal(minionDoc._h1s[0].firstChild.nodeValue, "Trellis minion beta v0.10.1");
});

test("initVersionLabel fetches /mission/api/version and leaves plain title on failure", async () => {
  const okDoc = makeFakeDoc("Trellis beta · Operation", [{ text: "Trellis beta", hasChildSpan: true }]);
  await initVersionLabel({
    doc: okDoc,
    fetchFn: async () => new Response(JSON.stringify({ version: "0.10.1", build: {} }), { status: 200 }),
  });
  assert.equal(okDoc.title, "Trellis beta v0.10.1 · Operation");
  assert.equal(okDoc._h1s[0].firstChild.nodeValue, "Trellis beta v0.10.1");

  const failDoc = makeFakeDoc("Trellis beta · Operation", [{ text: "Trellis beta", hasChildSpan: true }]);
  await initVersionLabel({
    doc: failDoc,
    fetchFn: async () => {
      throw new Error("network down");
    },
  });
  assert.equal(failDoc.title, "Trellis beta · Operation");
  assert.equal(failDoc._h1s[0].firstChild.nodeValue, "Trellis beta");
});

test("every Trellis mission HTML page and canvas index.html loads version-label.mjs", () => {
  const missionPages = [
    "index.html",
    "welcome.html",
    "mission-setup.html",
    "team.html",
    "operate.html",
    "setup.html",
    "join.html",
    "minion-operate.html",
  ];
  for (const page of missionPages) {
    const html = fs.readFileSync(path.join(__dirname, page), "utf8");
    assert.match(html, /version-label\.mjs/, `${page} should load version-label.mjs`);
  }
  const canvasHtml = fs.readFileSync(canvasHtmlPath, "utf8");
  assert.match(canvasHtml, /\/mission\/static\/version-label\.mjs/, "canvas index.html should load /mission/static/version-label.mjs");
});
