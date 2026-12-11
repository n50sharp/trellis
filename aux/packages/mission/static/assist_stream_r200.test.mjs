// R200 F5b: Agent Chat partial reply streaming (250 ms polling of GET /mission/api/assist/partial while a turn runs).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";

function makeFakeTimers() {
  let nextId = 1;
  let nowMs = 0;
  const tasks = new Map();

  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextId++;
    tasks.set(id, { id, fn, at: nowMs + Math.max(0, Number(ms) || 0), interval: null });
    return { id, unref() {} };
  };
  const clearTimeoutFn = (handle) => {
    const id = typeof handle === "object" && handle !== null ? handle.id : handle;
    tasks.delete(id);
  };

  const advanceBy = async (ms) => {
    const target = nowMs + ms;
    while (true) {
      let next = null;
      for (const t of tasks.values()) {
        if (t.at <= target && (!next || t.at < next.at)) next = t;
      }
      if (!next) break;
      nowMs = next.at;
      if (next.interval === null) {
        tasks.delete(next.id);
      } else {
        next.at = nowMs + next.interval;
      }
      await next.fn();
      for (let i = 0; i < 30; i++) await Promise.resolve();
    }
    nowMs = target;
  };

  return {
    now: () => nowMs,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    advanceBy,
  };
}

async function flushPromises(turns = 30) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

function createStubServer() {
  const state = {
    posts: [],
    pendingTurns: [],
    partialCalls: [],
    partialHandlers: [],
    commands: [],
    news: 0,
    log: [],
    working: false,
  };

  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });

  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const parsed = new URL(url, "http://127.0.0.1");

    if (method === "GET" && parsed.pathname === "/mission/api/assist") {
      return reply(200, {
        messages: state.log.slice(),
        ...(state.working ? { working: true } : {}),
      });
    }

    if (method === "GET" && parsed.pathname === "/mission/api/assist/partial") {
      const req = {
        url,
        since: parsed.searchParams.get("since"),
        screen: parsed.searchParams.get("screen"),
        missionId: parsed.searchParams.get("mission_id"),
        sessionId: parsed.searchParams.get("session_id"),
      };
      state.partialCalls.push(req);
      const handler = state.partialHandlers.shift();
      if (typeof handler === "function") {
        const body = await handler(req);
        return reply(200, body);
      }
      if (handler && typeof handler === "object") {
        return reply(200, handler);
      }
      return reply(200, { active: false, seq: 0, say: "" });
    }

    if (method === "GET" && parsed.pathname.endsWith("/chat")) {
      return reply(200, []);
    }

    if (method === "GET" && parsed.pathname === "/mission/api/voice/status") {
      return reply(200, { available: false });
    }

    if (method === "POST" && parsed.pathname === "/mission/api/assist") {
      const body = JSON.parse(init.body || "{}");
      state.posts.push(body);
      state.working = true;
      let resolveTurn;
      const promise = new Promise((r) => {
        resolveTurn = r;
      });
      const turn = {
        body,
        resolve(payload) {
          const idx = state.pendingTurns.indexOf(turn);
          if (idx >= 0) state.pendingTurns.splice(idx, 1);
          state.working = state.pendingTurns.length > 0;
          resolveTurn(payload);
        },
      };
      state.pendingTurns.push(turn);
      const result = await promise;
      return reply(200, result);
    }

    if (method === "POST" && parsed.pathname === "/mission/api/assist/command") {
      const body = JSON.parse(init.body || "{}");
      state.commands.push(body);
      return reply(200, { msg_id: `c${state.commands.length}`, say: "Stopped." });
    }

    if (method === "POST" && parsed.pathname === "/mission/api/assist/new") {
      state.news += 1;
      return reply(200, { session_id: `s-${state.news}` });
    }

    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };

  return { state, fetch };
}

