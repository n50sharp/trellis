// R165 (Cheng 7 Dec: "why can't i see the interaction of what the Kheira trying to do, the verbose is zero ... nothing on the chat").
// Agent Chat (mount of assist-panel.mjs) on the Operate page draws the mission's lines the node sends with the history
// (`mission_line`), asks again within seconds while the node says `live` (instead of every 12 s), shows a line that appears between
// two polls, never reads one aloud as a helper reply, and after New chat does not bring the old lines back.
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
async function waitFor(fn, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const line = (n, text) => ({ msg_id: `agent:ev-${n}`, role: "agent", text, patch: null, at: new Date(Date.parse("2026-12-07T14:08:00.000Z") + n * 1000).toISOString(), mission_line: true });

function node() {
  const state = { lines: [line(1, "Step 1 of 2: Open the app")], live: true, gets: [], map: "assist-operate-m-1" };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      state.gets.push(url);
      // the node answers the same lines whatever session is named (a new chat id the node never saved has no start marker in its history)
      return reply(200, { messages: state.lines.slice(), ...(state.live ? { live: true } : {}) });
    }
    if (method === "GET" && url.endsWith("/chat")) return reply(200, []);
    if (method === "POST" && url === "/mission/api/assist/new") return reply(200, { session_id: "assist-operate-m-1-fresh1", agent: "Kheira", machine: "Ryzen", model: "x" });
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return { state, fetch };
}

test("R165: the mission's lines are drawn in Agent Chat with the mission selected, and a line added later shows on a following poll within seconds", async () => {
  const n = node();
  const a = makeHost();
  // idlePollMs is far away (the Operation page uses 12 s): only `live` makes the panel ask again soon
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000, livePollMs: 30 });
  try {
    await p.ready;
    await waitFor(() => /Step 1 of 2: Open the app/.test(a.host.textContent));
    n.state.lines.push(line(2, 'Step 1 of 2 · ran the app command "Aircraft in area" -> ok; shown on the app screen'));
    await waitFor(() => /shown on the app screen/.test(a.host.textContent));
    const once = (a.host.textContent.match(/Step 1 of 2: Open the app/g) ?? []).length;
    assert.equal(once, 1, "a line is drawn once however many polls bring it");
  } finally {
    p.close();
  }
});

test("R165: when the node says the mission is quiet the panel goes back to the slow idle poll", async () => {
  const n = node();
  n.state.live = false;
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000, livePollMs: 30 });
  try {
    await p.ready;
    await waitFor(() => /Step 1 of 2: Open the app/.test(a.host.textContent));
    const seen = n.state.gets.length;
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(n.state.gets.length - seen <= 1, `no fast polling while quiet (${n.state.gets.length - seen} reads)`);
  } finally {
    p.close();
  }
});

test("R165: New chat hides the mission lines shown so far, and only later lines show", async () => {
  const n = node();
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000, livePollMs: 30 });
  try {
    await p.ready;
    await waitFor(() => /Step 1 of 2: Open the app/.test(a.host.textContent));
    assert.equal(a.host.querySelector(".assist-new-chat"), null);
    a.host.querySelector(".assist-input").value = "/new";
    a.host.querySelector(".assist-form").dispatch("submit");
    await waitFor(() => !/Step 1 of 2: Open the app/.test(a.host.textContent));
    await p.refresh();
    assert.doesNotMatch(a.host.textContent, /Step 1 of 2: Open the app/, "the node still sends the old line: it stays hidden");
    n.state.lines.push(line(3, "Step 2 of 2: Track it"));
    await waitFor(() => /Step 2 of 2: Track it/.test(a.host.textContent));
    assert.doesNotMatch(a.host.textContent, /Step 1 of 2: Open the app/);
  } finally {
    p.close();
  }
});
