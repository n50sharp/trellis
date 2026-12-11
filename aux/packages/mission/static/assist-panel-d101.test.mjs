// D101 (Kheira v1.0.4): a window that did not press New chat (another page window, or the add-on) shows the new empty chat on its
// next poll when the node says the chat session changed; the window that pressed it stays empty on every poll after.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";

function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

async function waitFor(fn, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** One node: a chat log, a session id, New chat clears the log and changes the session (what the minion page does). */
function node() {
  const state = { session: "minion-page", log: [{ msg_id: "c0", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" }, { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" }], gets: 0 };
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (method === "GET" && url.startsWith("/mission/api/assist?screen=operate")) {
      state.gets += 1;
      return reply(200, { messages: state.log.slice(), session_id: state.session });
    }
    if (method === "POST" && url === "/mission/api/assist/new") {
      state.session = "minion-page-1";
      state.log = [];
      return reply(200, { session_id: state.session });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return { state, fetch };
}

test("D101: the window that did not press New chat shows the new empty chat on its next poll, and stays empty", async () => {
  const n = node();
  const a = makeHost();
  const b = makeHost();
  const pa = mountAssist(a.host, { screen: "operate", fetch: n.fetch, doc: a.doc, pollMs: 15, idlePollMs: 15 });
  const pb = mountAssist(b.host, { screen: "operate", fetch: n.fetch, doc: b.doc, pollMs: 15, idlePollMs: 15 });
  try {
    await Promise.all([pa.ready, pb.ready]);
    await waitFor(() => /old answer/.test(b.host.textContent) && n.state.gets >= 4);
    assert.equal(a.host.querySelector(".assist-new-chat"), null);
    a.host.querySelector(".assist-input").value = "/new";
    a.host.querySelector(".assist-form").dispatch("submit");
    await waitFor(() => !/old (question|answer)/.test(b.host.textContent) && !/old (question|answer)/.test(a.host.textContent));
    const seen = n.state.gets;
    await waitFor(() => n.state.gets >= seen + 3);
    assert.doesNotMatch(a.host.textContent, /old (question|answer)/, "the window that pressed New chat stays empty");
    assert.doesNotMatch(b.host.textContent, /old (question|answer)/, "the other window stays empty");
    assert.equal(b.host.querySelectorAll(".assist-msg-agent").length, 0);
  } finally {
    pa.close();
    pb.close();
  }
});

test("D101: a node that names no chat session (the overlord) never clears the window", async () => {
  const n = node();
  const plain = async (url, init) => {
    const r = await n.fetch(url, init);
    const body = await r.json();
    delete body.session_id;
    return { ok: r.ok, status: r.status, json: async () => body };
  };
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", fetch: plain, doc: a.doc, pollMs: 15, idlePollMs: 15 });
  try {
    await p.ready;
    await waitFor(() => /old answer/.test(a.host.textContent) && n.state.gets >= 4);
    n.state.session = "minion-page-1"; // would have changed, but the reply does not say so
    await waitFor(() => n.state.gets >= 7);
    assert.match(a.host.textContent, /old answer/);
  } finally {
    p.close();
  }
});
