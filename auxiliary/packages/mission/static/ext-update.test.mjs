// D100 (Kheira v1.0.4): minion and overlord pages show one plain line with a download link when the connected add-on version is OLDER, and nothing when it is equal or newer.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { extUpdateParts } from "./ext-update.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";

test("V13A: the page's rule is only-if-older (unit): older shows, equal and newer show nothing", () => {
  assert.equal(extUpdateParts({ connected: true, ext_version: "1.0.3", current_ext_version: "1.0.4" }) !== null, true);
  assert.equal(extUpdateParts({ connected: true, ext_version: "1.0.4", current_ext_version: "1.0.4" }), null);
  assert.equal(extUpdateParts({ connected: true, ext_version: "1.0.5", current_ext_version: "1.0.4" }), null);
});

function makeMinionDoc() {
  const doc = new FakeDocument();
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  add("span", "link-state");
  add("span", "owner-login");
  add("button", "menu-btn");
  add("nav", "menu");
  add("button", "menu-connect-browser-btn");
  add("button", "reset-btn");
  add("p", "ext-update-banner").hidden = true;
  add("main", "operate-root");
  add("ul", "tasks-list");
  add("p", "tasks-empty");
  add("span", "tasks-count");
  add("div", "assist-slot");
  add("div", "browser-dialog-backdrop").hidden = true;
  add("code", "browser-address");
  add("code", "browser-ticket");
  add("span", "browser-timer");
  add("a", "browser-download");
  add("p", "browser-status");
  add("ul", "browser-tabs");
  add("p", "browser-error");
  add("button", "browser-new-btn");
  add("button", "browser-close-btn");
  add("div", "reset-dialog").hidden = true;
  add("p", "reset-error");
  add("button", "reset-cancel");
  add("button", "reset-confirm");
  add("select", "pane-picker");
  add("iframe", "canvas-frame");
  add("div", "canvas-empty");
  add("span", "mode-chip").hidden = true;
  return doc;
}

function makeOverlordDoc() {
  const doc = new FakeDocument();
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  add("div", "flow-slot");
  add("span", "mission-state");
  add("span", "sample-tag").hidden = true;
  add("select", "mission-picker");
  add("span", "owner-login");
  add("p", "operate-feedback").hidden = true;
  add("p", "ext-update-banner").hidden = true;
  add("div", "assist-slot");
  add("div", "browser-dialog-backdrop").hidden = true;
  add("code", "browser-address");
  add("code", "browser-ticket");
  add("span", "browser-timer");
  add("a", "browser-download");
  add("p", "browser-status");
  add("ul", "browser-tabs");
  add("p", "browser-error");
  return doc;
}

function mockFetch(routes) {
  return async (url) => {
    const path = String(url).split("?")[0];
    const fn = routes[path];
    if (!fn) return { ok: false, status: 404, json: async () => ({}) };
    const r = fn();
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  };
}

test("D100: minion page shows plain update line and zip link when the add-on is older, and hides it when it is newer", async () => {
  const doc1 = makeMinionDoc();
  const m1 = mountMinionOperate({
    doc: doc1,
    pollMs: 0,
    mountAssist: () => ({ close() {} }),
    fetch: mockFetch({
      "/mission/api/tasks": () => ({ status: 200, body: { tasks: [] } }),
      "/mission/api/flow": () => ({ status: 200, body: { setup_complete: true, link_state: "joined", login: "ngom" } }),
      "/mission/api/panes": () => ({ status: 200, body: { panes: [], shared_main: null } }),
      "/mission/api/mode": () => ({ status: 200, body: { mode: "operator" } }),
      "/mission/api/browser/status": () => ({
        status: 200,
        body: { connected: true, browser: "Edge", ext_version: "1.0.3", current_ext_version: "1.0.4", download: "/get/trellis-browser-ext.zip", tabs: [] },
      }),
    }),
  });
  await m1.ready;
  const banner1 = doc1.getElementById("ext-update-banner");
  assert.equal(banner1.hidden, false);
  assert.equal(
    banner1.textContent,
    "Your Edge add-on is 1.0.3, Kheira is 1.0.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here",
  );
  const links1 = banner1.children.filter((c) => c.tagName === "A");
  assert.equal(links1.length, 1);
  assert.equal(links1[0].href, "/get/trellis-browser-ext.zip");
  assert.equal(links1[0].textContent, "here");
  m1.close();

  const doc2 = makeMinionDoc();
  const m2 = mountMinionOperate({
    doc: doc2,
    pollMs: 0,
    mountAssist: () => ({ close() {} }),
    fetch: mockFetch({
      "/mission/api/tasks": () => ({ status: 200, body: { tasks: [] } }),
      "/mission/api/flow": () => ({ status: 200, body: { setup_complete: true, link_state: "joined", login: "ngom" } }),
      "/mission/api/panes": () => ({ status: 200, body: { panes: [], shared_main: null } }),
      "/mission/api/mode": () => ({ status: 200, body: { mode: "operator" } }),
      "/mission/api/browser/status": () => ({
        status: 200,
        body: { connected: true, browser: "Edge", ext_version: "1.0.5", current_ext_version: "1.0.4", download: "/get/trellis-browser-ext.zip", tabs: [] },
      }),
    }),
  });
  await m2.ready;
  const banner2 = doc2.getElementById("ext-update-banner");
  assert.equal(banner2.hidden, true);
  assert.equal(banner2.textContent, "");
  m2.close();
});

test("D100: overlord page shows plain update line and zip link when the add-on is older, and hides it when it is newer", async () => {
  const doc1 = makeOverlordDoc();
  const o1 = mountOperate(doc1, {
    canvasPollMs: 0,
    minionListMs: 0,
    idlePollMs: 0,
    mountAssist: () => ({ close() {} }),
    fetch: mockFetch({
      "/mission/api/missions": () => ({ status: 200, body: { login: "ngom", missions: [] } }),
      "/mission/api/browser/status": () => ({
        status: 200,
        body: { connected: true, browser: "Edge", ext_version: "1.0.3", current_ext_version: "1.0.4", download: "/get/trellis-browser-ext.zip", tabs: [] },
      }),
    }),
  });
  await o1.ready;
  const banner1 = doc1.getElementById("ext-update-banner");
  assert.equal(banner1.hidden, false);
  assert.equal(
    banner1.textContent,
    "Your Edge add-on is 1.0.3, Kheira is 1.0.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here",
  );
  const links1 = banner1.children.filter((c) => c.tagName === "A");
  assert.equal(links1.length, 1);
  assert.equal(links1[0].href, "/get/trellis-browser-ext.zip");
  o1.close();

  const doc2 = makeOverlordDoc();
  const o2 = mountOperate(doc2, {
    canvasPollMs: 0,
    minionListMs: 0,
    idlePollMs: 0,
    mountAssist: () => ({ close() {} }),
    fetch: mockFetch({
      "/mission/api/missions": () => ({ status: 200, body: { login: "ngom", missions: [] } }),
      "/mission/api/browser/status": () => ({
        status: 200,
        body: { connected: true, browser: "Edge", ext_version: "1.0.5", current_ext_version: "1.0.4", download: "/get/trellis-browser-ext.zip", tabs: [] },
      }),
    }),
  });
  await o2.ready;
  const banner2 = doc2.getElementById("ext-update-banner");
  assert.equal(banner2.hidden, true);
  assert.equal(banner2.textContent, "");
  o2.close();
});
