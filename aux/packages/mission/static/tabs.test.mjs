// T109 tab shell and registry tests with a fake DOM (run through src/kanban/static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument, fakeLocation } from "../src/kanban/fakedom.ts";
import { LATER, registerBuiltinTabs } from "./tabs-builtin.mjs";
import { createTabRegistry, tabsFor } from "./tabs.mjs";

const noop = () => {};
const tab = (id, extra = {}) => ({ id, label: id, surfaces: ["page"], order: 1, render: noop, ...extra });

test("a duplicate id throws; replaceTab is the one allowed overwrite", () => {
  const r = createTabRegistry();
  r.registerTab(tab("alpha"));
  assert.throws(() => r.registerTab(tab("alpha")), /already registered/);
  const other = () => {};
  r.replaceTab({ id: "alpha", render: other });
  assert.equal(r.tabsFor("page")[0].render, other);
  assert.throws(() => r.replaceTab({ id: "nope", render: other }), /not registered/);
});

test("bad id, empty or unknown surfaces, bad order are rejected", () => {
  const r = createTabRegistry();
  for (const id of ["A", "1ab", "a", "a_b", "x".repeat(33)]) assert.throws(() => r.registerTab(tab(id)), /bad tab id/, id);
  assert.throws(() => r.registerTab(tab("ok", { surfaces: [] })), /non-empty/);
  assert.throws(() => r.registerTab(tab("ok", { surfaces: ["desk"] })), /unknown surface/);
  assert.throws(() => r.registerTab(tab("ok", { order: "1" })), /order/);
  assert.deepEqual(r.tabsFor("page"), []);
});

test("order and surface filter (ties by id)", () => {
  const r = createTabRegistry();
  r.registerTab(tab("zeta", { order: 1 }));
  r.registerTab(tab("beta", { order: 2, surfaces: ["page", "minion_panel"] }));
  r.registerTab(tab("alpha", { order: 1 }));
  r.registerTab(tab("panel", { order: 0, surfaces: ["overlord_panel"] }));
  assert.deepEqual(r.tabsFor("page").map((t) => t.id), ["alpha", "zeta", "beta"]);
  assert.deepEqual(r.tabsFor("minion_panel").map((t) => t.id), ["beta"]);
  assert.deepEqual(r.tabsFor("overlord_panel").map((t) => t.id), ["panel"]);
});

test("render runs once on first open; hidden tabs keep their DOM; open tab in #tab=", () => {
  const r = createTabRegistry();
  const calls = [];
  const render = (el, ctx) => {
    calls.push([el.id, ctx.surface, ctx.missionId]);
    const p = el.ownerDocument.createElement("p");
    p.textContent = `state of ${el.id}`;
    el.append(p);
  };
  r.registerTab(tab("one", { order: 1, render }));
  r.registerTab(tab("two", { order: 2, render }));
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  const loc = fakeLocation("#tab=two");
  const shell = r.mountTabs(el, "page", { missionId: "M1" }, { location: loc });
  assert.equal(shell.current(), "two");
  assert.deepEqual(calls, [["tab-two", "page", "M1"]]);
  shell.open("one");
  shell.open("two");
  shell.open("one");
  assert.equal(calls.length, 2);
  assert.equal(loc.hash, "#tab=one");
  const two = el.querySelector("#tab-two");
  assert.equal(two.hidden, true);
  assert.equal(two.textContent, "state of tab-two");
  el.querySelectorAll(".tabs-btn")[1].click();
  assert.equal(shell.current(), "two");
  assert.equal(two.hidden, false);
});

test("a throwing render shows its error in that tab only", () => {
  const r = createTabRegistry();
  r.registerTab(tab("bad", { order: 1, render: () => { throw new Error("boom"); } }));
  r.registerTab(tab("good", { order: 2, render: (el) => el.append("fine") }));
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  const shell = r.mountTabs(el, "page", {}, { location: fakeLocation() });
  assert.match(el.querySelector("#tab-bad").textContent, /boom/);
  shell.open("good");
  assert.equal(el.querySelector("#tab-good").textContent, "fine");
});

test("the page tab list is the five operations tabs in order, Mission first", () => {
  const want = ["mission", "live", "findings", "machines", "approvals"];
  assert.deepEqual(tabsFor("page").map((t) => t.id), want); // the shared registry, filled on import
  const r = createTabRegistry();
  registerBuiltinTabs(r.registerTab);
  assert.deepEqual(r.tabsFor("page").map((t) => t.label), ["Mission", "Live", "Findings", "Machines", "Approvals"]);
});

test("Mission tab mounts the kanban above the chat; placeholder tabs do not render LATER", () => {
  const r = createTabRegistry();
  registerBuiltinTabs(r.registerTab);
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  doc.body.append(el);
  const fetch = async () => ({ ok: true, json: async () => ({ columns: {}, minions: [] }) });
  const shell = r.mountTabs(el, "page", { missionId: "M1", kanban: { fetch, EventSource: class { addEventListener() {} close() {} } } }, { location: fakeLocation() });
  const mission = el.querySelector("#tab-mission");
  assert.deepEqual(mission.children.map((c) => c.id), ["kanban", "chat"]);
  for (const tab of r.tabsFor("page")) {
    const tabEl = doc.createElement("div");
    tab.render(tabEl, {});
    assert.doesNotMatch(tabEl.textContent, new RegExp(LATER));
  }
});

test("grep check: no registered page tab's render path returns LATER", () => {
  const src = readFileSync(new URL("./tabs-builtin.mjs", import.meta.url), "utf8");
  const match = src.match(/export const PAGE_TABS = \[([\s\S]*?)\];/);
  assert.ok(match, "PAGE_TABS definition found");
  assert.doesNotMatch(match[1], /\blater\(/);
});
