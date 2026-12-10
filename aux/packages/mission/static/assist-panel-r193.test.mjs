// v1.1.1 D18 (R193, Cheng 10 Dec verbatim: "the agent chat should have overlord, the mission chats (one for each mission that not yet
// achieve or deleted), the other machine agents chat."; 10 Dec bug: "15 Talk-to entries per old run, every step line labelled Chat agent").
// Agent Chat (assist-panel.mjs) draws GET assist/talk's `talk` list: Overlord, one entry per open mission, one per other machine. No task
// entries (the old runs' 15 tasks of GET chat/agents never show), no ids in any label or tooltip. A mission entry is that mission's chat; the
// Overlord entry is the chat with no mission. A mission's step lines are named '<machine> · run <n>', never 'Chat agent'.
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

const TALK = [
  { kind: "overlord", name: "Overlord" },
  { kind: "mission", name: "Changi departures", mission_id: "m-1", state: "running" },
  { kind: "mission", name: "Bravo orders", mission_id: "m-2", state: "failed" },
  { kind: "machine", name: "effibit01", to: "machine:n_zdccf6cctgfx3lto5fz4dih5q", online: true },
  { kind: "machine", name: "trellis-demo-mn", to: "machine:n-linux", online: false },
];
// 15 old runs + the running one: GET chat/agents (the old route) still lists every task; none of them is a Talk to entry
const OLD_AGENTS = Array.from({ length: 16 }, (_, i) => ({ to: `task:t-${i + 1}`, name: "n_zdccf6cctgfx3lto5fz4dih5q", machine: "minion", node: "n_zdccf6cctgfx3lto5fz4dih5q", task_id: `t-${i + 1}`, title: `Run ${i + 1}: open the map`, state: i === 15 ? "running" : "failed", running: i === 15 }));
const at = (n) => new Date(Date.parse("2026-12-10T09:00:00.000Z") + n * 1000).toISOString();

function node() {
  const state = { gets: [], posts: [] };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist/talk")) return reply(200, { talk: TALK, targets: [{ to: "mission", name: "Mission agent", kind: "mission" }], offline: [], overlord: { machine_name: "ryzen", agent_name: "Kheira" } });
    if (method === "GET" && url.endsWith("/chat/agents")) return reply(200, { agents: OLD_AGENTS });
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      state.gets.push(url);
      const mission = new URL(url, "http://x").searchParams.get("mission_id");
      if (mission !== "m-1") return reply(200, { messages: [] });
      return reply(200, {
        messages: [
          { msg_id: "agent:ev-1", role: "agent", text: "Step 1 of 3: Open the map", patch: null, at: at(1), mission_line: true, agentName: "effibit01 · run 15" },
          { msg_id: "agent:ev-2", role: "agent", text: "Step 2 of 3 · clicked Live flights -> ok", patch: null, at: at(2), mission_line: true, agentName: "effibit01 · run 16" },
          // a node that names no machine: still never "Chat agent"
          { msg_id: "agent:ev-3", role: "agent", text: "Plan approved at 09:00. Running now.", patch: null, at: at(3), mission_line: true },
        ],
      });
    }
    if (method === "GET" && url.endsWith("/chat")) return reply(200, []);
    if (method === "POST" && url === "/mission/api/assist") {
      state.posts.push(JSON.parse(String(init.body)));
      return reply(200, { msg_id: `am_${state.posts.length}`, say: "ok", patch: null });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return { state, fetch };
}

const talkSel = (host) => host.querySelector(".at-select");
const optionsOf = (host) => talkSel(host).querySelectorAll("option");
const pick = (host, value) => {
  const sel = talkSel(host);
  sel.value = value;
  sel.dispatch("change");
};
const send = async (host, text, st) => {
  const before = st.posts.length;
  host.querySelector(".assist-input").value = text;
  host.querySelector(".assist-form").dispatch("submit");
  await waitFor(() => st.posts.length > before);
  return st.posts.at(-1);
};
// what an id looks like here: a node key, a mission or task id, a machine:/task: routing value
const ID_RE = /\bn_[a-z0-9]{8,}\b|\bn-[a-z]+\b|\bm-\d+\b|\bt-\d+\b|machine:|task:|mission:/i;

