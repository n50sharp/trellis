// T205 assistant panel tests (DOM-free, run through src/ui/assist-panel.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("assist-panel.mjs uses textContent only and assist-panel.css uses ember tokens", () => {
  const js = readFileSync(new URL("./assist-panel.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|localStorage/);
  assert.doesNotMatch(js, /ryzen/i);

  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.match(css, /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
  assert.doesNotMatch(css, /body\s*\{[^}]*background/);
});

test("history render loads GET /mission/api/assist and sets status dot green", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=mission&mission_id=m-1": () => ({
      status: 200,
      body: {
        messages: [
          { msg_id: "1", role: "owner", text: "Help with objective", at: "2026-11-25T10:00:00Z" },
          { msg_id: "2", role: "agent", text: "Try this objective.", patch: { objective: "Watch nightly backup" }, at: "2026-11-25T10:00:01Z" },
        ],
      },
    }),
  });

  const panel = mountAssist(host, {
    screen: "mission",
    missionId: "m-1",
    getForm: () => ({ objective: "" }),
    applyPatch: () => {},
    fetch,
    doc,
  });
  await panel.ready;

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  const msgs = host.querySelectorAll(".assist-msg");
  assert.equal(msgs.length, 2);
  assert.ok(msgs[0].classList.contains("assist-msg-owner"));
  assert.match(msgs[0].textContent, /Help with objective/);
  assert.ok(msgs[1].classList.contains("assist-msg-agent"));
  assert.match(msgs[1].textContent, /Try this objective/);
  assert.ok(msgs[1].querySelector(".assist-apply"));
  assert.equal(host.querySelector(".assist-dot")?.dataset.status, "ok");
  assert.equal(host.querySelector(".sample-tag")?.hidden, true);
});

test("falls back to sample data with Sample data tag when GET /mission/api/assist is 404", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({});

  const panel = mountAssist(host, {
    screen: "mission",
    getForm: () => ({}),
    applyPatch: () => {},
    fetch,
    doc,
  });
  await panel.ready;

  assert.equal(host.querySelector(".sample-tag")?.hidden, false);
  assert.match(host.querySelector(".sample-tag")?.textContent ?? "", /Sample data/i);
  assert.ok(host.querySelectorAll(".assist-msg").length >= 1);
});

test("send flow shows thinking line, disables Send, sets amber dot, then renders reply", async () => {
  const { doc, host } = makeHost();
  let resolvePost;
  const postPromise = new Promise((r) => {
    resolvePost = r;
  });

  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=team": () => ({
      status: 200,
      body: { messages: [] },
    }),
    "POST /mission/api/assist": async () => postPromise,
  });

  const panel = mountAssist(host, {
    screen: "team",
    getForm: () => ({ size: 2 }),
    applyPatch: () => {},
    fetch,
    doc,
  });
  await panel.ready;

  const input = host.querySelector(".assist-input");
  const sendBtn = host.querySelector(".assist-send");
  const form = host.querySelector(".assist-form");
  input.value = "How many agents?";

  form.dispatch("submit");

  // While waiting: thinking line visible, Send disabled, dot amber
  assert.ok(host.querySelector(".assist-thinking"));
  assert.match(host.querySelector(".assist-thinking")?.textContent ?? "", /thinking/i);
  assert.equal(sendBtn.disabled, true);
  assert.equal(host.querySelector(".assist-dot")?.dataset.status, "wait");

  resolvePost({
    status: 200,
    body: { msg_id: "m10", say: "Start with 2 agents.", patch: { size: 2 } },
  });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(host.querySelector(".assist-thinking"), null);
  assert.equal(sendBtn.disabled, false);
  assert.equal(host.querySelector(".assist-dot")?.dataset.status, "ok");
  assert.equal(input.value, "");

  const postCall = calls.find((c) => c.method === "POST");
  assert.deepEqual(postCall?.body, {
    screen: "team",
    text: "How many agents?",
    form: { size: 2 },
  });
  const agentMsgs = host.querySelectorAll(".assist-msg-agent");
  assert.equal(agentMsgs.length, 1);
  assert.match(agentMsgs[0].textContent, /Start with 2 agents\./);
});

