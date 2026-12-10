// v1.1.1 D13: Approving a plan opens a 150s live polling window (livePollMs) even when the server reports live: false,
// then falls back to idlePollMs once 150s has elapsed. Denying an approval does NOT open the live window.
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
      for (let i = 0; i < 10; i++) await Promise.resolve();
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

async function flushPromises(turns = 20) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

function makeServer(initialApproval, timers) {
  const state = {
    approval: { ...initialApproval },
    gets: [],
    posts: [],
  };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      state.gets.push(url);
      return reply(200, {
        messages: [
          {
            msg_id: `msg-${state.approval.request_id}`,
            role: "agent",
            text: state.approval.kind === "plan" ? "Plan ready" : "Approval needed",
            at: new Date(timers.now()).toISOString(),
            approval: { ...state.approval },
          },
        ],
        live: false,
      });
    }
    if (method === "GET" && url.endsWith("/chat")) {
      return reply(200, []);
    }
    if (method === "POST" && url === "/mission/api/assist/approval") {
      const body = JSON.parse(init.body || "{}");
      state.posts.push(body);
      const nextState = body.decision === "approve" ? "approved" : "denied";
      state.approval = {
        ...state.approval,
        state: nextState,
        decided_at: new Date(timers.now()).toISOString(),
      };
      return reply(200, {
        ok: true,
        request_id: state.approval.request_id,
        state: nextState,
        decided_at: state.approval.decided_at,
      });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return { state, fetch };
}

test("D13: approving a plan polls at livePollMs (3000ms) for 150s even when server returns live: false, then falls back to idlePollMs (12000ms)", async () => {
  const timers = makeFakeTimers();
  const srv = makeServer(
    { request_id: "plan:1", state: "pending", kind: "plan", summary: "1. Open app" },
    timers,
  );
  const { doc, host } = makeHost();

  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = timers.setTimeout;
  globalThis.clearTimeout = timers.clearTimeout;

  let p = null;
  try {
    p = mountAssist(host, {
      screen: "operate",
      missionId: "m-1",
      fetch: srv.fetch,
      doc,
      pollMs: 1500,
      idlePollMs: 12_000,
      livePollMs: 3000,
      now: timers.now,
    });
    await p.ready;
    await flushPromises();

    const approveBtn = host.querySelector(".assist-approve");
    assert.ok(approveBtn, "expected .assist-approve button for pending plan");
    approveBtn.dispatch("click");
    await flushPromises();

    assert.equal(srv.state.posts.length, 1, "expected POST /mission/api/assist/approval");
    assert.equal(srv.state.posts[0].decision, "approve");

    const getsAfterApprove = srv.state.gets.length;

    // 1. Next poll fires within 3s even though server returns live: false
    await timers.advanceBy(3000);
    assert.equal(
      srv.state.gets.length,
      getsAfterApprove + 1,
      "expected GET /mission/api/assist poll within 3000ms after plan approval",
    );

    // 2. Polls continue every 3000ms for the remaining 147_000ms (150s total)
    for (let elapsed = 6000; elapsed <= 150_000; elapsed += 3000) {
      const before = srv.state.gets.length;
      await timers.advanceBy(3000);
      assert.equal(
        srv.state.gets.length,
        before + 1,
        `expected live poll at ${elapsed}ms after plan approval`,
      );
    }

    // 3. Once 150s has elapsed (now >= liveUntil), polling falls back to idlePollMs (12000ms)
    const getsAt150s = srv.state.gets.length;
    await timers.advanceBy(3000);
    assert.equal(
      srv.state.gets.length,
      getsAt150s,
      "after 150s, advancing 3000ms must not trigger a poll",
    );

    await timers.advanceBy(9000);
    assert.equal(
      srv.state.gets.length,
      getsAt150s + 1,
      "after 150s, advancing 12000ms total must trigger an idle poll",
    );
  } finally {
    p?.close();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test("D13: denying an approval does NOT trigger the 150s live window; polling stays at idlePollMs (12000ms)", async () => {
  const timers = makeFakeTimers();
  const srv = makeServer(
    { request_id: "run:1", state: "pending", kind: "action", summary: "Click OK" },
    timers,
  );
  const { doc, host } = makeHost();

  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = timers.setTimeout;
  globalThis.clearTimeout = timers.clearTimeout;

  let p = null;
  try {
    p = mountAssist(host, {
      screen: "operate",
      missionId: "m-1",
      fetch: srv.fetch,
      doc,
      pollMs: 1500,
      idlePollMs: 12_000,
      livePollMs: 3000,
      now: timers.now,
    });
    await p.ready;
    await flushPromises();

    const denyBtn = host.querySelector(".assist-deny");
    assert.ok(denyBtn, "expected .assist-deny button for pending approval");
    denyBtn.dispatch("click");
    await flushPromises();

    assert.equal(srv.state.posts.length, 1, "expected POST /mission/api/assist/approval");
    assert.equal(srv.state.posts[0].decision, "deny");

    const getsAfterDeny = srv.state.gets.length;

    await timers.advanceBy(3000);
    assert.equal(
      srv.state.gets.length,
      getsAfterDeny,
      "after deny, advancing 3000ms must not trigger a poll",
    );

    await timers.advanceBy(9000);
    assert.equal(
      srv.state.gets.length,
      getsAfterDeny + 1,
      "after deny, advancing 12000ms total must trigger an idle poll",
    );
  } finally {
    p?.close();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});