async function setupMount(mountOpts) {
  const timers = makeFakeTimers();
  const srv = createStubServer();
  const { doc, host } = makeHost();

  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = timers.setTimeout;
  globalThis.clearTimeout = timers.clearTimeout;

  let panel = null;
  const cleanup = () => {
    for (const t of [...srv.state.pendingTurns]) {
      t.resolve({ msg_id: "cleanup", say: "cleanup", patch: null });
    }
    panel?.close();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  };

  try {
    panel = mountAssist(host, {
      ...mountOpts,
      fetch: srv.fetch,
      doc,
      pollMs: 1500,
      now: timers.now,
    });
    await panel.ready;
    await flushPromises();
  } catch (err) {
    cleanup();
    throw err;
  }

  const input = host.querySelector("textarea") ?? host.querySelector("input");
  assert.ok(input, "expected chat input");

  const submit = async (text) => {
    input.value = text;
    input.dispatch("input");
    host.querySelector("form").dispatch("submit");
    await flushPromises();
  };

  return { timers, srv, doc, host, panel, submit, cleanup };
}

const MOUNTS = [
  { label: "overlord (operate + missionId)", opts: { screen: "operate", missionId: "m1" } },
  { label: "minion page (operate)", opts: { screen: "operate" } },
];

test(
  "R200 F5b: stub partial route grows the reply in 3 polls every 250 ms under Thinking…, and the final answer replaces it",
  { timeout: 15_000 },
  async () => {
    for (const m of MOUNTS) {
      const ctx = await setupMount(m.opts);
      try {
        ctx.srv.state.partialHandlers.push(
          { active: true, seq: 1, msg_id: "am_1", say: "A mission" },
          { active: true, seq: 2, msg_id: "am_1", say: "A mission gives" },
          { active: true, seq: 2 },
          { active: true, seq: 3, msg_id: "am_1", say: "A mission gives the fleet a goal." },
        );

        await ctx.submit("Tell me what a mission is");
        assert.equal(ctx.srv.state.posts.length, 1, `${m.label}: expected POST /assist`);
        assert.ok(ctx.host.querySelector(".assist-thinking"), `${m.label}: expected .assist-thinking initially`);
        assert.equal(ctx.host.querySelector(".assist-msg-partial"), null, `${m.label}: expected .assist-msg-partial to be null initially`);
        assert.equal(ctx.srv.state.partialCalls.length, 0, `${m.label}: no partial poll before 250 ms`);

        // Poll 1 at 250 ms (since=0)
        await ctx.timers.advanceBy(250);
        assert.equal(ctx.srv.state.partialCalls.length, 1, `${m.label}: expected 1st partial poll at 250 ms`);
        assert.equal(ctx.srv.state.partialCalls[0].since, "0", `${m.label}: expected since=0 on 1st poll`);
        const log = ctx.host.querySelector(".assist-log");
        assert.ok(log, `${m.label}: expected .assist-log`);
        const thinkIdx = log.children.findIndex((c) => c.matches(".assist-thinking"));
        const partialIdx = log.children.findIndex((c) => c.matches(".assist-msg-partial"));
        assert.ok(thinkIdx >= 0, `${m.label}: expected .assist-thinking inside .assist-log`);
        assert.equal(partialIdx, thinkIdx + 1, `${m.label}: expected .assist-msg-partial directly after .assist-thinking`);
        assert.equal(ctx.host.querySelector(".assist-msg-partial")?.textContent, "A mission");

        // Poll 2 at 500 ms (since=1)
        await ctx.timers.advanceBy(250);
        assert.equal(ctx.srv.state.partialCalls.length, 2, `${m.label}: expected 2nd partial poll at 500 ms`);
        assert.equal(ctx.srv.state.partialCalls[1].since, "1", `${m.label}: expected since=1 on 2nd poll`);
        assert.equal(ctx.host.querySelector(".assist-msg-partial")?.textContent, "A mission gives");

        // Poll 3 at 750 ms (since=2, unchanged -> no say field)
        await ctx.timers.advanceBy(250);
        assert.equal(ctx.srv.state.partialCalls.length, 3, `${m.label}: expected 3rd partial poll at 750 ms`);
        assert.equal(ctx.srv.state.partialCalls[2].since, "2", `${m.label}: expected since=2 on 3rd poll`);
        assert.equal(ctx.host.querySelector(".assist-msg-partial")?.textContent, "A mission gives");

        // Poll 4 at 1000 ms (since=2 -> seq=3)
        await ctx.timers.advanceBy(250);
        assert.equal(ctx.srv.state.partialCalls.length, 4, `${m.label}: expected 4th partial poll at 1000 ms`);
        assert.equal(ctx.srv.state.partialCalls[3].since, "2", `${m.label}: expected since=2 on 4th poll`);
        assert.equal(ctx.host.querySelector(".assist-msg-partial")?.textContent, "A mission gives the fleet a goal.");

        // Release final POST /assist response
        assert.equal(ctx.srv.state.pendingTurns.length, 1);
        ctx.srv.state.pendingTurns[0].resolve({
          msg_id: "am_1",
          say: "A mission gives the fleet a goal.\nChecked: mission list.",
          patch: null,
        });
        await flushPromises();

        assert.equal(ctx.host.querySelector(".assist-thinking"), null, `${m.label}: expected .assist-thinking cleared`);
        assert.equal(ctx.host.querySelector(".assist-msg-partial"), null, `${m.label}: expected .assist-msg-partial cleared`);
        const agentMsgs = ctx.host.querySelectorAll(".assist-msg-agent");
        assert.ok(agentMsgs.length >= 1, `${m.label}: expected final .assist-msg-agent`);
        const finalText = agentMsgs[agentMsgs.length - 1].querySelector(".assist-msg-text")?.textContent;
        assert.equal(finalText, "A mission gives the fleet a goal.\nChecked: mission list.");

        // No more partial polls after completion
        const countAfterDone = ctx.srv.state.partialCalls.length;
        await ctx.timers.advanceBy(1000);
        assert.equal(ctx.srv.state.partialCalls.length, countAfterDone, `${m.label}: expected zero partial polls after turn finishes`);
      } finally {
        ctx.cleanup();
      }
    }
  },
);

