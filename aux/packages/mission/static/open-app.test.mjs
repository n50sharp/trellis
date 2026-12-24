// Card t_da4bf081: the "Open app..." form (DOM-free; run through src/openapp/static.test.ts under the package test glob).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { browserAppLine, browserLineUrl, canOpen, hostKeyOf, mountOpenApp, needsAllow } from "./open-app.mjs";

const MACHINES = [
  { node_id: "m1", host: "build-box", online: true, state: "active" },
  { node_id: "m2", host: "laptop", online: false, state: "active" },
];
const KNOWN = [{ url: "http://wiki.lan:3000/", host: "wiki.lan:3000", source: "mission" }];

function rig({ post, open } = {}) {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const calls = [];
  const opened = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (init.method === "POST") {
      const r = post ? post(JSON.parse(init.body)) : { status: 200, body: { pane_id: "p-1", node_id: "m1", url: JSON.parse(init.body).url } };
      return { ok: r.status < 300, status: r.status, json: async () => r.body };
    }
    return { ok: true, status: 200, json: async () => ({ apps: KNOWN, ...(open ? { open: true } : {}) }) };
  };
  const h = mountOpenApp(doc, slot, { canvas: "main", getMissionId: () => "mis1", fetch, machines: async () => MACHINES, onOpened: (p) => opened.push(p) });
  const q = (cls) => slot.querySelector(`.${cls}`);
  const type = (v) => { q("open-app-url").value = v; q("open-app-url").dispatch("input"); };
  return { doc, slot, h, calls, opened, q, type };
}

test("pure helpers: host key, allow need, open gate", () => {
  assert.equal(hostKeyOf("http://Wiki.lan:3000/x"), "wiki.lan:3000");
  assert.equal(hostKeyOf("https://h/"), "h:443");
  for (const bad of ["file:///x", "javascript:alert(1)", "http://u:p@h/", "nope", ""]) assert.equal(hostKeyOf(bad), "", bad);
  assert.equal(needsAllow("http://wiki.lan:3000/other", KNOWN), false);
  assert.equal(needsAllow("http://new.lan:1/", KNOWN), true);
  assert.equal(needsAllow("garbage", KNOWN), false);
  assert.equal(canOpen({ node: "m1", url: "http://new.lan:1/", allowNeeded: true, allowed: false }), false);
  assert.equal(canOpen({ node: "m1", url: "http://new.lan:1/", allowNeeded: true, allowed: true }), true);
  assert.equal(canOpen({ node: "", url: "http://new.lan:1/", allowNeeded: false }), false);
});

test("the form lists the joined machines by name, offline ones disabled, and starts closed", async () => {
  const r = rig();
  assert.equal(r.q("open-app-form").hidden, true);
  assert.equal(r.q("open-app-btn").textContent, "Open app...");
  r.q("open-app-btn").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(r.q("open-app-form").hidden, false);
  const opts = r.q("open-app-machine").querySelectorAll("option");
  assert.deepEqual(opts.map((o) => o.textContent), ["Choose a machine", "build-box", "laptop (offline)"]);
  assert.equal(opts[2].disabled, true);
  assert.equal(opts[1].disabled, false);
});

test("Open is disabled until the allow box is ticked for a new host; a known host needs no box", async () => {
  const r = rig();
  await r.h.open();
  assert.equal(r.q("open-app-machine").value, "m1", "the only online machine is preselected");
  assert.equal(r.q("open-app-open").disabled, true, "no address yet");
  assert.match(r.calls[0].url, /\/missions\/mis1\/open-app\?node_id=m1$/);
  // known host, typed: no allow box, Open enabled
  r.type("http://wiki.lan:3000/page");
  assert.equal(r.h.state().allowVisible, false);
  assert.equal(r.q("open-app-open").disabled, false);
  // a new host: the box shows, default off, Open disabled until ticked
  r.type("http://new.lan:5000/");
  assert.equal(r.h.state().allowVisible, true);
  assert.equal(r.q("open-app-allow-box").checked, false);
  assert.equal(r.q("open-app-open").disabled, true);
  assert.equal(r.h.state().allowLabel, "Allow new.lan:5000 on build-box for this mission?");
  r.q("open-app-allow-box").checked = true;
  r.q("open-app-allow-box").dispatch("change");
  assert.equal(r.q("open-app-open").disabled, false);
  r.q("open-app-allow-box").checked = false;
  r.q("open-app-allow-box").dispatch("change");
  assert.equal(r.q("open-app-open").disabled, true);
  // an invalid address never enables Open
  r.type("javascript:alert(1)");
  assert.equal(r.q("open-app-open").disabled, true);
});

