// R41 tests for loading.mjs and loading.css (DOM-free via FakeDocument).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { createPageLoader, setButtonLoading, setSlowNote, withButtonLoading } from "./loading.mjs";

test("loading.mjs never uses innerHTML and loading.css uses ember tokens", () => {
  const src = readFileSync(new URL("./loading.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);

  const css = readFileSync(new URL("./loading.css", import.meta.url), "utf8");
  assert.match(css, /var\(--grad/);
  assert.match(css, /\.trellis-progress-bar/);
  assert.match(css, /\.trellis-spinner/);
});

test("setButtonLoading disables button, sets aria-busy + spinner, and restores cleanly", () => {
  const doc = new FakeDocument();
  const btn = doc.createElement("button");
  btn.textContent = "Save";
  doc.body.append(btn);

  setButtonLoading(btn, true);
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute("aria-busy"), "true");
  assert.equal(btn.classList.contains("is-loading"), true);
  assert.ok(btn.querySelector(".trellis-spinner"));

  setButtonLoading(btn, false);
  assert.equal(btn.disabled, false);
  assert.notEqual(btn.getAttribute("aria-busy"), "true");
  assert.equal(btn.classList.contains("is-loading"), false);
  assert.equal(btn.querySelector(".trellis-spinner"), null);
});

test("createPageLoader reference-counts concurrent operations and withButtonLoading clears on error", async () => {
  const doc = new FakeDocument();
  const loader = createPageLoader(doc);
  const bar = doc.body.querySelector(".trellis-progress-bar");
  assert.ok(bar);
  assert.equal(bar.hidden, true);

  loader.start();
  loader.start();
  assert.equal(bar.hidden, false);
  assert.equal(doc.body.getAttribute("aria-busy"), "true");

  loader.stop();
  assert.equal(bar.hidden, false);
  loader.stop();
  assert.equal(bar.hidden, true);
  assert.notEqual(doc.body.getAttribute("aria-busy"), "true");

  const btn = doc.createElement("button");
  btn.textContent = "Continue";
  doc.body.append(btn);

  await assert.rejects(
    withButtonLoading(
      btn,
      async () => {
        assert.equal(btn.disabled, true);
        assert.equal(bar.hidden, false);
        throw new Error("boom");
      },
      loader,
    ),
    /boom/,
  );

  assert.equal(btn.disabled, false);
  assert.equal(bar.hidden, true);
  loader.destroy();
});

test("createPageLoader shares one bar safely across multiple loaders; destroying one keeps others working", () => {
  const doc = new FakeDocument();
  const loaderA = createPageLoader(doc);
  const loaderB = createPageLoader(doc);
  const bar = doc.body.querySelector(".trellis-progress-bar");
  assert.ok(bar);

  loaderA.start();
  loaderB.start();
  assert.equal(bar.hidden, false);
  assert.equal(doc.body.getAttribute("aria-busy"), "true");

  // Destroying loaderB while loaderA is still active must not remove the bar or clear aria-busy.
  loaderB.destroy();
  assert.equal(doc.body.querySelector(".trellis-progress-bar"), bar);
  assert.equal(bar.hidden, false);
  assert.equal(doc.body.getAttribute("aria-busy"), "true");

  loaderA.stop();
  assert.equal(bar.hidden, true);
  assert.notEqual(doc.body.getAttribute("aria-busy"), "true");

  // loaderA can still show the bar on a later operation after loaderB was destroyed.
  loaderA.start();
  assert.equal(bar.hidden, false);
  loaderA.stop();
  assert.equal(bar.hidden, true);

  loaderA.destroy();
  assert.equal(doc.body.querySelector(".trellis-progress-bar"), null);
});

test("setSlowNote shows and hides the Connecting / slow to answer note", () => {
  const doc = new FakeDocument();
  setSlowNote(doc, true);
  const note = doc.body.querySelector(".trellis-slow-note");
  assert.ok(note, "slow note element should be created");
  assert.equal(note.hidden, false);
  assert.equal(note.getAttribute("role"), "status");
  assert.match(note.textContent, /Connecting.*Trellis is slow to answer/);

  setSlowNote(doc, false);
  assert.equal(note.hidden, true);
});