test(
  "R200 F5b: /stop cuts the partial stream at once and ends polling",
  { timeout: 15_000 },
  async () => {
    const ctx = await setupMount({ screen: "operate", missionId: "m1" });
    try {
      ctx.srv.state.partialHandlers.push({ active: true, seq: 1, msg_id: "am_2", say: "First words" });

      await ctx.submit("Long answer");
      await ctx.timers.advanceBy(250);
      assert.equal(ctx.srv.state.partialCalls.length, 1);
      assert.equal(ctx.host.querySelector(".assist-msg-partial")?.textContent, "First words");

      await ctx.submit("/stop");
      assert.equal(ctx.srv.state.commands.length, 1);
      assert.equal(ctx.srv.state.commands[0].command, "stop");
      assert.equal(ctx.host.querySelector(".assist-msg-partial"), null, "expected .assist-msg-partial to clear immediately on /stop");

      const callsAtStop = ctx.srv.state.partialCalls.length;
      await ctx.timers.advanceBy(1000);
      assert.equal(ctx.srv.state.partialCalls.length, callsAtStop, "expected zero new /assist/partial calls after /stop");

      // Release cancelled turn
      assert.equal(ctx.srv.state.pendingTurns.length, 1);
      ctx.srv.state.pendingTurns[0].resolve({ msg_id: "am_2", say: "Stopped.", patch: null });
      await flushPromises();

      // Next turn resumes partial streaming normally from since=0
      ctx.srv.state.partialHandlers.push({ active: true, seq: 1, msg_id: "am_3", say: "Resumed partial" });
      await ctx.submit("Next question");
      assert.ok(ctx.host.querySelector(".assist-thinking"));
      await ctx.timers.advanceBy(250);
      assert.equal(ctx.srv.state.partialCalls.length, callsAtStop + 1);
      assert.equal(ctx.srv.state.partialCalls[callsAtStop].since, "0");
      assert.equal(ctx.host.querySelector(".assist-msg-partial")?.textContent, "Resumed partial");

      ctx.srv.state.pendingTurns[0].resolve({ msg_id: "am_3", say: "Next answer.", patch: null });
      await flushPromises();
      assert.equal(ctx.host.querySelector(".assist-msg-partial"), null);
      const agentMsgs = ctx.host.querySelectorAll(".assist-msg-agent");
      assert.equal(agentMsgs[agentMsgs.length - 1].querySelector(".assist-msg-text")?.textContent, "Next answer.");
    } finally {
      ctx.cleanup();
    }
  },
);

