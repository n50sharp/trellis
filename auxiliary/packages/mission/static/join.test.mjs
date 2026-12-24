// Join page tests (minion, T218), DOM-free; run through src/minionui/static.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { joinStateText, mountJoin } from "./join.mjs";

function makeDom() {
  const doc = new FakeDocument();
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    doc.body.appendChild(el);
    return el;
  };
  return {
    doc,
    overlord: add("dd", "overlord-name"),
    state: add("span", "join-state", "status-pill state-none"),
    stateText: add("p", "join-state-text"),
    form: add("form", "join-form"),
    line: add("textarea", "join-line"),
    save: add("button", "join-save"),
    saved: add("p", "join-saved"),
    error: add("p", "join-error"),
    finish: add("button", "finish-btn"),
    back: add("a", "back-link"),
  };
}

function fakeFetch(server) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
    const out = server(url, init);
    return { ok: out.status < 400, status: out.status, json: async () => out.body };
  };
  fn.calls = calls;
  return fn;
}

const joinBody = (state, extra = {}) => ({ state, ...extra });

test("not joined: shows plain text, the paste field, and Finish stays disabled", async () => {
  const d = makeDom();
  const f = fakeFetch((url) => (url === "/mission/api/join" ? { status: 200, body: joinBody("none") } : { status: 200, body: { setup_complete: false } }));
  const j = mountJoin({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await j.ready;
  assert.equal(d.state.textContent, "Not joined");
  assert.equal(d.state.dataset.state, "none");
  assert.match(d.stateText.textContent, /Paste the join line/);
  assert.equal(d.overlord.textContent, "Not known yet");
  assert.equal(d.form.hidden, false);
  assert.equal(d.finish.disabled, true);
  assert.equal(d.back.hidden, true);
});

test("saving a pasted line posts it and shows pending with the saved line", async () => {
  const d = makeDom();
  let saved = "";
  const f = fakeFetch((url, init) => {
    if (url === "/mission/api/join" && init.method === "POST") {
      saved = JSON.parse(init.body).line;
      return { status: 200, body: joinBody("pending", { line: saved }) };
    }
    if (url === "/mission/api/join") return { status: 200, body: saved ? joinBody("pending", { line: saved }) : joinBody("none") };
    return { status: 200, body: { setup_complete: false } };
  });
  const j = mountJoin({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await j.ready;
  assert.equal(await j.saveLine(), false, "an empty field is refused without a request");
  assert.match(d.error.textContent, /Paste the join line/);
  d.line.value = "  curl https://o.example/join | sh ";
  assert.equal(await j.saveLine(), true);
  assert.deepEqual(f.calls.find((c) => c.method === "POST").body, { line: "curl https://o.example/join | sh" });
  assert.equal(d.state.textContent, "Waiting");
  assert.equal(d.saved.hidden, false);
  assert.match(d.saved.textContent, /o\.example/);
  assert.equal(d.line.value, "", "the field is cleared");
  assert.equal(d.finish.disabled, true, "pending is not joined");
});

test("joined: names the overlord, hides the paste form, Finish enabled and goes to operate", async () => {
  const d = makeDom();
  let went = "";
  const f = fakeFetch((url, init) => {
    if (url === "/mission/api/flow/finish") return { status: 200, body: { step: "operate", setup_complete: true } };
    if (url === "/mission/api/join") return { status: 200, body: joinBody("joined", { overlord: "overlord-1" }) };
    return { status: 200, body: { setup_complete: false } };
  });
  const j = mountJoin({ doc: d.doc, fetch: f, navigate: (u) => (went = u), pollMs: 0 });
  await j.ready;
  assert.equal(d.overlord.textContent, "overlord-1");
  assert.equal(d.state.textContent, "Joined");
  assert.match(d.stateText.textContent, /Joined to overlord-1/);
  assert.equal(d.form.hidden, true);
  assert.equal(d.finish.disabled, false);
  d.finish.click();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(went, "/mission/static/operate.html");
});

test("a 409 on finish is shown and the page stays", async () => {
  const d = makeDom();
  let went = "";
  const f = fakeFetch((url) => {
    if (url === "/mission/api/flow/finish") return { status: 409, body: { error: { code: "E_CONFLICT", message: "join the overlord first" } } };
    if (url === "/mission/api/join") return { status: 200, body: joinBody("joined") };
    return { status: 200, body: { setup_complete: false } };
  });
  const j = mountJoin({ doc: d.doc, fetch: f, navigate: (u) => (went = u), pollMs: 0 });
  await j.ready;
  assert.equal(await j.finish(), false);
  assert.match(d.error.textContent, /join the overlord first/);
  assert.equal(went, "");
});

test("after setup is complete the page is a settings page: Back to Operation instead of Finish", async () => {
  const d = makeDom();
  const f = fakeFetch((url) => (url === "/mission/api/join" ? { status: 200, body: joinBody("joined") } : { status: 200, body: { setup_complete: true } }));
  const j = mountJoin({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await j.ready;
  assert.equal(d.finish.hidden, true);
  assert.equal(d.back.hidden, false);
});

test("a failed save shows the server's message", async () => {
  const d = makeDom();
  const f = fakeFetch((url, init) =>
    init.method === "POST" ? { status: 400, body: { error: { code: "E_BAD_REQUEST", message: "the join line is one line" } } } : { status: 200, body: joinBody("none") },
  );
  const j = mountJoin({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await j.ready;
  d.line.value = "x";
  assert.equal(await j.saveLine(), false);
  assert.match(d.error.textContent, /one line/);
  assert.equal(d.save.disabled, false);
});

test("state text is plain words for every state", () => {
  assert.match(joinStateText("none"), /Not joined/);
  assert.match(joinStateText("pending"), /Waiting/);
  assert.match(joinStateText("joined", "o1"), /Joined to o1/);
  assert.match(joinStateText("bogus"), /Not joined/);
});

test("join.html links the theme and has no inline script or innerHTML use", () => {
  const html = readFileSync(new URL("./join.html", import.meta.url), "utf8");
  assert.match(html, /theme\/ember\.css/);
  assert.match(html, /join\.css/);
  assert.match(html, /src="\.\/join\.mjs"/);
  assert.doesNotMatch(readFileSync(new URL("./join.mjs", import.meta.url), "utf8"), /innerHTML/);
  assert.doesNotMatch(readFileSync(new URL("./join.css", import.meta.url), "utf8"), /url\(|#[0-9a-f]{3,6}\b/i, "tokens only, no hard colours or images");
});

// ---- ax30: a local group says "main machine" and shows "cannot reach the main machine" (screens 11b, 11c) -------

const HTML = readFileSync(new URL("./join.html", import.meta.url), "utf8");
const FORBIDDEN = /tailscale|tailnet|overlord/i;
const REASON = "Cannot reach the main machine at 192.168.1.20 (ngom-pc). Check that it is switched on and on the same network. Kheira keeps trying.";
const AT = { network: "local", overlord_addr: "192.168.1.20", overlord_host: "ngom-pc" };
const flat = (s) => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/** The static text join.html has in the leaf element `id` ("" while the page has no such element). */
function htmlText(id) {
  const m = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\sid="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(HTML);
  return m ? flat(m[2]) : "";
}

/** #lost-block of join.html with everything inside it ("" while there is none). */
function lostBlockHtml() {
  const start = /<div\b[^>]*\sid="lost-block"[^>]*>/.exec(HTML);
  if (!start) return "";
  const tags = /<\/?div\b[^>]*>/g;
  tags.lastIndex = start.index;
  let depth = 0;
  for (let m = tags.exec(HTML); m; m = tags.exec(HTML)) {
    depth += m[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return HTML.slice(start.index, tags.lastIndex);
  }
  return "";
}

const LEAF_IDS = [
  "overlord-name", "join-state", "join-state-text", "join-saved", "join-error", "join-save", "finish-btn", "back-link",
  "join-sub", "join-intro", "main-label", "status-label", "line-label", "line-hint", "lost-where",
];

/** makeDom() plus the elements the local group needs, each with the words join.html starts with. */
function makeLocalDom() {
  const d = makeDom();
  const add = (tag, id) => {
    const el = d.doc.createElement(tag);
    el.id = id;
    d.doc.body.appendChild(el);
    return el;
  };
  add("section", "join-card");
  add("p", "join-sub");
  add("p", "join-intro");
  add("dl", "join-facts");
  add("dt", "main-label");
  add("dt", "status-label");
  add("label", "line-label");
  add("p", "line-hint");
  add("div", "lost-block").hidden = true;
  add("span", "lost-where");
  const el = (id) => d.doc.getElementById(id);
  for (const id of LEAF_IDS) el(id).textContent = htmlText(id);
  const card = el("join-card");
  card.setAttribute("aria-label", /<section\b[^>]*\saria-label="([^"]*)"/.exec(HTML)[1]);
  Object.defineProperty(card, "ariaLabel", {
    get: () => card.getAttribute("aria-label"),
    set: (v) => card.setAttribute("aria-label", v),
  });
  d.doc.title = flat(/<title>([\s\S]*?)<\/title>/.exec(HTML)[1]);
  return { ...d, el };
}

/** No word of a Tailscale group in anything the owner can see on this page. */
function assertNoTailscaleWords(d, when) {
  const seen = LEAF_IDS.filter((id) => !d.el(id).hidden).map((id) => [`#${id}`, d.el(id).textContent]);
  seen.push(["title", d.doc.title], ["aria-label", d.el("join-card").getAttribute("aria-label")]);
  seen.push(["#lost-block in join.html", flat(lostBlockHtml())]);
  for (const [where, text] of seen) assert.doesNotMatch(String(text), FORBIDDEN, `${when}: ${where}`);
}

/** A fake minion whose join answer the test can change. */
function localServer(initial) {
  const server = { join: initial };
  server.fetch = fakeFetch((url) => (url === "/mission/api/join" ? { status: 200, body: server.join } : { status: 200, body: { setup_complete: false } }));
  return server;
}

async function mountLocal(body, opts = {}) {
  const d = makeLocalDom();
  const server = localServer(body);
  const j = mountJoin({ doc: d.doc, fetch: server.fetch, navigate: () => {}, pollMs: 0, ...opts });
  await j.ready;
  return { d, j, server };
}

async function until(cond, what) {
  const end = Date.now() + 1000;
  while (!cond()) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("ax30: join.html has the elements of the local group, with the 11c block hidden until it is needed", () => {
  for (const id of ["join-card", "join-sub", "join-intro", "join-facts", "main-label", "status-label", "line-label", "line-hint", "lost-block", "lost-where"]) {
    assert.match(HTML, new RegExp(`\\sid="${id}"`), `join.html has #${id}`);
  }
  const block = lostBlockHtml();
  assert.match(/^<div\b[^>]*>/.exec(block)?.[0] ?? "", /\shidden(\s|=|>)/, "#lost-block starts hidden");
  assert.ok(block.includes("trellisd realm set-address &lt;new address&gt;"), "the set-address line");
  const text = flat(block);
  for (const words of [
    "Cannot reach the main machine",
    "Is the main machine switched on?",
    "Are both machines on the same network? A guest Wi-Fi does not count.",
    "Did the main machine get a new address? Its Team page shows the address. Then run here (as Administrator on Windows, with sudo on Linux):",
  ]) {
    assert.ok(text.includes(words), `#lost-block says: ${words}`);
  }
});

test("ax30: local group, joined: 'main machine', its name and address, connection local network", async () => {
  const { d } = await mountLocal({ state: "joined", overlord: "nodekey:abc123", ...AT });
  assert.equal(d.el("main-label").textContent, "Main machine");
  assert.equal(d.overlord.textContent, "ngom-pc, at 192.168.1.20");
  assert.equal(d.el("status-label").textContent, "Connection");
  assert.equal(d.state.textContent, "local network");
  assert.equal(d.stateText.textContent, "Joined. This machine is connected and the main machine can hand it tasks.");
  assert.equal(d.el("join-sub").textContent, "Join the main machine");
  assert.equal(d.el("lost-block").hidden, true);
  assert.equal(d.el("join-facts").hidden, false);
  assert.equal(d.form.hidden, true);
  assert.equal(d.finish.hidden, false);
  assert.equal(d.finish.disabled, false);
  assertNoTailscaleWords(d, "joined");
});

test("ax30: local group, main machine not reachable: the 11c block replaces the form and the facts", async () => {
  const { d } = await mountLocal({ state: "none", not_connected: REASON, ...AT });
  assert.equal(d.el("lost-block").hidden, false);
  assert.equal(d.el("lost-where").textContent, " at 192.168.1.20 (ngom-pc). Check that it is switched on and on the same network. Kheira keeps trying.");
  assert.equal(d.form.hidden, true);
  assert.equal(d.el("join-facts").hidden, true);
  assert.equal(d.el("join-intro").hidden, true);
  assert.equal(d.stateText.hidden, true);
  assert.equal(d.finish.hidden, true);
  assert.equal(d.el("join-sub").textContent, "Join the main machine");
  assertNoTailscaleWords(d, "lost");
});

test("ax30: local group, not joined and waiting: no overlord or tailnet word, also in the refusal of an empty line", async () => {
  for (const state of ["none", "pending"]) {
    const { d, j } = await mountLocal({ state, ...AT, ...(state === "pending" ? { line: "trellisd join --token abc" } : {}) });
    assert.equal(d.el("lost-block").hidden, true, state);
    assert.equal(d.form.hidden, false, state);
    assert.equal(d.el("main-label").textContent, "Main machine", state);
    assert.equal(d.el("join-sub").textContent, "Join the main machine", state);
    assertNoTailscaleWords(d, state);
    assert.equal(await j.saveLine(), false);
    assert.match(d.error.textContent, /main machine/, `${state}: the refusal of an empty line`);
    assertNoTailscaleWords(d, `${state}, empty line saved`);
  }
});

test("ax30: a local group keeps asking after it is joined, so a lost main machine shows", async () => {
  const { d, j, server } = await mountLocal({ state: "joined", overlord: "nodekey:abc123", ...AT }, { pollMs: 5 });
  try {
    const asked = () => server.fetch.calls.filter((c) => c.url === "/mission/api/join").length;
    const before = asked();
    await until(() => asked() >= before + 2, "the page to ask again while joined");
    assert.equal(d.el("lost-block").hidden, true);
    server.join = { state: "none", not_connected: REASON, ...AT };
    await until(() => d.el("lost-block").hidden === false, "the lost block");
    assert.equal(d.finish.hidden, true);
  } finally {
    j.close();
  }
});

test("ax30 guard: a Tailscale group shows the words of today and no lost block, also with a not_connected reason", async () => {
  const cases = [
    { body: { state: "joined", overlord: "ov-1", not_connected: REASON }, name: "ov-1", label: "Joined", text: "Joined to ov-1. The overlord can hand this machine tasks." },
    { body: { state: "none", not_connected: "not connected to the overlord" }, name: "Not known yet", label: "Not joined", text: "Not joined yet. Paste the join line from your overlord's Team page below." },
  ];
  for (const c of cases) {
    const before = makeLocalDom();
    const { d, j } = await mountLocal(c.body);
    assert.equal(d.overlord.textContent, c.name);
    assert.equal(d.state.textContent, c.label);
    assert.equal(d.stateText.textContent, c.text);
    for (const id of ["join-sub", "join-intro", "main-label", "status-label", "line-label", "line-hint"]) {
      assert.equal(d.el(id).textContent, before.el(id).textContent, `#${id} is unchanged`);
      assert.equal(d.el(id).hidden, false, `#${id} is shown`);
    }
    assert.equal(d.doc.title, before.doc.title);
    assert.equal(d.el("join-card").getAttribute("aria-label"), before.el("join-card").getAttribute("aria-label"));
    assert.equal(d.el("lost-block").hidden, true);
    assert.equal(d.el("join-facts").hidden, false);
    assert.equal(d.stateText.hidden, false);
    assert.equal(d.form.hidden, c.body.state === "joined");
    assert.equal(d.finish.hidden, false);
    if (c.body.state === "none") {
      assert.equal(await j.saveLine(), false);
      assert.equal(d.error.textContent, "Paste the join line from the overlord's Team page.");
    }
  }
});