test("the picker lists 'This main machine (<hostname>)' first, then the minions", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const machines = [{ node_id: "m1", host: "build-box", online: true, state: "active", role: "minion" }, { node_id: "ov", host: "Ngom-RYZEN5800", online: true, state: "active", role: "overlord" }];
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ apps: [] }) });
  const h = mountOpenApp(doc, slot, { canvas: "main", getMissionId: () => "mis1", fetch, machines: async () => machines, onOpened: () => {} });
  await h.open();
  const opts = slot.querySelector(".open-app-machine").querySelectorAll("option");
  assert.deepEqual(opts.map((o) => o.textContent), ["Choose a machine", "This main machine (Ngom-RYZEN5800)", "build-box"]);
  assert.equal(opts[1].value, "ov");
});

test("picking a known app fills the address", async () => {
  const r = rig();
  await r.h.open();
  assert.equal(r.q("open-app-known").querySelectorAll("option").length, 2);
  r.q("open-app-known").value = "http://wiki.lan:3000/";
  r.q("open-app-known").dispatch("change");
  assert.equal(r.q("open-app-url").value, "http://wiki.lan:3000/");
  assert.equal(r.q("open-app-open").disabled, false);
});

test("Open posts {node_id,url,allow} for a new host, hands the pane to the canvas and closes the form", async () => {
  const r = rig();
  await r.h.open();
  r.type("http://new.lan:5000/");
  r.q("open-app-allow-box").checked = true;
  r.q("open-app-allow-box").dispatch("change");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const post = r.calls.find((c) => c.init.method === "POST");
  assert.match(post.url, /\/mission\/api\/missions\/mis1\/open-app$/);
  assert.deepEqual(JSON.parse(post.init.body), { node_id: "m1", url: "http://new.lan:5000/", canvas: "main", allow: true });
  assert.deepEqual(r.opened, [{ pane_id: "p-1", node_id: "m1", node_name: "build-box", url: "http://new.lan:5000/", title: "http://new.lan:5000/", origin: "http://new.lan:5000/", canvas: "main" }]);
  assert.equal(r.q("open-app-form").hidden, true);
});

test("a known host posts without allow", async () => {
  const r = rig();
  await r.h.open();
  r.type("http://wiki.lan:3000/");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const post = r.calls.find((c) => c.init.method === "POST");
  assert.deepEqual(JSON.parse(post.init.body), { node_id: "m1", url: "http://wiki.lan:3000/", canvas: "main" });
});

test("a server error shows its message plainly with body.error.code, and nothing opens", async () => {
  const r = rig({ post: () => ({ status: 502, body: { error: { code: "E_PANE_LAUNCH", message: "windows: the browser pane did not start (exit 0xC0000142)" } } }) });
  await r.h.open();
  r.type("http://wiki.lan:3000/");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(r.opened.length, 0);
  assert.equal(r.q("open-app-error").hidden, false);
  assert.equal(r.q("open-app-error").textContent, "windows: the browser pane did not start (exit 0xC0000142)");
  assert.equal(r.q("open-app-error").dataset.code, "E_PANE_LAUNCH");
  assert.equal(r.q("open-app-form").hidden, false, "the form stays so the owner can retry");
  const r2 = rig({ post: () => ({ status: 409, body: { error: { code: "E_CONFLICT", message: "build-box is offline; try again when it is back" } } }) });
  await r2.h.open();
  r2.type("http://wiki.lan:3000/");
  r2.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(r2.q("open-app-error").dataset.code, "E_CONFLICT");
});