test(
  "R200 F5b: pane_act / take_work turn sends active: false and shows no half steps under Thinking…",
  { timeout: 15_000 },
  async () => {
    const ctx = await setupMount({ screen: "operate", missionId: "m1" });
    try {
      ctx.srv.state.partialHandlers.push(
        { active: false, seq: 0, say: "" },
        { active: false, seq: 0, say: "" },
      );

      await ctx.submit("Open notepad");
      await ctx.timers.advanceBy(500);
      assert.equal(ctx.srv.state.partialCalls.length, 2, "expected 2 partial polls in 500 ms");
      assert.ok(ctx.host.querySelector(".assist-thinking"), "expected .assist-thinking to remain visible");
      assert.equal(ctx.host.querySelector(".assist-msg-partial"), null, "expected no .assist-msg-partial when active: false");

      ctx.srv.state.pendingTurns[0].resolve({ msg_id: "am_4", say: "Opened notepad.", patch: null });
      await flushPromises();

      assert.equal(ctx.host.querySelector(".assist-thinking"), null);
      assert.equal(ctx.host.querySelector(".assist-msg-partial"), null);
      const agentMsgs = ctx.host.querySelectorAll(".assist-msg-agent");
      assert.equal(agentMsgs[agentMsgs.length - 1].querySelector(".assist-msg-text")?.textContent, "Opened notepad.");
    } finally {
      ctx.cleanup();
    }
  },
);

test(
  "R200 F5b: New chat clears any active partial reply and ignores stale partial poll responses",
  { timeout: 15_000 },
  async () => {
    const ctx = await setupMount({ screen: "operate", missionId: "m1" });
    try {
      let resolveStalePoll;
      const stalePollPromise = new Promise((r) => {
        resolveStalePoll = r;
      });
      ctx.srv.state.partialHandlers.push(
        { active: true, seq: 1, msg_id: "am_5", say: "Before new chat" },
        () => stalePollPromise,
      );

      await ctx.submit("Start old turn");
      await ctx.timers.advanceBy(250);
      assert.equal(ctx.host.querySelector(".assist-msg-partial")?.textContent, "Before new chat");

      // Trigger poll 2 which remains in flight across newChat()
      await ctx.timers.advanceBy(250);
      assert.equal(ctx.srv.state.partialCalls.length, 2);

      await ctx.panel.newChat();
      await flushPromises();
      assert.equal(ctx.host.querySelector(".assist-msg-partial"), null, "expected .assist-msg-partial cleared on newChat()");

      // Resolve the stale in-flight poll after newChat()
      resolveStalePoll({ active: true, seq: 2, msg_id: "am_5", say: "Stale partial after new chat" });
      await flushPromises();

      assert.equal(ctx.host.querySelector(".assist-msg-partial"), null, "expected stale partial response to be ignored after newChat()");
      const callsAfterNewChat = ctx.srv.state.partialCalls.length;
      await ctx.timers.advanceBy(1000);
      assert.equal(ctx.srv.state.partialCalls.length, callsAfterNewChat, "expected no further partial polling after newChat()");
    } finally {
      ctx.cleanup();
    }
  },
);
