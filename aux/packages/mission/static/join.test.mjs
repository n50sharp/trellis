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