test("an unreachable address: the form says why under the address field and hands the kept pane to the canvas", async () => {
  const msg = "build-box could not reach ngom-virtualbox.tail0abc12.ts.net:51763 (the name does not resolve on that machine)";
  const failed = [];
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const fetch = async (url, init = {}) => init.method === "POST"
    ? { ok: false, status: 502, json: async () => ({ error: { code: "E_UNREACHABLE", message: msg, pane_id: "p-kept" } }) }
    : { ok: true, status: 200, json: async () => ({ apps: KNOWN }) };
  mountOpenApp(doc, slot, { canvas: "second", getMissionId: () => "mis1", fetch, machines: async () => MACHINES, onFailed: (p) => failed.push(p) });
  slot.querySelector(".open-app-btn").click();
  await new Promise((x) => setTimeout(x, 0));
  slot.querySelector(".open-app-machine").value = "m1";
  slot.querySelector(".open-app-url").value = "http://wiki.lan:3000/";
  slot.querySelector(".open-app-url").dispatch("input");
  slot.querySelector(".open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(slot.querySelector(".open-app-error").hidden, false);
  assert.equal(slot.querySelector(".open-app-error").textContent, msg);
  assert.equal(slot.querySelector(".open-app-error").dataset.code, "E_UNREACHABLE");
  assert.equal(slot.querySelector(".open-app-form").hidden, false, "the form stays open to fix the address");
  assert.deepEqual([failed[0].pane_id, failed[0].node_id, failed[0].nav_error, failed[0].canvas], ["p-kept", "m1", msg, "second"]);
});

test("setClosable shows the Close app button; clicking it calls onClose", () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  let closed = 0;
  const h = mountOpenApp(doc, slot, { canvas: "second", getMissionId: () => "m", fetch: async () => ({ ok: true, json: async () => ({}) }), onClose: () => closed++ });
  const btn = slot.querySelector(".open-app-close");
  assert.equal(btn.hidden, true);
  h.setClosable(true);
  assert.equal(btn.hidden, false);
  btn.click();
  assert.equal(closed, 1);
});

test("the module never writes HTML strings", async () => {
  const r = rig();
  await r.h.open();
  assert.equal(r.slot.all().reduce((n, e) => n + e.innerHTMLWrites, 0), 0);
});

test("prototype open mode: a new address opens with no allow box and posts no allow", async () => {
  assert.equal(needsAllow("http://new.lan:1/", KNOWN, true), false);
  const r = rig({ open: true });
  await r.h.open();
  r.type("http://10.0.0.5:9000/");
  assert.equal(r.h.state().allowVisible, false);
  assert.equal(r.q("open-app-open").disabled, false);
  r.type("javascript:alert(1)");
  assert.equal(r.q("open-app-open").disabled, true);
  r.type("http://10.0.0.5:9000/");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const post = r.calls.find((c) => c.init.method === "POST");
  assert.deepEqual(JSON.parse(post.init.body), { node_id: "m1", url: "http://10.0.0.5:9000/", canvas: "main" });
});

test("onOpened carries the title the machine answered, falling back to the address", async () => {
  const r = rig({ post: (b) => ({ status: 200, body: { pane_id: "p-1", node_id: "m1", url: b.url, title: "Wiki", source: "owner_open_app", opened_by: "ana" } }) });
  await r.h.open();
  r.type("http://wiki.lan:3000/x");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const p = r.opened[0];
  assert.ok(p, "opened");
  assert.deepEqual([p.title, p.source, p.opened_by], ["Wiki", "owner_open_app", "ana"]);
});

test("R58/R94: Open app... starts plain until opened; Open is primary small; Cancel and Close app are secondary small", () => {
  const r = rig();
  const hasClass = (el, cls) => el.className.split(/\s+/).includes(cls);
  assert.equal(hasClass(r.q("open-app-btn"), "btn"), true);
  assert.equal(hasClass(r.q("open-app-btn"), "btn-primary"), false);
  assert.equal(hasClass(r.q("open-app-btn"), "btn-small"), true);
  assert.equal(hasClass(r.q("open-app-open"), "btn-primary"), true);
  assert.equal(hasClass(r.q("open-app-open"), "btn-small"), true);
  assert.equal(hasClass(r.q("open-app-cancel"), "btn-primary"), false);
  assert.equal(hasClass(r.q("open-app-cancel"), "btn-small"), true);
  assert.equal(hasClass(r.q("open-app-close"), "btn-primary"), false);
  assert.equal(hasClass(r.q("open-app-close"), "btn-small"), true);
});

