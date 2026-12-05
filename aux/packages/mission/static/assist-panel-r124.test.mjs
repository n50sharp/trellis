// R124 (Kheira v1.0.7): Agent Chat shows what the agent is doing, step by step ("verbose", on by default, /verbose on|off).
// A fake agent turn: opens a skill, calls two tools (one fails), waits for an approval; the lines come on the chat's own poll.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { CHAT_COMMANDS, mountAssist, parseChatCommand } from "./assist-panel.mjs";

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

const S = (kind, text, ok) => ({ at: new Date().toISOString(), kind, text, ...(ok === undefined ? {} : { ok }) });

/** A fake node: POST /assist stays pending; GET /assist says working with the steps so far; releasing answers with the folded steps. */
function agent() {
  const s = { posts: 0, working: false, steps: [], gets: 0, commands: 0 };
  let release;
  const turn = new Promise((r) => { release = r; });
  s.finish = () => release();
  s.fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      s.gets++;
      return reply(200, { messages: [], ...(s.working ? { working: true } : {}), ...(s.steps.length && s.working ? { steps: s.steps } : {}) });
    }
    if (method === "POST" && url === "/mission/api/assist") {
      s.posts++;
      s.working = true;
      await turn;
      s.working = false;
      const done = s.steps.slice();
      s.steps = [];
      return reply(200, { msg_id: "a1", say: "All set.", ...(done.length ? { steps: done } : {}) });
    }
    if (method === "POST" && url === "/mission/api/assist/command") {
      s.commands++;
      return reply(200, { msg_id: "c1", say: "ok" });
    }
    return reply(404, {});
  };
  return s;
}

function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), m };
}

async function mount(a, storage = fakeStorage()) {
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { screen: "operate", missionId: "m1", fetch: a.fetch, doc, pollMs: 20, storage });
  await panel.ready;
  const input = host.querySelector("textarea") ?? host.querySelector("input");
  const type = (text) => { input.value = text; input.dispatch("input"); };
  const submit = async (text) => {
    type(text);
    host.querySelector("form").dispatch("submit");
    await new Promise((r) => setTimeout(r, 10));
  };
  const lines = () => host.querySelectorAll(".assist-step").map((e) => e.textContent);
  return { host, panel, submit, lines, storage };
}

const STEPS = [
  S("skill", "opened skill: Turn on live flight"),
  S("result", "done", true),
  S("action", "clicked Live Flights"),
  S("result", "done", true),
  S("approval", "waiting for your approval: Book the flight"),
  S("action", "typed into item e7"),
  S("result", "failed: no field e7", false),
];

test("/verbose is a chat command", () => {
  assert.ok(CHAT_COMMANDS.some((c) => c.name === "verbose" && /^\/verbose on\|off$/.test(c.usage)));
  assert.deepEqual(parseChatCommand("/verbose off"), { name: "verbose", arg: "off" });
});

test("R124: live lines show in order under Thinking while the turn runs, then fold into 'N steps' and open again", async () => {
  const a = agent();
  const t = await mount(a);
  try {
    await t.submit("turn on live flights");
    await waitFor(() => a.posts === 1);
    a.steps = STEPS.slice(0, 3);
    await waitFor(() => t.lines().length === 3);
    assert.deepEqual(t.lines(), ["opened skill: Turn on live flight", "done", "clicked Live Flights"]);
    assert.ok(t.host.querySelector(".assist-thinking"), "the Thinking line is still there");
    a.steps = STEPS;
    await waitFor(() => t.lines().length === 7);
    assert.equal(t.lines()[4], "waiting for your approval: Book the flight");
    assert.equal(t.lines()[6], "failed: no field e7");
    assert.ok(t.host.querySelector(".assist-step-failed"), "a failed result is marked");
    a.finish();
    await waitFor(() => /All set\./.test(t.host.textContent));
    await waitFor(() => t.host.querySelector(".assist-steps-toggle"));
    assert.equal(t.host.querySelector(".assist-thinking"), null);
    assert.equal(t.lines().length, 0, "folded: no lines show");
    assert.match(t.host.querySelector(".assist-steps-toggle").textContent, /7 steps/);
    t.host.querySelector(".assist-steps-toggle").dispatch("click");
    assert.equal(t.lines().length, 7, "opened again");
    assert.equal(t.lines()[0], "opened skill: Turn on live flight");
  } finally {
    a.finish();
    t.panel.close();
  }
});

test("R124: /verbose off and the header toggle hide every extra line, and the choice is remembered", async () => {
  const a = agent();
  const t = await mount(a);
  try {
    const toggle = t.host.querySelector(".assist-verbose-toggle");
    assert.ok(toggle, "a small toggle sits in the chat header");
    assert.equal(toggle.getAttribute("aria-pressed"), "true", "on by default");
    await t.submit("/verbose off");
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    assert.match(t.host.textContent, /Steps are off/);
    assert.equal(a.commands, 0, "a local setting: nothing is sent to the node");
    await t.submit("turn on live flights");
    await waitFor(() => a.posts === 1);
    a.steps = STEPS;
    await waitFor(() => a.gets > 3);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(t.lines().length, 0, "verbose off: no live lines");
    assert.ok(t.host.querySelector(".assist-thinking"), "Thinking still shows");
    a.finish();
    await waitFor(() => /All set\./.test(t.host.textContent));
    assert.equal(t.host.querySelector(".assist-steps-toggle"), null, "verbose off: no folded line either");
    // remembered: a new mount with the same storage starts off; the toggle button turns it on again
    const t2 = await mount(agent(), t.storage);
    assert.equal(t2.host.querySelector(".assist-verbose-toggle").getAttribute("aria-pressed"), "false");
    t2.host.querySelector(".assist-verbose-toggle").dispatch("click");
    assert.equal(t2.host.querySelector(".assist-verbose-toggle").getAttribute("aria-pressed"), "true");
    assert.equal(t.storage.getItem("trellis.assist.verbose:operate:m1"), "on");
    await t2.submit("/verbose");
    assert.match(t2.host.textContent, /Steps are on\. Type \/verbose on or \/verbose off/);
    t2.panel.close();
    // turning it back on shows the folded line of the answer again
    await t.submit("/verbose on");
    assert.ok(t.host.querySelector(".assist-steps-toggle"));
  } finally {
    a.finish();
    t.panel.close();
  }
});
