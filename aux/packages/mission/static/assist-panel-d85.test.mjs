// D85: assist-panel deduplicates agent reply between POST /mission/api/assist and GET poll rows.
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

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const key = `${method} ${url}`;
    const handler = routes[key];
    if (!handler) {
      return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
    }
    const res = await handler(body, calls);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };
  return { fetch, calls };
}

async function waitFor(fn, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("D85: send once then 3 polls with mismatched msg_id renders only 1 agent bubble", async () => {
  const { doc, host } = makeHost();
  let getCount = 0;
  let sent = false;
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => {
      getCount += 1;
      if (!sent) return { status: 200, body: { messages: [] } };
      return {
        status: 200,
        body: {
          messages: [
            { msg_id: "c0-100", role: "owner", text: "what app is open?", at: "2026-12-03T10:00:00.000Z" },
            { msg_id: "c1-200", role: "agent", text: "No apps are open.", at: "2026-12-03T10:00:01.000Z" },
          ],
        },
      };
    },
    "POST /mission/api/assist": () => {
      sent = true;
      return { status: 200, body: { msg_id: "m-100", say: "No apps are open.", patch: null } };
    },
  });

  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 10, idlePollMs: 10 });
  try {
    await panel.ready;
    const input = host.querySelector(".assist-input");
    const form = host.querySelector(".assist-form");
    input.value = "what app is open?";
    form.dispatch("submit");

    await waitFor(() => sent && getCount >= 4);
    assert.equal(host.querySelectorAll(".assist-msg-agent").length, 1);
  } finally {
    panel.close();
  }
});

test("D85: poll returns owner+agent rows BEFORE POST resolves, then 2 more polls -> still 1 agent bubble", async () => {
  const { doc, host } = makeHost();
  let getCount = 0;
  let postStarted = false;
  let resolvePost;
  const postPromise = new Promise((r) => {
    resolvePost = r;
  });
  let resolveFirstPollAfterSend;
  const firstPollAfterSend = new Promise((r) => {
    resolveFirstPollAfterSend = r;
  });

  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => {
      getCount += 1;
      if (!postStarted) return { status: 200, body: { messages: [] } };
      resolveFirstPollAfterSend();
      return {
        status: 200,
        body: {
          messages: [
            { msg_id: "c0-100", role: "owner", text: "what app is open?", at: "2026-12-03T10:00:00.000Z" },
            { msg_id: "c1-200", role: "agent", text: "No apps are open.", at: "2026-12-03T10:00:01.000Z" },
          ],
        },
      };
    },
    "POST /mission/api/assist": async () => {
      postStarted = true;
      return postPromise;
    },
  });

  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 10, idlePollMs: 10 });
  try {
    await panel.ready;
    const input = host.querySelector(".assist-input");
    const form = host.querySelector(".assist-form");
    input.value = "what app is open?";
    form.dispatch("submit");

    await firstPollAfterSend;
    const countAfterPoll = getCount;
    resolvePost({ status: 200, body: { msg_id: "m-100", say: "No apps are open.", patch: null } });

    await waitFor(() => getCount >= countAfterPoll + 2);
    assert.equal(host.querySelectorAll(".assist-msg-agent").length, 1);
  } finally {
    panel.close();
  }
});

test("D85: sending the same question a second time with the same reply renders 2 agent bubbles", async () => {
  const { doc, host } = makeHost();
  let postCount = 0;
  let getCount = 0;
  const history = [];

  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => {
      getCount += 1;
      return { status: 200, body: { messages: history.slice() } };
    },
    "POST /mission/api/assist": () => {
      postCount += 1;
      if (postCount === 1) {
        history.push(
          { msg_id: "c0-100", role: "owner", text: "what app is open?", at: "2026-12-03T10:00:00.000Z" },
          { msg_id: "c1-200", role: "agent", text: "No apps are open.", at: "2026-12-03T10:00:01.000Z" },
        );
        return { status: 200, body: { msg_id: "m-100", say: "No apps are open.", patch: null } };
      }
      history.push(
        { msg_id: "c0-101", role: "owner", text: "what app is open?", at: "2026-12-03T10:01:00.000Z" },
        { msg_id: "c1-201", role: "agent", text: "No apps are open.", at: "2026-12-03T10:01:01.000Z" },
      );
      return { status: 200, body: { msg_id: "m-101", say: "No apps are open.", patch: null } };
    },
  });

  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 10, idlePollMs: 10 });
  try {
    await panel.ready;
    const input = host.querySelector(".assist-input");
    const form = host.querySelector(".assist-form");

    input.value = "what app is open?";
    form.dispatch("submit");
    await waitFor(() => postCount === 1 && getCount >= 2);

    const getsBeforeSecond = getCount;
    input.value = "what app is open?";
    form.dispatch("submit");
    await waitFor(() => postCount === 2 && getCount >= getsBeforeSecond + 2);

    assert.equal(host.querySelectorAll(".assist-msg-agent").length, 2);
  } finally {
    panel.close();
  }
});