test("R58: Open is disabled while busy submitting and while machines are loading", async () => {
  let releasePost;
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const fetch = async (url, init = {}) => {
    if (init.method === "POST") {
      await new Promise((resolve) => {
        releasePost = resolve;
      });
      return { ok: false, status: 500, json: async () => ({ error: { message: "boom" } }) };
    }
    return { ok: true, status: 200, json: async () => ({ apps: KNOWN }) };
  };
  const h = mountOpenApp(doc, slot, { canvas: "main", getMissionId: () => "mis1", fetch, machines: async () => MACHINES });
  await h.open();
  const urlIn = slot.querySelector(".open-app-url");
  const openBtn = slot.querySelector(".open-app-open");
  urlIn.value = "http://wiki.lan:3000/";
  urlIn.dispatch("input");
  assert.equal(openBtn.disabled, false);

  openBtn.click();
  assert.equal(h.state().busy, true);
  assert.equal(openBtn.disabled, true, "Open must be disabled while request is in flight");

  releasePost();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(h.state().busy, false);
  assert.equal(openBtn.disabled, false, "Open re-enables after failure when preconditions are met");
});

test("R81: field label is App, placeholder shows http://host:3000/path or notepad, and hint line explains Windows desktop apps", async () => {
  const r = rig();
  await r.h.open();
  const labels = r.slot.querySelectorAll(".open-app-label").map((el) => el.textContent);
  assert.ok(labels.includes("App"), `expected 'App' label, got ${JSON.stringify(labels)}`);
  assert.equal(labels.includes("App address"), false);
  assert.equal(r.q("open-app-url").getAttribute("placeholder"), "http://host:3000/path or notepad");
  assert.equal(
    r.q("open-app-hint").textContent,
    "Windows machines can also start a desktop app by name (notepad, calc, an installed program).",
  );
});

test("R81: a plain name posts desktop_app (no url, no allow) and shows the started line without closing the form", async () => {
  const r = rig({
    post: (b) => ({
      status: 200,
      body: {
        pane_id: "desktop:42",
        node_id: b.node_id,
        title: "Untitled - Notepad",
        desktop_app: b.desktop_app,
        window: { title: "Untitled - Notepad", process: "notepad.exe", pid: 42 },
      },
    }),
  });
  await r.h.open();
  r.type("http://");
  assert.equal(r.q("open-app-open").disabled, true, "incomplete http:// is not treated as a desktop app");
  r.type("notepad");
  assert.equal(r.q("open-app-allow").hidden, true, "desktop apps never show the allow box");
  assert.equal(r.q("open-app-open").disabled, false, "plain name enables Open when machine is chosen");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));

  const post = r.calls.find((c) => c.init?.method === "POST");
  const body = JSON.parse(post.init.body);
  assert.deepEqual(body, { node_id: "m1", desktop_app: "notepad", canvas: "main" });
  assert.equal("url" in body, false);
  assert.equal("allow" in body, false);
  assert.equal(r.q("open-app-form").hidden, false, "form stays open to show the started line");
  assert.equal(r.q("open-app-started").hidden, false);
  assert.equal(
    r.q("open-app-started").textContent,
    'notepad started on build-box (window "Untitled - Notepad"); the agent can read and use it.',
  );
  assert.equal(r.q("open-app-url").value, "");

  r.type("calc");
  assert.equal(r.q("open-app-started").hidden, true, "typing clears the previous started line");
});

test("R81: a desktop error (e.g. non-Windows machine) shows the server's plain message as is", async () => {
  const msg = "Desktop apps are Windows only; linux-1 is not a Windows machine.";
  const r = rig({
    post: () => ({ status: 400, body: { error: { code: "E_NOT_SUPPORTED", message: msg } } }),
  });
  await r.h.open();
  r.type("notepad");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));

  assert.equal(r.q("open-app-error").hidden, false);
  assert.equal(r.q("open-app-error").textContent, msg);
  assert.equal(r.q("open-app-error").dataset.code, "E_NOT_SUPPORTED");
  assert.equal(r.q("open-app-started").hidden, true);
  assert.equal(r.q("open-app-form").hidden, false);
});

