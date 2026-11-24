// T124 setup page tests (DOM-free, run through src/ops/setup.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { classifyMachine, deriveStepModel, mountSetup, renderJoinList } from "./setup.mjs";

function makeSetupDom() {
  const doc = new FakeDocument();
  const root = doc.createElement("div");

  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };

  const ownerBadge = make("span", "owner-login");
  const ownerGreeting = make("p", "owner-greeting");
  const ownerHost = make("span", "overlord-host");
  const getDirWarn = make("p", "getdir-warning");
  getDirWarn.hidden = true;

  const step1 = make("section", "step-owner", "rstep");
  const step2 = make("section", "step-authkey", "rstep");
  const step3 = make("section", "step-install", "rstep");
  const step4 = make("section", "step-join", "rstep");

  const authkeyForm = make("form", "authkey-form");
  const authkeyInput = make("input", "authkey-input");
  const authkeySave = make("button", "authkey-save");
  const authkeyDone = make("p", "authkey-done");
  const authkeyFeedback = make("p", "authkey-feedback");
  authkeyForm.append(authkeyInput, authkeySave);

  const osLinux = make("button", "os-linux");
  const osWindows = make("button", "os-windows");
  const installLine = make("pre", "install-line");
  const copyBtn = make("button", "copy-btn");
  const installExpiry = make("span", "install-expiry");
  const installFeedback = make("p", "install-feedback");

  const joinList = make("div", "join-list");
  const joinNote = make("p", "join-note");
  const openMissionBtn = make("a", "open-mission-btn");
  openMissionBtn.href = "/mission/";

  step1.append(ownerGreeting, ownerHost, getDirWarn);
  step2.append(authkeyForm, authkeyDone, authkeyFeedback);
  step3.append(osLinux, osWindows, installLine, copyBtn, installExpiry, installFeedback);
  step4.append(joinList, joinNote);
  root.append(ownerBadge, step1, step2, step3, step4, openMissionBtn);
  doc.body.append(root);
  return { doc, root };
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      return { ok: false, status: 404, json: async () => ({ ok: false, message: "not found" }) };
    }
    const res = await handler(body, calls);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };
  return { fetch, calls };
}

test("setup.mjs and setup.html never use innerHTML or hard-code demo host names", () => {
  const js = readFileSync(new URL("./setup.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  const html = readFileSync(new URL("./setup.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /ryzen/i);
  assert.doesNotMatch(js, /ryzen/i);
});

test("setup.html links theme/ember.css first, includes #stop-slot, stop.mjs and Open the mission page", () => {
  const html = readFileSync(new URL("./setup.html", import.meta.url), "utf8");
  const emberIdx = html.indexOf("./theme/ember.css");
  const setupCssIdx = html.indexOf("./setup.css");
  assert.notEqual(emberIdx, -1, "must link ./theme/ember.css");
  assert.notEqual(setupCssIdx, -1, "must link ./setup.css");
  assert.ok(emberIdx < setupCssIdx, "theme/ember.css must come before setup.css");
  assert.match(html, /<div\s+id="stop-slot"\s*><\/div>/);
  assert.match(html, /src="\/mission\/static\/stop\.mjs"/);
  assert.match(html, /href="\/mission\/"[^>]*>Open the mission page</);
});

test("deriveStepModel reflects owner login, authkey visibility, install line, and 501 fallback", () => {
  const missingKey = deriveStepModel(
    { owner_login: "alice@example", authkey_present: false, get_dir_ok: true, overlord_host: "hub" },
    { authkeySaved: false, installLine: null, machines: [], machinesStatus: 501 },
  );
  assert.equal(missingKey.ownerText, "You are alice@example");
  assert.equal(missingKey.showAuthKey, true);
  assert.equal(missingKey.step1Done, true);
  assert.equal(missingKey.step2Done, false);
  assert.equal(missingKey.joinMessage, "join list not ready");

  const withKey = deriveStepModel(
    { owner_login: "alice@example", authkey_present: true, get_dir_ok: true, overlord_host: "hub" },
    {
      authkeySaved: false,
      installLine: { os: "linux", line: "curl ...", expires_at: "2026-11-24T22:00:00Z" },
      machines: [{ node_id: "n2", host: "winbox", os: "windows", role: "minion", state: "active", online: true }],
      machinesStatus: 200,
    },
  );
  assert.equal(withKey.showAuthKey, false);
  assert.equal(withKey.step2Done, true);
  assert.equal(withKey.step3Done, true);
  assert.equal(withKey.step4Done, true);
});

test("mountSetup loads /ops/setup, shows authkey field only when missing, and submits authkey + OS install line", async () => {
  const { doc, root } = makeSetupDom();
  let hasKey = false;
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({
      status: 200,
      body: { owner_login: "alice@tailnet", authkey_present: hasKey, get_dir_ok: true, overlord_host: "overlord-1" },
    }),
    "POST /ops/setup/authkey": (body) => {
      assert.deepEqual(body, { authkey: "tskey-auth-123" });
      hasKey = true;
      return { status: 200, body: { ok: true } };
    },
    "POST /ops/setup/install-line": (body) => ({
      status: 200,
      body: {
        os: body.os,
        line: body.os === "windows" ? "irm https://overlord/get/install.ps1 | iex" : "curl -fsSL https://overlord/get/install.sh | sh",
        expires_at: "2026-11-24T23:00:00Z",
      },
    }),
    "GET /mission/api/machines": () => ({
      status: 501,
      body: { error: "E_UNAVAILABLE" },
    }),
  });

  const copied = [];
  const intervals = [];
  const ctrl = mountSetup(root, {
    doc,
    fetch,
    clipboard: { writeText: async (t) => copied.push(t) },
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
  });
  await ctrl.ready;

  assert.equal(doc.getElementById("owner-greeting").textContent, "You are alice@tailnet");
  assert.equal(doc.getElementById("authkey-form").hidden, false);
  assert.equal(doc.getElementById("join-note").textContent, "join list not ready");
  assert.equal(intervals[0].ms, 2000);

  // Submit auth key -> hides field
  doc.getElementById("authkey-input").value = "tskey-auth-123";
  await ctrl.saveAuthKey();
  assert.equal(doc.getElementById("authkey-form").hidden, true);
  assert.equal(doc.getElementById("authkey-done").hidden, false);

  // Pick Windows -> posts {os: "windows"} and updates install line + expiry, then Copy works
  await ctrl.selectOs("windows");
  assert.equal(doc.getElementById("install-line").textContent, "irm https://overlord/get/install.ps1 | iex");
  assert.match(doc.getElementById("install-expiry").textContent, /2026-11-24T23:00:00Z/);
  await ctrl.copyInstallLine();
  assert.deepEqual(copied, ["irm https://overlord/get/install.ps1 | iex"]);
  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/ops/setup/install-line" && c.body.os === "windows"));

  // Poll continues on 501
  await intervals[0].fn();
  assert.equal(calls.filter((c) => c.url === "/mission/api/machines").length, 2);
  assert.equal(doc.getElementById("join-note").textContent, "join list not ready");
  ctrl.close();
});