test("Apply suggestion calls applyPatch once with patch, changes to Applied, and does not submit", async () => {
  const { doc, host } = makeHost();
  const applied = [];
  let formSubmitted = false;
  const patch = { objective: "Watch nightly backup", sub_objectives: ["Check logs"] };

  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=mission": () => ({
      status: 200,
      body: {
        messages: [{ msg_id: "a1", role: "agent", text: "Suggestion ready.", patch, at: "2026-11-25T10:00:00Z" }],
      },
    }),
  });

  const panel = mountAssist(host, {
    screen: "mission",
    getForm: () => ({}),
    applyPatch: (p) => applied.push(p),
    fetch,
    doc,
  });
  await panel.ready;

  const assistForm = host.querySelector(".assist-form");
  assistForm.addEventListener("submit", () => {
    formSubmitted = true;
  });

  const applyBtn = host.querySelector(".assist-apply");
  assert.equal(applyBtn?.textContent, "Apply suggestion");
  applyBtn?.click();
  applyBtn?.click();

  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0], patch);
  assert.equal(applyBtn?.textContent, "Applied");
  assert.equal(applyBtn?.disabled, true);
  assert.equal(formSubmitted, false);
});

test("Apply suggestion stays Applied across subsequent sends and refresh", async () => {
  const { doc, host } = makeHost();
  const applied = [];
  const patch = { objective: "Watch nightly backup" };

  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=mission": () => ({
      status: 200,
      body: {
        messages: [{ msg_id: "a1", role: "agent", text: "Suggestion ready.", patch, at: "2026-11-25T10:00:00Z" }],
      },
    }),
    "POST /mission/api/assist": () => ({
      status: 200,
      body: { msg_id: "a2", say: "Follow-up reply." },
    }),
  });

  const panel = mountAssist(host, {
    screen: "mission",
    getForm: () => ({}),
    applyPatch: (p) => applied.push(p),
    fetch,
    doc,
  });
  await panel.ready;

  host.querySelector(".assist-apply")?.click();
  assert.equal(applied.length, 1);

  const input = host.querySelector(".assist-input");
  input.value = "Another question";
  host.querySelector(".assist-form").dispatch("submit");
  await new Promise((r) => setTimeout(r, 0));

  const btnAfterSend = host.querySelector(".assist-apply");
  assert.equal(btnAfterSend?.textContent, "Applied");
  assert.equal(btnAfterSend?.disabled, true);
  assert.equal(btnAfterSend?.dataset.applied, "1");
  btnAfterSend?.click();
  assert.equal(applied.length, 1);

  await panel.refresh();
  const btnAfterRefresh = host.querySelector(".assist-apply");
  assert.equal(btnAfterRefresh?.textContent, "Applied");
  assert.equal(btnAfterRefresh?.disabled, true);
  btnAfterRefresh?.click();
  assert.equal(applied.length, 1);
});

test("E_UNAVAILABLE error shows as agent line with link to welcome.html", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-2": () => ({
      status: 200,
      body: { messages: [] },
    }),
    "POST /mission/api/assist": () => ({
      status: 503,
      body: { error: { code: "E_UNAVAILABLE", message: "No model configured" } },
    }),
  });

  const panel = mountAssist(host, {
    screen: "operate",
    missionId: "m-2",
    getForm: () => ({}),
    applyPatch: () => {},
    fetch,
    doc,
  });
  await panel.ready;

  const input = host.querySelector(".assist-input");
  input.value = "What is happening?";
  host.querySelector(".assist-form").dispatch("submit");
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(host.querySelector(".assist-dot")?.dataset.status, "error");
  const agentMsg = host.querySelector(".assist-msg-agent");
  assert.ok(agentMsg);
  const link = agentMsg.querySelector("a");
  assert.ok(link);
  assert.equal(link.href, "welcome.html");
});

test("other POST error shows message, sets red dot, and keeps typed input text", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=mission": () => ({
      status: 200,
      body: { messages: [] },
    }),
    "POST /mission/api/assist": () => ({
      status: 500,
      body: { error: { code: "E_INTERNAL", message: "model timed out" } },
    }),
  });

  const panel = mountAssist(host, {
    screen: "mission",
    getForm: () => ({}),
    applyPatch: () => {},
    fetch,
    doc,
  });
  await panel.ready;

  const input = host.querySelector(".assist-input");
  input.value = "Draft my objective";
  host.querySelector(".assist-form").dispatch("submit");
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(host.querySelector(".assist-dot")?.dataset.status, "error");
  assert.match(host.querySelector(".assist-error")?.textContent ?? "", /model timed out/);
  assert.equal(input.value, "Draft my objective");
});