test("R94: Open app button is plain at mount, highlighted while dialog is open, and plain again on Open, Cancel, Escape, and clicking outside", async () => {
  const r = rig();
  const btn = r.q("open-app-btn");
  const hasHighlight = () => btn.classList.contains("btn-primary") || btn.classList.contains("is-active");

  assert.equal(hasHighlight(), false, "plain at mount");
  assert.equal(btn.getAttribute("aria-expanded"), "false");

  // Open via click -> highlighted + aria-expanded true
  btn.click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(r.q("open-app-form").hidden, false);
  assert.equal(btn.classList.contains("btn-primary"), true, "highlighted while open");
  assert.equal(btn.getAttribute("aria-expanded"), "true");

  // Close via Cancel -> plain again
  r.q("open-app-cancel").click();
  assert.equal(r.q("open-app-form").hidden, true);
  assert.equal(hasHighlight(), false, "plain after Cancel");
  assert.equal(btn.getAttribute("aria-expanded"), "false");

  // Open again, then close via Open (web address) -> plain again
  await r.h.open();
  assert.equal(btn.classList.contains("btn-primary"), true);
  r.type("http://wiki.lan:3000/");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(r.q("open-app-form").hidden, true);
  assert.equal(hasHighlight(), false, "plain after Open");
  assert.equal(btn.getAttribute("aria-expanded"), "false");

  // Open again, then close via Escape -> plain again
  await r.h.open();
  assert.equal(btn.classList.contains("btn-primary"), true);
  r.doc.body.dispatch("keydown", { key: "Escape" });
  assert.equal(r.q("open-app-form").hidden, true);
  assert.equal(hasHighlight(), false, "plain after Escape");
  assert.equal(btn.getAttribute("aria-expanded"), "false");

  // Open again, clicking inside the form keeps it open, clicking outside closes it -> plain again
  await r.h.open();
  assert.equal(btn.classList.contains("btn-primary"), true);
  r.q("open-app-url").click();
  assert.equal(r.q("open-app-form").hidden, false, "clicking inside keeps dialog open");
  assert.equal(btn.classList.contains("btn-primary"), true);

  const outside = r.doc.createElement("button");
  r.doc.body.appendChild(outside);
  outside.click();
  assert.equal(r.q("open-app-form").hidden, true, "clicking outside closes dialog");
  assert.equal(hasHighlight(), false, "plain after clicking outside");
  assert.equal(btn.getAttribute("aria-expanded"), "false");
});

test("R99b/R101b: real-browser checkbox is hidden for desktop names, ticked by default for web addresses (K7), shows waiting and error text", async () => {
  let resolvePost;
  // Override fetch to support async post
  const calls = [];
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const opened = [];
  const h = mountOpenApp(doc, slot, {
    canvas: "main",
    getMissionId: () => "mis1",
    machines: async () => MACHINES,
    onOpened: (p) => opened.push(p),
    fetch: async (url, init = {}) => {
      calls.push({ url, init });
      if (init.method === "POST") {
        const out = await new Promise((res) => { resolvePost = res; });
        return { ok: out.status < 300, status: out.status, json: async () => out.body };
      }
      return { ok: true, status: 200, json: async () => ({ apps: KNOWN, open: true }) };
    },
  });
  const q = (cls) => slot.querySelector(`.${cls}`);
  const type = (v) => { q("open-app-url").value = v; q("open-app-url").dispatch("input"); };

  await h.open();
  const realRow = q("open-app-real");
  const realBox = q("open-app-real-box");
  assert.ok(realRow && realBox, "real-browser checkbox exists");
  assert.equal(realBox.checked, true, "K7: ticked from the start");
  assert.equal(realRow.hidden, true, "hidden when address is empty");
  assert.equal(q("open-app-real-text").textContent, "Open in my real browser");

  type("notepad");
  assert.equal(realRow.hidden, true, "hidden for desktop app names");

  type("https://accounts.google.com/");
  assert.equal(realRow.hidden, false, "shown for web addresses");
  assert.equal(realBox.checked, true, "K7: ticked by default for web addresses");
  assert.equal(h.state().realBrowser, true);

  // Unticking it, then switching to a desktop app hides it and ticks it again
  realBox.checked = false;
  realBox.dispatch("change");
  assert.equal(h.state().realBrowser, false);
  type("calc");
  assert.equal(realRow.hidden, true);
  assert.equal(realBox.checked, true);

  type("https://accounts.google.com/");
  assert.equal(realBox.checked, true, "K7: ticked again when returning to a web address");
  q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));

  assert.equal(q("open-app-started").hidden, false, "waiting text shown while request is in flight");
  assert.equal(q("open-app-started").textContent, "Opening in your browser...");
  const sentBody = JSON.parse(calls.find((c) => c.init?.method === "POST").init.body);
  assert.equal("real_browser" in sentBody, false, "K7: ticked sends no real_browser field");
  assert.equal(sentBody.url, "https://accounts.google.com/");

  resolvePost({ status: 200, body: { pane_id: "x-7-s1", node_id: "m1", url: "https://accounts.google.com/", title: "Sign in", source: "browser_ext" } });
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(q("open-app-form").hidden, true, "closes form on success when no opened_in/note");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].pane_id, "x-7-s1");

  // Error path: shows server's message and clears waiting text
  await h.open();
  type("https://accounts.google.com/");
  realBox.checked = true;
  realBox.dispatch("change");
  q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(q("open-app-started").textContent, "Opening in your browser...");
  resolvePost({ status: 502, body: { error: { code: "E_UNAVAILABLE", message: "No desktop browser on this machine" } } });
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(q("open-app-started").hidden, true, "waiting text cleared on error");
  assert.equal(q("open-app-error").hidden, false);
  assert.equal(q("open-app-error").textContent, "No desktop browser on this machine");
});