test("join list hides authkey when authkey_present is true, shows Approve on quarantined nodes, and shows green joined for active online minion", async () => {
  const { doc, root } = makeSetupDom();
  let nodeState = "quarantined";
  const { fetch, calls } = makeFakeFetch({
    "GET /ops/setup": () => ({
      status: 200,
      body: { owner_login: "bob@tailnet", authkey_present: true, get_dir_ok: true, overlord_host: "hub" },
    }),
    "POST /ops/setup/install-line": (body) => ({
      status: 200,
      body: { os: body.os, line: "curl -fsSL https://hub/get/install.sh | sh", expires_at: "2026-11-24T23:00:00Z" },
    }),
    "GET /mission/api/machines": () => ({
      status: 200,
      body: {
        machines: [
          { node_id: "node-overlord", host: "hub", os: "linux", role: "overlord", state: "active", online: true },
          { node_id: "node-42", host: "workstation", os: "windows", role: "minion", state: nodeState, online: true },
        ],
      },
    }),
    "POST /ops/setup/approve/node-42": () => {
      nodeState = "active";
      return { status: 200, body: { ok: true, node_id: "node-42", state: "active" } };
    },
  });

  const ctrl = mountSetup(root, {
    doc,
    fetch,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  await ctrl.ready;

  assert.equal(doc.getElementById("authkey-form").hidden, true);
  const approveBtn = root.querySelector(".approve-btn");
  assert.ok(approveBtn, "quarantined node must render an Approve button");
  assert.equal(approveBtn.textContent, "Approve");

  approveBtn.click();
  // Wait for async approve + refresh
  await new Promise((r) => setTimeout(r, 10));

  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/ops/setup/approve/node-42"));
  assert.equal(root.querySelector(".approve-btn"), null);
  const joinedRow = root.querySelectorAll(".jrow").find((r) => r.dataset.nodeId === "node-42");
  assert.ok(joinedRow);
  assert.ok(joinedRow.classList.contains("joined"));
  assert.match(joinedRow.textContent, /joined/);
  assert.equal(classifyMachine({ node_id: "node-42", role: "minion", state: "active", online: true }).badgeText, "joined");
  assert.equal(root.all().reduce((n, e) => n + e.innerHTMLWrites, 0), 0);

  // Also test direct renderJoinList 501 fallback
  const isolated = doc.createElement("div");
  renderJoinList(isolated, [], { doc, status: 501 });
  assert.equal(isolated.textContent, "");
  ctrl.close();
});
