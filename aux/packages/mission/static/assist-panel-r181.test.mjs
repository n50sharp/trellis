// R181 (Kheira v1.0.20) review fix (t_92c8d907 finding 1, 3, 5): the chat panel (minion page, browser add-on side panel, overlord
// Agent Chat; all mountAssist) lets the owner send while an answer runs. Owner, 8 Dec: "the agent can go into a loop and stuck when i
// asked a few questions in a row". Before, Send was off and Enter did nothing while a POST was open, so the second question was never
// sent. Now each question is POSTed at once, drawn "waiting" while an earlier one is being answered (the server queue runs them in
// order), and each answer lands under its own question. A full waiting list (409) marks the line "not sent: too many waiting".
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
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A fake chat server: each POST /assist stays open until release(i) (like the server queue: one answers at a time). */
function server() {
  const s = { posts: [], log: [], releases: [], postReply: null };
  s.release = (i, body) => s.releases[i](body);
  s.fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (method === "GET" && url.startsWith("/mission/api/assist?")) return reply(200, { messages: s.log.slice() });
    if (method === "POST" && url === "/mission/api/assist") {
      const body = JSON.parse(init.body);
      s.posts.push(body);
      if (s.postReply) return s.postReply(body, reply);
      const i = s.posts.length - 1;
      const out = await new Promise((r) => (s.releases[i] = r));
      return reply(200, out ?? { msg_id: `a${i + 1}`, say: `A${i + 1}` });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return s;
}

const MOUNTS = [
  { label: "minion page / add-on side panel (operate)", opts: { screen: "operate" } },
  { label: "overlord Agent Chat (operate + missionId)", opts: { screen: "operate", missionId: "m1" } },
];

async function mount(opts, s, pollMs = 0) {
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { ...opts, fetch: s.fetch, doc, pollMs });
  await panel.ready;
  const input = host.querySelector(".assist-input");
  const sendBtn = host.querySelector(".assist-send");
  const type = (text) => {
    input.value = text;
    input.dispatch("input");
  };
  const enter = async (text) => {
    type(text);
    input.dispatch("keydown", { key: "Enter", shiftKey: false, isComposing: false });
    await new Promise((r) => setTimeout(r, 5));
  };
  const submit = async (text) => {
    type(text);
    host.querySelector("form").dispatch("submit");
    await new Promise((r) => setTimeout(r, 5));
  };
  /** The chat lines in order: "owner: Q1 [waiting]" / "agent: A1". */
  const lines = () =>
    host.querySelectorAll(".assist-msg").map((e) => {
      const role = e.classList.contains("assist-msg-owner") ? "owner" : "agent";
      const text = e.querySelector(".assist-msg-text")?.textContent ?? "";
      const tag = e.querySelector(".assist-msg-queue-tag")?.textContent;
      return `${role}: ${text}${tag ? ` [${tag}]` : ""}`;
    });
  return { host, panel, input, sendBtn, type, enter, submit, lines };
}

for (const m of MOUNTS) {
  test(`R181 ${m.label}: three questions typed fast -> three POSTs, each answer under its own question`, async () => {
    const s = server();
    const p = await mount(m.opts, s);
    try {
      await p.submit("Q1 first");
      // the owner types the next question while the first is being answered: Send is on, the question goes out at once
      p.type("Q2 second");
      assert.equal(p.sendBtn.disabled, false, "Send is on while an answer runs");
      await p.enter("Q2 second");
      await p.submit("Q3 third");
      assert.deepEqual(s.posts.map((b) => b.text), ["Q1 first", "Q2 second", "Q3 third"], "three POSTs sent");
      assert.equal(p.input.value, "", "the box is cleared when a question is sent");
      assert.deepEqual(p.lines(), ["owner: Q1 first", "owner: Q2 second [waiting]", "owner: Q3 third [waiting]"]);
      assert.ok(p.host.querySelector(".assist-thinking"), "Thinking… while answers run");

      s.release(0);
      await waitFor(() => p.lines().some((l) => l === "agent: A1"));
      assert.deepEqual(p.lines(), ["owner: Q1 first", "agent: A1", "owner: Q2 second", "owner: Q3 third [waiting]"]);
      assert.ok(p.host.querySelector(".assist-thinking"), "still Thinking… for Q2");

      s.release(1);
      await waitFor(() => p.lines().some((l) => l === "agent: A2"));
      s.release(2);
      await waitFor(() => p.lines().some((l) => l === "agent: A3"));
      assert.deepEqual(p.lines(), ["owner: Q1 first", "agent: A1", "owner: Q2 second", "agent: A2", "owner: Q3 third", "agent: A3"]);
      assert.equal(p.host.querySelector(".assist-thinking"), null, "no Thinking… after the last answer");
    } finally {
      p.panel.close();
    }
  });
}

test("R181: a full waiting list (409) marks the owner's line 'not sent: too many waiting', never an unanswered line", async () => {
  const s = server();
  s.postReply = (_body, reply) => reply(409, { error: { code: "E_CONFLICT", message: "8 messages are already waiting for an answer in this chat. Wait for those answers, then send this again." } });
  const p = await mount({ screen: "operate" }, s);
  try {
    await p.submit("Q9 one too many");
    await waitFor(() => p.lines().length === 1 && /not sent/.test(p.lines()[0]));
    assert.deepEqual(p.lines(), ["owner: Q9 one too many [not sent: too many waiting]"]);
    assert.equal(p.host.querySelector(".assist-thinking"), null);
    assert.equal(p.input.value, "Q9 one too many", "the words come back to the box so the owner can send them again");
  } finally {
    p.panel.close();
  }
});

test("R181: the line's server time re-sorts the chat (a question whose turn started after another answer sits under that answer)", async () => {
  const s = server();
  const p = await mount({ screen: "operate" }, s, 10);
  try {
    const base = Date.now() + 60_000; // the server's times are later than this page's clock
    const iso = (ms) => new Date(base + ms).toISOString();
    await p.submit("Q1 mine");
    // another screen's question was answered first; it arrives while Q1 is still out
    s.log = [{ msg_id: "x1", role: "agent", text: "answer for the other screen", at: iso(2000) }];
    await waitFor(() => p.lines().includes("agent: answer for the other screen"));
    assert.deepEqual(p.lines(), ["owner: Q1 mine", "agent: answer for the other screen"]);
    // the server says when Q1's turn really started: after that answer, so Q1 moves under it
    s.log = [...s.log, { msg_id: "q1o", role: "owner", text: "Q1 mine", at: iso(5000) }];
    await waitFor(() => p.lines()[0] === "agent: answer for the other screen");
    assert.deepEqual(p.lines(), ["agent: answer for the other screen", "owner: Q1 mine"]);
    s.release(0, { msg_id: "q1", say: "A1" });
    await waitFor(() => p.lines().includes("agent: A1"));
    assert.deepEqual(p.lines(), ["agent: answer for the other screen", "owner: Q1 mine", "agent: A1"]);
  } finally {
    p.panel.close();
  }
});