test("R101b: browserLineUrl matches R101a rules for browser shortcut lines", () => {
  assert.equal(browserLineUrl('msedge --app=https://gods-eye.example/'), "https://gods-eye.example/");
  assert.equal(browserLineUrl('"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --app="https://gods-eye.example/view?a=1"'), "https://gods-eye.example/view?a=1");
  assert.equal(browserLineUrl("chrome https://example.com"), "https://example.com");
  assert.equal(browserLineUrl("/usr/bin/brave --app=http://localhost:3000/"), "http://localhost:3000/");
  assert.equal(browserLineUrl("firefox https://example.com"), "https://example.com");
  assert.equal(browserLineUrl("notepad"), null);
  assert.equal(browserLineUrl("msedge --app=file:///tmp/x.html"), null);
  assert.equal(browserLineUrl("msedge https://a.example https://b.example"), null);
});

test("K7: typing https://example.com shows the tick box ticked; unticked sends real_browser false; ticked sends no field and shows 'Opened in your browser'", async () => {
  const r = rig({
    open: true,
    post: (b) => b.real_browser === false
      ? { status: 200, body: { pane_id: "p-own", node_id: b.node_id, url: b.url, title: "Example", opened_in: "trellis_browser" } }
      : { status: 200, body: { pane_id: "x-1", node_id: b.node_id, url: b.url, title: "Example", source: "browser_ext", opened_in: "real_browser" } },
  });
  await r.h.open();
  r.type("https://example.com");
  assert.equal(r.q("open-app-real").hidden, false);
  assert.equal(r.q("open-app-real-box").checked, true);

  // Open while unticked -> real_browser: false in payload
  r.q("open-app-real-box").checked = false;
  r.q("open-app-real-box").dispatch("change");
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const post1 = r.calls.filter((c) => c.init?.method === "POST")[0];
  const body1 = JSON.parse(post1.init.body);
  assert.equal(body1.real_browser, false);
  assert.equal(r.opened.length, 1);
  assert.equal(r.opened[0].pane_id, "p-own");

  // Ticked (the default) sends no field and shows "Opened in your browser"
  await r.h.open();
  r.type("https://example.com/2");
  assert.equal(r.q("open-app-real-box").checked, true);
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const post2 = r.calls.filter((c) => c.init?.method === "POST")[1];
  const body2 = JSON.parse(post2.init.body);
  assert.equal("real_browser" in body2, false);
  assert.equal(r.q("open-app-started").hidden, false);
  assert.equal(r.q("open-app-started").textContent, "Opened in your browser");
  assert.equal(r.opened[1].pane_id, "x-1");
  assert.equal(r.opened[1].source, "browser_ext");

  // R107: on a minion an Edge --app line is a browser app: no tick box, it always goes to the real browser with the add-on
  const note = "The Trellis browser add-on is not set up on build-box, so this opened in Trellis's own browser.";
  const rNote = rig({
    open: true,
    post: (b) => ({
      status: 200,
      body: { pane_id: "x-fb", node_id: b.node_id, url: "https://gods-eye.example/", title: "Gods Eye", source: "browser_ext", opened_in: "real_browser", note },
    }),
  });
  await rNote.h.open();
  rNote.type('"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --app=https://gods-eye.example/');
  assert.equal(rNote.q("open-app-real").hidden, true, "R107: a browser app on a minion has no real-browser box");
  assert.equal(rNote.h.state().allowVisible, false, "Edge --app line needs no allow box");
  assert.equal(rNote.q("open-app-open").disabled, false);
  rNote.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const post3 = rNote.calls.find((c) => c.init?.method === "POST");
  const body3 = JSON.parse(post3.init.body);
  assert.equal(body3.desktop_app, '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --app=https://gods-eye.example/');
  assert.equal(body3.real_browser, true, "R107: always the real browser on a minion");
  assert.equal(rNote.q("open-app-started").hidden, false);
  assert.equal(rNote.q("open-app-started").textContent, note);
  assert.equal(rNote.opened.length, 1, "Edge --app line selects the opened web pane on the canvas");
  assert.equal(rNote.opened[0].pane_id, "x-fb");
});