test("R193: Talk to lists exactly Overlord, the open missions by name and the other machines by name; no task entry, no id, no tooltip", async () => {
  const n = node();
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!talkSel(a.host));
    const opts = optionsOf(a.host);
    assert.deepEqual(opts.map((o) => o.textContent), ["Overlord", "Changi departures", "Bravo orders", "effibit01", "trellis-demo-mn - offline"]);
    assert.equal(talkSel(a.host).querySelectorAll("optgroup").length, 0, "the Task agents group is gone");
    assert.ok(!/Task agents|Chat agent|Mission agent|running|failed/.test(opts.map((o) => o.textContent).join("|")));
    for (const o of opts) {
      assert.doesNotMatch(o.textContent, ID_RE, `no id in "${o.textContent}"`);
      assert.equal(o.getAttribute("title"), null, `no tooltip on "${o.textContent}"`);
    }
    assert.equal(opts.at(-1).disabled, true, "an offline machine cannot be picked");
    // the mission shown on the page is the selected entry
    assert.equal(talkSel(a.host).value, "mission:m-1");
  } finally {
    p.close();
  }
});

test("R193: every step line of a mission is named '<machine> · run <n>', never 'Chat agent'", async () => {
  const n = node();
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", mission: { mission_id: "m-1", name: "Changi departures" }, fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => /Running now/.test(a.host.textContent));
    const names = a.host.querySelectorAll(".nm").map((e) => e.textContent);
    assert.ok(names.includes("effibit01 · run 15"), JSON.stringify(names));
    assert.ok(names.includes("effibit01 · run 16"), JSON.stringify(names));
    assert.ok(!names.includes("Chat agent"), JSON.stringify(names));
  } finally {
    p.close();
  }
});

test("R193: a mission entry is that mission's chat, Overlord is the chat with no mission, a machine entry talks to that machine", async () => {
  const n = node();
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!talkSel(a.host));

    // the page's mission: its own chat, no `to`
    let body = await send(a.host, "how is it going?", n.state);
    assert.equal(body.mission_id, "m-1");
    assert.equal(body.to, undefined);

    // another open mission: its chat opens (its history is read) and a message goes to it
    pick(a.host, "mission:m-2");
    await waitFor(() => n.state.gets.some((u) => u.includes("mission_id=m-2")));
    await waitFor(() => talkSel(a.host)?.value === "mission:m-2");
    body = await send(a.host, "try again", n.state);
    assert.equal(body.mission_id, "m-2");
    assert.equal(body.to, undefined);

    // Overlord: no mission at all
    pick(a.host, "overlord");
    await waitFor(() => talkSel(a.host)?.value === "overlord");
    body = await send(a.host, "what runs now?", n.state);
    assert.equal(body.mission_id, undefined);
    assert.equal(body.to, undefined);

    // a machine: its own agent
    pick(a.host, "machine:n_zdccf6cctgfx3lto5fz4dih5q");
    body = await send(a.host, "hello", n.state);
    assert.equal(body.to, "machine:n_zdccf6cctgfx3lto5fz4dih5q");
    assert.equal(p.getTalkTo(), "machine:n_zdccf6cctgfx3lto5fz4dih5q");

    // the offline machine cannot be picked
    pick(a.host, "machine:n-linux");
    assert.equal(p.getTalkTo(), "machine:n_zdccf6cctgfx3lto5fz4dih5q");
  } finally {
    p.close();
  }
});

test("R193: a Talk to list without the page's mission (achieved) keeps that chat shown by its name, never by its id", async () => {
  const n = node();
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-9", mission: { mission_id: "m-9", name: "Old achieved one", state: "done" }, fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!talkSel(a.host));
    const texts = optionsOf(a.host).map((o) => o.textContent);
    assert.ok(texts.includes("Old achieved one"), JSON.stringify(texts));
    assert.equal(talkSel(a.host).value, "mission:m-9");
    for (const t of texts) assert.doesNotMatch(t, ID_RE);
  } finally {
    p.close();
  }
});
