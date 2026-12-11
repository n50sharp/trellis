// R163 (Kheira v1.0.12, Windows): "the new chat does not seem to clear the old messages". Cause: the node's New chat could not save
// the sessions file (EPERM), answered 500, and the window showed the error and kept the old messages. Now the window starts an empty
// chat whatever the node answers, and every history read and message after it names the new session, so the old messages cannot
// come back from a poll or a reload of the history.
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

/**
 * A node with chat logs per session. History reads without session_id follow the node's own saved session (`map`), the way the real
 * node does; `newMode` decides what New chat does: "ok" saves a new session, "eperm" answers the 500 a Windows EPERM gave.
 */
function node(newMode) {
  const state = {
    map: "assist-operate",
    logs: {
      "assist-operate": [
        { msg_id: "c0", role: "owner", text: "old question", at: "2026-12-07T10:00:00.000Z" },
        { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-07T10:00:01.000Z" },
      ],
    },
    gets: [],
    posts: [],
  };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      state.gets.push(url);
      const sid = new URL(url, "http://x").searchParams.get("session_id") || state.map;
      return reply(200, { messages: (state.logs[sid] ?? []).slice() });
    }
    if (method === "POST" && url === "/mission/api/assist/new") {
      if (newMode === "eperm") {
        return reply(500, { error: { code: "E_INTERNAL", message: "EPERM: operation not permitted, rename 'C:\\ProgramData\\Trellis\\auxstate\\assist-sessions.json.1.tmp' -> 'C:\\ProgramData\\Trellis\\auxstate\\assist-sessions.json'" } });
      }
      state.map = "assist-operate-fresh1";
      state.logs[state.map] = [];
      return reply(200, { session_id: state.map });
    }
    if (method === "POST" && url === "/mission/api/assist") {
      const body = JSON.parse(init.body);
      state.posts.push(body);
      const sid = body.session_id || state.map;
      (state.logs[sid] ??= []).push({ msg_id: `o${Date.now()}`, role: "owner", text: body.text, at: new Date().toISOString() }, { msg_id: `a${Date.now()}`, role: "agent", text: "new answer", at: new Date().toISOString() });
      return reply(200, { msg_id: "m1", say: "new answer", patch: null });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return { state, fetch };
}

test("R163: New chat when the node cannot save it (EPERM, 500): window empties, no raw error, history reads and messages use a new session", async () => {
  const n = node("eperm");
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", fetch: n.fetch, doc: a.doc, pollMs: 15, idlePollMs: 15 });
  try {
    await p.ready;
    await waitFor(() => /old answer/.test(a.host.textContent) && n.state.gets.length >= 3);
    assert.equal(a.host.querySelector(".assist-new-chat"), null);
    a.host.querySelector(".assist-input").value = "/new";
    a.host.querySelector(".assist-form").dispatch("submit");
    await waitFor(() => !/old (question|answer)/.test(a.host.textContent));
    assert.doesNotMatch(a.host.textContent, /EPERM|rename|ProgramData/, "the raw error is never shown");
    const sid = p.getSessionId();
    assert.match(sid, /^assist-operate-[a-z0-9]+$/);
    assert.notEqual(sid, "assist-operate");
    // the polls after New chat name the new session; the node's saved (old) session is never read again
    const seen = n.state.gets.length;
    await waitFor(() => n.state.gets.length >= seen + 3);
    for (const url of n.state.gets.slice(seen)) assert.equal(new URL(url, "http://x").searchParams.get("session_id"), sid);
    assert.doesNotMatch(a.host.textContent, /old (question|answer)/, "still empty after the polls");
    // the next message goes to the new session
    a.host.querySelector(".assist-input").value = "fresh question";
    a.host.querySelector(".assist-form").dispatch("submit");
    await waitFor(() => n.state.posts.length === 1);
    assert.equal(n.state.posts[0].session_id, sid);
    await waitFor(() => /new answer/.test(a.host.textContent));
    assert.doesNotMatch(a.host.textContent, /old (question|answer)/);
  } finally {
    p.close();
  }
});

test("R163: New chat that the node saved: the next history load uses the new session id and shows no old messages", async () => {
  const n = node("ok");
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", fetch: n.fetch, doc: a.doc, pollMs: 15, idlePollMs: 15 });
  try {
    await p.ready;
    await waitFor(() => /old answer/.test(a.host.textContent));
    assert.equal(a.host.querySelector(".assist-new-chat"), null);
    a.host.querySelector(".assist-input").value = "/new";
    a.host.querySelector(".assist-form").dispatch("submit");
    await waitFor(() => !/old (question|answer)/.test(a.host.textContent));
    assert.equal(p.getSessionId(), "assist-operate-fresh1");
    await p.refresh();
    assert.match(n.state.gets[n.state.gets.length - 1], /session_id=assist-operate-fresh1/);
    assert.doesNotMatch(a.host.textContent, /old (question|answer)/);
    // even when the node's own saved session still points at the old chat (a stale map), this window stays on the new one
    n.state.map = "assist-operate";
    await p.refresh();
    const seen = n.state.gets.length;
    await waitFor(() => n.state.gets.length >= seen + 2);
    assert.doesNotMatch(a.host.textContent, /old (question|answer)/);
  } finally {
    p.close();
  }
});