// ---- R107 (Kheira v1.0.1): a browser app on a minion always opens in the real browser with the add-on ----
const EDGE_APP = "msedge --profile-directory=Default --app-id=abc";

test("R107: browserAppLine reads --app-id, --app=URL and an address; a program or a bare browser is none", () => {
  assert.deepEqual(browserAppLine(EDGE_APP), { url: null, appId: "abc" });
  assert.deepEqual(browserAppLine("msedge --app=https://x.example/"), { url: "https://x.example/", appId: null });
  assert.equal(browserAppLine("notepad"), null);
  assert.equal(browserAppLine("msedge --profile-directory=Default"), null);
  assert.equal(browserLineUrl(EDGE_APP), null);
});

test("R107: an --app-id line on a minion shows 'Opens in your browser with the add-on', no box, and sends real_browser true", async () => {
  const r = rig({ post: (b) => ({ status: 200, body: { pane_id: "x-5-s1", node_id: b.node_id, url: "https://gods-eye.example/", title: "Gods Eye", source: "browser_ext", opened_in: "real_browser" } }) });
  await r.h.open();
  r.q("open-app-machine").value = "m1";
  r.type(EDGE_APP);
  assert.equal(r.q("open-app-real").hidden, true);
  assert.equal(r.q("open-app-browser-note").hidden, false);
  assert.equal(r.q("open-app-browser-note").textContent, "Opens in your browser with the add-on");
  assert.equal(r.q("open-app-open").disabled, false);
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const body = JSON.parse(r.calls.find((c) => c.init?.method === "POST").init.body);
  assert.deepEqual(body, { node_id: "m1", desktop_app: EDGE_APP, canvas: "main", real_browser: true });
  assert.equal(r.opened.length, 1);
  assert.equal(r.opened[0].pane_id, "x-5-s1");
  assert.equal(r.opened[0].opened_in, "real_browser");
  // typing something else takes the line away again
  r.type("https://example.com");
  assert.equal(r.q("open-app-browser-note").hidden, true);
  assert.equal(r.q("open-app-real").hidden, false, "a plain address keeps the box (ticked)");
  assert.equal(r.q("open-app-real-box").checked, true);
});

test("R107: an --app-id line that opened but cannot be reached shows the answer's plain note", async () => {
  const note = "This app opened on build-box, but Kheira cannot reach it until the Kheira browser add-on is set up there.";
  const r = rig({ post: () => ({ status: 200, body: { pane_id: "desktop:0x1", node_id: "m1", title: "Gods Eye", desktop_app: EDGE_APP, window: { title: "Gods Eye", process: "msedge", pid: 5 }, source: "owner_open_app", note } }) });
  await r.h.open();
  r.q("open-app-machine").value = "m1";
  r.type(EDGE_APP);
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(r.q("open-app-error").hidden, true);
  assert.equal(r.q("open-app-started").hidden, false);
  assert.ok(r.q("open-app-started").textContent.includes(note), r.q("open-app-started").textContent);
  assert.equal(r.opened.length, 1);
  assert.equal(r.opened[0].pane_id, "desktop:0x1");
});

test("R107: on the main machine (overlord) an Edge --app=URL line keeps the box, ticked by default (K7), and sends no real_browser field", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init });
    return init.method === "POST" ? { ok: true, status: 200, json: async () => ({ pane_id: "p-1", node_id: "ov", url: "https://x.example/" }) } : { ok: true, status: 200, json: async () => ({ apps: [] }) };
  };
  const h = mountOpenApp(doc, slot, { canvas: "main", getMissionId: () => "mis1", fetch, machines: async () => [{ node_id: "ov", host: "main-box", online: true, state: "active", role: "overlord" }], onOpened: () => {} });
  const q = (cls) => slot.querySelector(`.${cls}`);
  await h.open();
  q("open-app-url").value = "msedge --app=https://x.example/";
  q("open-app-url").dispatch("input");
  assert.equal(q("open-app-real").hidden, false);
  assert.equal(q("open-app-browser-note").hidden, true);
  q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal("real_browser" in JSON.parse(calls.find((c) => c.init?.method === "POST").init.body), false);
});

test("R107: on the main machine (overlord) an --app-id line the add-on attached still reaches the canvas as a pane, not a dropped desktop window", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const opened = [];
  const fetch = async (url, init = {}) =>
    init.method === "POST"
      ? { ok: true, status: 200, json: async () => ({ pane_id: "x-9-s1", node_id: "ov", url: "https://gods-eye.example/", title: "Gods Eye", source: "browser_ext", opened_in: "real_browser" }) }
      : { ok: true, status: 200, json: async () => ({ apps: [] }) };
  const h = mountOpenApp(doc, slot, { canvas: "main", getMissionId: () => "mis1", fetch, machines: async () => [{ node_id: "ov", host: "main-box", online: true, state: "active", role: "overlord" }], onOpened: (p) => opened.push(p) });
  const q = (cls) => slot.querySelector(`.${cls}`);
  await h.open();
  q("open-app-url").value = EDGE_APP;
  q("open-app-url").dispatch("input");
  q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  assert.equal(opened.length, 1);
  assert.equal(opened[0].pane_id, "x-9-s1");
  assert.equal(opened[0].opened_in, "real_browser");
  assert.equal(opened[0].desktop_app, undefined, "a pane, not a desktop window");
  assert.ok(!q("open-app-started").textContent.includes("started on"), q("open-app-started").textContent);
});

// ---- K7: "<address> in the canvas" / "in Kheira", and "Try again" on a failed pane, stay in Kheira's own browser ----
for (const words of ["in the canvas", "in Kheira"]) {
  test(`K7: "<address> ${words}" typed in the App field posts the address without the words, real_browser false, and hides the box`, async () => {
    const r = rig({ open: true });
    await r.h.open();
    r.type(`https://example.com ${words}`);
    assert.equal(r.q("open-app-real").hidden, true);
    assert.equal(r.q("open-app-open").disabled, false);
    r.q("open-app-open").click();
    await new Promise((x) => setTimeout(x, 0));
    const body = JSON.parse(r.calls.find((c) => c.init.method === "POST").init.body);
    assert.deepEqual(body, { node_id: "m1", url: "https://example.com", canvas: "main", real_browser: false });
  });
}

test("K7: the words open chat hands the form (open example.com in the canvas) reach the server as Kheira's own browser", async () => {
  const { pageActionOf } = await import("../src/assist/chat_actions.ts");
  const words = pageActionOf("open example.com in the canvas");
  assert.ok(words, "the chat reads these words");
  const r = rig({ open: true });
  await r.h.open();
  r.type(String(words.args.app));
  r.q("open-app-open").click();
  await new Promise((x) => setTimeout(x, 0));
  const body = JSON.parse(r.calls.find((c) => c.init.method === "POST").init.body);
  assert.equal(body.url, "https://example.com");
  assert.equal(body.real_browser, false);
});

test("K7: Try again on a failed pane posts real_browser false (a failed pane was Kheira's own browser)", async () => {
  const r = rig({ open: true });
  await r.h.retry({ node_id: "m1", url: "http://wiki.lan:3000/" });
  await new Promise((x) => setTimeout(x, 0));
  const body = JSON.parse(r.calls.find((c) => c.init.method === "POST").init.body);
  assert.equal(body.url, "http://wiki.lan:3000/");
  assert.equal(body.real_browser, false);
});
