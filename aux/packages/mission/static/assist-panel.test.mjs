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
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  // R124: the one thing the panel keeps in the browser is the verbose choice (storeGet / storeSet), nothing else
  assert.ok(js.split("\n").filter((l) => /localStorage/.test(l)).every((l) => /opts\.storage \?\? win\?\.localStorage/.test(l)));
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

  const assistCalls = calls.filter((c) => !c.url.endsWith("/chat/agents") && !c.url.includes("/assist/talk") && !c.url.includes("/voice/status"));
  assert.equal(assistCalls.length, 1);
  assert.equal(assistCalls[0].method, "GET");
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
  assert.equal(sendBtn.disabled, true, "R58: the input was cleared by the sent message, so Send stays off");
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

test("layout: .assist-log is the scroll container, .assist-form is outside it and last child, .assist-suggestions is outside .assist-log", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=mission": () => ({
      status: 200,
      body: { messages: [{ msg_id: "1", role: "agent", text: "Hi", at: "" }] },
    }),
  });

  const panel = mountAssist(host, {
    screen: "mission",
    suggestions: ["Draft objective"],
    fetch,
    doc,
  });
  await panel.ready;

  const log = host.querySelector(".assist-log");
  const form = host.querySelector(".assist-form");
  const suggestions = host.querySelector(".assist-suggestions");
  assert.ok(log, "assist-log exists");
  assert.ok(form, "assist-form exists");
  assert.ok(suggestions, "assist-suggestions exists");
  assert.equal(log.querySelector(".assist-form"), null, "form is outside scroll container");
  assert.equal(log.querySelector(".assist-suggestions"), null, "suggestions are outside scroll container");
  // R57: the one-line "Type @ to mention a machine" hint sits right under the input row
  assert.equal(host.children[host.children.length - 1], host.querySelector(".assist-mention-hint"), "mention hint is the last child of panel");
  assert.equal(host.children[host.children.length - 2], form, "input row is right above the hint");
  assert.equal(host.querySelector(".assist-input")?.tagName, "TEXTAREA");
});

test("scroll behavior: scrolls to bottom when at bottom, stays put and shows New messages chip when scrolled up", async () => {
  const { doc, host } = makeHost();
  let count = 1;
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=mission": () => ({
      status: 200,
      body: {
        messages: Array.from({ length: count }, (_, i) => ({
          msg_id: `m-${i + 1}`,
          role: i % 2 === 0 ? "agent" : "owner",
          text: `Message ${i + 1}`,
          at: "",
        })),
      },
    }),
    "POST /mission/api/assist": () => {
      count += 2;
      return { status: 200, body: { msg_id: `m-${count}`, say: "Got it." } };
    },
  });

  const panel = mountAssist(host, {
    screen: "mission",
    fetch,
    doc,
  });

  const log = host.querySelector(".assist-log");
  log.scrollHeight = 1000;
  log.clientHeight = 400;
  log.scrollTop = 0;

  await panel.ready;

  const chip = host.querySelector(".assist-new-messages");
  assert.ok(chip, "new messages chip exists");
  assert.equal(chip.hidden, true, "chip is hidden on first load");
  assert.equal(log.scrollTop, 1000, "first load scrolls to bottom");

  // User scrolls up to read older messages
  log.scrollTop = 100;
  log.dispatch("scroll");

  // New message arrives via refresh
  count = 2;
  await panel.refresh();

  assert.equal(log.scrollTop, 100, "stays put when scrolled up");
  assert.equal(chip.hidden, false, "New messages chip is shown when scrolled up");

  // Clicking the chip jumps to bottom and hides chip
  chip.click();
  assert.equal(log.scrollTop, 1000, "clicking chip jumps to bottom");
  assert.equal(chip.hidden, true, "chip hides after jumping to bottom");

  // Now at bottom: new message scrolls to bottom
  const input = host.querySelector(".assist-input");
  input.value = "Hello";
  host.querySelector(".assist-form").dispatch("submit");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(log.scrollTop, 1000, "scrolls to bottom when at bottom");
  assert.equal(chip.hidden, true, "chip stays hidden when at bottom");
});

test("Enter sends message and Shift+Enter does not send", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=mission": () => ({
      status: 200,
      body: { messages: [] },
    }),
    "POST /mission/api/assist": () => ({
      status: 200,
      body: { msg_id: "m1", say: "Done." },
    }),
  });

  const panel = mountAssist(host, {
    screen: "mission",
    fetch,
    doc,
  });
  await panel.ready;

  const input = host.querySelector(".assist-input");
  input.value = "Line 1";

  const shiftEv = input.dispatch("keydown", { key: "Enter", shiftKey: true });
  assert.equal(shiftEv.defaultPrevented, false, "Shift+Enter is not prevented");
  assert.equal(calls.filter((c) => c.method === "POST").length, 0, "Shift+Enter does not send");

  const enterEv = input.dispatch("keydown", { key: "Enter", shiftKey: false });
  assert.equal(enterEv.defaultPrevented, true, "Enter prevents default newline");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.filter((c) => c.method === "POST").length, 1, "Enter sends message");
  assert.equal(input.value, "", "input clears after sending");
});

test("every page that mounts the Agent Chat links assist-panel.css before its own sheet", () => {
  for (const page of ["mission-setup", "team", "operate"]) {
    const html = readFileSync(new URL(`./${page}.html`, import.meta.url), "utf8");
    const a = html.indexOf('href="./assist-panel.css"');
    const own = html.indexOf(`href="./${page}.css"`);
    assert.ok(a > 0, `${page}.html must link assist-panel.css`);
    assert.ok(a < own, `${page}.html: assist-panel.css must come before ${page}.css so page rules can size the column`);
  }
});

test("getCanvas panes ride along in the POST so Agent Chat can act on a minion pane (card t_9ecd4077)", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "POST /mission/api/assist": () => ({ status: 200, body: { msg_id: "c1", say: "ok" } }),
  });
  const panel = mountAssist(host, {
    screen: "operate",
    getCanvas: () => [{ node: "minion-1", pane_id: "p1", app: "http://x" }],
    fetch,
    doc,
  });
  await panel.ready;
  host.querySelector(".assist-input").value = "click it";
  host.querySelector(".assist-form").dispatch("submit");
  await new Promise((r) => setTimeout(r, 0));
  const post = calls.find((c) => c.method === "POST");
  assert.deepEqual(post?.body.canvas, [{ node: "minion-1", pane_id: "p1", app: "http://x" }]);
});

// ---- approvals in the chat (card t_62ed9b76) ----

const approvalMsg = (state, text) => ({
  msg_id: "ap-req-1",
  role: "agent",
  text,
  at: "2026-11-27T10:00:01Z",
  approval: { request_id: "req-1", state, label: 'link "Agents"', summary: 'Clicked link "Agents"', kind: "click", wait_s: 120, deadline: 0 },
});
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

test("a pending approval shows Approve and Deny; Approve posts the decision and the buttons go away", async () => {
  const { doc, host } = makeHost();
  let state = "pending";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({
      status: 200,
      body: { messages: [{ msg_id: "o1", role: "owner", text: "click Agents", at: "2026-11-27T10:00:00Z" }, approvalMsg(state, state === "pending" ? "I need your approval to do this." : "Approved: Clicked link.")] },
    }),
    "POST /mission/api/assist/approval": (body) => {
      state = body.decision === "approve" ? "approved" : "denied";
      return { status: 200, body: { request_id: body.request_id, state } };
    },
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  const msg = host.querySelector(".assist-msg-approval");
  assert.ok(msg, "approval message drawn");
  assert.equal(host.querySelector(".assist-approve")?.textContent, "Approve");
  assert.equal(host.querySelector(".assist-deny")?.textContent, "Deny");
  host.querySelector(".assist-approve").click();
  await settle();
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.url, "/canvas/approvals/req-1", "the owner's decision goes through the core canvas route first");
  assert.deepEqual(post.body, { decision: "approve" });
  const local = calls.find((c) => c.url === "/mission/api/assist/approval");
  assert.deepEqual(local.body, { request_id: "req-1", decision: "approve" }, "no canvas route on this page: the node-local route is the fallback");
  assert.equal(host.querySelector(".assist-approve"), null, "buttons are gone once decided");
  assert.match(host.querySelector(".assist-msg-approval").textContent, /Approved/);
});

test("a minion page answers 405 to POST /canvas/approvals: the node-local route still decides", async () => {
  const { doc, host } = makeHost();
  let st = "pending";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [approvalMsg(st, "I need your approval.")] } }),
    "POST /canvas/approvals/req-1": () => ({ status: 405, body: { error: { code: "E_BAD_REQUEST", message: "method not allowed" } } }),
    "POST /mission/api/assist/approval": (body) => ((st = "approved"), { status: 200, body: { request_id: body.request_id, state: "approved" } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  host.querySelector(".assist-approve").click();
  await settle();
  assert.ok(calls.find((c) => c.url === "/mission/api/assist/approval"), "local route called after 405");
  assert.equal(host.querySelector(".assist-approve"), null);
});

test("Deny posts deny", async () => {
  const { doc, host } = makeHost();
  let st = "pending";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [approvalMsg(st, "I need your approval.")] } }),
    "POST /mission/api/assist/approval": (body) => ((st = "denied"), { status: 200, body: { request_id: body.request_id, state: "denied" } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  host.querySelector(".assist-deny").click();
  await settle();
  assert.equal(calls.find((c) => c.url === "/mission/api/assist/approval").body.decision, "deny");
  assert.equal(host.querySelector(".assist-deny"), null);
});

test("a timed-out approval has no buttons and says so", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [approvalMsg("timeout", "Timed out: no decision within 120 s, so I did not run: Clicked link.")] } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  assert.equal(host.querySelector(".assist-approve"), null);
  assert.match(host.querySelector(".assist-msg-approval").textContent, /Timed out/);
});

test("while the agent works the panel polls and the approval buttons appear before the answer arrives", async () => {
  const { doc, host } = makeHost();
  let release;
  const gate = new Promise((r) => (release = r));
  let polled = 0;
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => {
      polled += 1;
      return { status: 200, body: { messages: polled > 1 ? [approvalMsg("pending", "I need your approval.")] : [] } };
    },
    "POST /mission/api/assist": async () => {
      await gate;
      return { status: 200, body: { msg_id: "a9", say: "Done: clicked Agents.", patch: null } };
    },
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 10 });
  await panel.ready;
  host.querySelector(".assist-input").value = "click Agents";
  host.querySelector(".assist-form").dispatch("submit");
  await settle(120);
  assert.ok(host.querySelector(".assist-approve"), "Approve shows while the turn still runs");
  assert.ok(host.querySelector(".assist-thinking"), "still thinking");
  release();
  await settle(60);
  assert.match(host.textContent, /Done: clicked Agents\./);
  assert.ok(host.querySelector(".assist-approve"), "the approval stays in the log");
});

test("the canvas route decides: Approve releases the approval through /canvas/approvals and the local route is not needed", async () => {
  const { doc, host } = makeHost();
  let st = "pending";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [approvalMsg(st, st === "pending" ? "I need your approval." : "Approved: Clicked link.")] } }),
    "POST /canvas/approvals/req-1": (body) => ((st = body.decision === "approve" ? "approved" : "denied"), { status: 200, body: { ok: true } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  host.querySelector(".assist-approve").click();
  await settle();
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => c.url), ["/canvas/approvals/req-1"]);
  assert.equal(host.querySelector(".assist-approve"), null);
  assert.match(host.querySelector(".assist-msg-approval").textContent, /Approved/);
});

test("a refused canvas decision shows the error and keeps the buttons", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [approvalMsg("pending", "I need your approval.")] } }),
    "POST /canvas/approvals/req-1": () => ({ status: 403, body: { error: { code: "E_FORBIDDEN", message: "only the owner decides" } } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  host.querySelector(".assist-approve").click();
  await settle();
  assert.equal(calls.filter((c) => c.url === "/mission/api/assist/approval").length, 0);
  assert.ok(host.querySelector(".assist-approve"), "still pending, buttons stay");
  assert.match(host.textContent, /only the owner decides/);
});

// ---- a mission step that waits for the owner shows up in the chat by itself (live check 27 Nov) ----

const orderCard = (rows) => ({ msg_id: "order:m-1:1", mission_id: "m-1", from: "overlord", type: "approval", text: "1 confirmation", at: "2026-11-27T10:00:02Z", rows });
const row = (state, what = "sha256:abc") => ({ request_id: "req-9", node: "n_min", minion: "n_min", what, irreversible_class: "none", expires_at: "2026-11-27T10:02:02Z", state });

test("idle poll: an approval that arrives while the owner types nothing is drawn, Approve and Deny included", async () => {
  const { doc, host } = makeHost();
  let polled = 0;
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => {
      polled += 1;
      return { status: 200, body: { messages: polled > 1 ? [approvalMsg("pending", "I need your approval.")] : [] } };
    },
  });
  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 10, idlePollMs: 10 });
  await panel.ready;
  assert.equal(host.querySelector(".assist-approve"), null, "nothing yet");
  await settle(120);
  assert.ok(host.querySelector(".assist-approve"), "the approval appears without the owner typing");
  assert.ok(host.querySelector(".assist-deny"));
});

test("no idle poll option, no polling while idle (other screens keep their old behaviour)", async () => {
  const { doc, host } = makeHost();
  let polled = 0;
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ((polled += 1), { status: 200, body: { messages: [] } }) });
  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 10 });
  await panel.ready;
  await settle(80);
  assert.equal(polled, 1);
});

test("a minion step in the mission's order card is a chat approval: Approve goes to the canvas route with the minion node, then the row state follows", async () => {
  const { doc, host } = makeHost();
  let state = "pending";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/m-1/chat": () => ({ status: 200, body: [orderCard([row(state)])] }),
    "POST /canvas/approvals/req-9": (body) => ((state = body.decision === "approve" ? "approved" : "denied"), { status: 200, body: { ok: true } }),
  });
  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 10, idlePollMs: 10 });
  await panel.ready;
  await settle(60);
  const msg = host.querySelector(".assist-msg-approval");
  assert.ok(msg, "the order row is drawn as a chat approval");
  assert.doesNotMatch(msg.textContent, /sha256/, "a hash is not shown to the owner");
  host.querySelector(".assist-approve").dispatch("click");
  await settle(80);
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.url, "/canvas/approvals/req-9");
  assert.deepEqual(post.body, { decision: "approve", node: "n_min" });
  assert.equal(host.querySelector(".assist-approve"), null, "buttons gone after the decision");
  assert.match(host.querySelector(".assist-msg-approval").textContent, /Approved/);
  assert.equal(host.querySelectorAll(".assist-msg-approval").length, 1);
});

test("a request id the chat already lists (the pane controller's own notice) is not drawn twice from the order card", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({ status: 200, body: { messages: [{ ...approvalMsg("pending", "I need your approval."), approval: { ...approvalMsg("pending", "x").approval, request_id: "req-9" } }] } }),
    "GET /mission/api/m-1/chat": () => ({ status: 200, body: { messages: [orderCard([row("pending", "Click Agents")])] } }),
  });
  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 0 });
  await panel.ready;
  assert.equal(host.querySelectorAll(".assist-msg-approval").length, 1);
});

test("after Approve here, a poll that still reads the row as pending keeps it approved (no flicker back to buttons)", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/m-1/chat": () => ({ status: 200, body: [orderCard([row("pending")])] }), // the card lags: still pending
    "POST /canvas/approvals/req-9": () => ({ status: 200, body: { ok: true } }),
  });
  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 10, idlePollMs: 10 });
  await panel.ready;
  await settle(60);
  host.querySelector(".assist-approve").dispatch("click");
  await settle(100);
  assert.equal(host.querySelector(".assist-approve"), null, "buttons stay gone");
  assert.match(host.querySelector(".assist-msg-approval").textContent, /Approved/);
});

// ---- @ picks an agent (card t_1d2384f4) ----
const KANBAN = {
  "GET /mission/api/m-1/kanban": () => ({
    status: 200,
    body: { minions: [{ minion: "a1", online: true, current_task: "build" }, { minion: "a2", online: false }, { minion: "b1", online: true }] },
  }),
  "GET /mission/api/assist?screen=mission&mission_id=m-1": () => ({ status: 200, body: { messages: [] } }),
};
const tick = () => new Promise((r) => setTimeout(r, 0));

async function mountAt(extra = {}) {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({ ...KANBAN, ...extra });
  const panel = mountAssist(host, { screen: "mission", missionId: "m-1", fetch, doc });
  await panel.ready;
  return { host, calls, panel, input: host.querySelector(".assist-input") };
}

test("typing @ lists the kanban minions, a prefix filters, Enter inserts @id", async () => {
  const { host, calls, input } = await mountAt();
  input.value = "@";
  input.dispatch("input");
  await tick();
  const list = host.querySelector(".assist-mention-list");
  assert.equal(list.hidden, false);
  assert.equal(list.getAttribute("role"), "listbox");
  const opts = host.querySelectorAll(".assist-mention-option");
  assert.equal(opts.length, 3);
  assert.equal(opts[0].getAttribute("role"), "option");
  assert.match(opts[0].textContent, /a1.*build/);
  assert.match(opts[1].textContent, /a2.*idle/);

  input.value = "@a";
  input.dispatch("input");
  await tick();
  assert.equal(host.querySelectorAll(".assist-mention-option").length, 2);
  assert.equal(calls.filter((c) => c.url.endsWith("/kanban")).length, 1, "cached");

  input.dispatch("keydown", { key: "ArrowDown" });
  input.dispatch("keydown", { key: "Enter" });
  assert.equal(input.value, "@a2 ");
  assert.equal(list.hidden, true);
  assert.equal(calls.filter((c) => c.method === "POST").length, 0, "Enter picked, did not send");
});

test("Esc closes the list; a click on an option inserts it", async () => {
  const { host, input } = await mountAt();
  input.value = "hi @b";
  input.dispatch("input");
  await tick();
  input.dispatch("keydown", { key: "Escape" });
  assert.equal(host.querySelector(".assist-mention-list").hidden, true);
  input.dispatch("input");
  await tick();
  host.querySelector(".assist-mention-option").dispatch("click");
  assert.equal(input.value, "hi @b1 ");
});

test("@a1 text posts to the mission chat with to minion:a1, not /assist", async () => {
  const { host, calls, input } = await mountAt({
    "POST /mission/api/m-1/chat": () => ({ status: 200, body: {} }),
  });
  input.value = "@a1 do x";
  input.dispatch("keydown", { key: "Enter", shiftKey: false });
  await tick();
  await tick();
  const posts = calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "/mission/api/m-1/chat");
  assert.deepEqual(posts[0].body, { text: "do x", to: "minion:a1" });
  assert.match(host.textContent, /sent to @a1/);
  assert.equal(input.value, "");
});

test("a 409 from the chat route shows its message in the error line", async () => {
  const { host, input } = await mountAt({
    "POST /mission/api/m-1/chat": () => ({ status: 409, body: { error: { code: "E_CONFLICT", message: "minion:a2 has no running task" } } }),
  });
  input.value = "@a2 hello";
  input.dispatch("keydown", { key: "Enter", shiftKey: false });
  await tick();
  await tick();
  assert.match(host.querySelector(".assist-error").textContent, /has no running task/);
  assert.equal(input.value, "@a2 hello");
});

test("plain text and an unknown @name still go to /assist", async () => {
  const { calls, input } = await mountAt({
    "POST /mission/api/assist": () => ({ status: 200, body: { msg_id: "x", say: "ok" } }),
  });
  for (const t of ["hello", "@nobody hi"]) {
    input.value = t;
    input.dispatch("keydown", { key: "Enter", shiftKey: false });
    await tick();
    await tick();
  }
  const posts = calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 2);
  assert.ok(posts.every((p) => p.url === "/mission/api/assist"));
});

test("New chat posts /assist/new, clears chat, and mission switch reloads the new mission", async () => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (url.endsWith("/assist/new")) {
      return { ok: true, status: 200, json: async () => ({ session_id: `assist-${body.screen}-${body.mission_id}-new1` }) };
    }
    if (method === "GET") return { ok: true, status: 200, json: async () => ({ messages: [{ msg_id: "1", role: "agent", text: "old", at: "" }] }) };
    return { ok: true, status: 200, json: async () => ({ msg_id: "m1", say: "ok", patch: null }) };
  };
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 0 });
  await panel.ready;
  assert.equal(host.querySelectorAll(".assist-msg").length, 1);

  assert.equal(host.querySelector(".assist-new-chat"), null, "New chat button removed");
  host.querySelector(".assist-input").value = "/new";
  host.querySelector(".assist-form").dispatch("submit");
  await tick();
  await tick();
  const newPost = calls.find((c) => c.url === "/mission/api/assist/new");
  assert.deepEqual(newPost?.body, { screen: "operate", mission_id: "m-1" });
  assert.equal(panel.getSessionId(), "assist-operate-m-1-new1");
  assert.equal(host.querySelectorAll(".assist-msg").length, 0);

  await panel.setMission("m-2");
  assert.equal(panel.getSessionId(), "assist-operate-m-2");
  assert.ok(calls.some((c) => c.url === "/mission/api/assist?screen=operate&mission_id=m-2"));
});

test("New chat keeps messages and sets error when /assist/new returns 404", async () => {
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (url.endsWith("/assist/new")) {
      return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
    }
    if (method === "GET") return { ok: true, status: 200, json: async () => ({ messages: [{ msg_id: "1", role: "agent", text: "kept", at: "" }] }) };
    return { ok: true, status: 200, json: async () => ({ msg_id: "m1", say: "ok", patch: null }) };
  };
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  assert.equal(host.querySelectorAll(".assist-msg").length, 1);

  assert.equal(host.querySelector(".assist-new-chat"), null);

  await panel.newChat();
  assert.equal(host.querySelectorAll(".assist-msg").length, 1, "existing messages are not cleared");
  assert.match(host.querySelector(".assist-error")?.textContent ?? "", /not supported/i);
});

// R44: Agent Chat history is the same on every screen: a message sent on one screen shows on the others without a reload.
test("R44: two screens share the chat: a message sent on one appears on the other within a poll, once, in order", async () => {
  const server = [];
  const mk = () => {
    const { doc, host } = makeHost();
    const { fetch } = makeFakeFetch({
      "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({ status: 200, body: { messages: server.map((m) => ({ ...m })) } }),
      "POST /mission/api/assist": (b) => {
        server.push({ msg_id: "am_1o", role: "owner", text: b.text, at: "2026-11-28T10:00:00.000Z" }, { msg_id: "am_1", role: "agent", text: `done: ${b.text}`, at: "2026-11-28T10:00:01.000Z" });
        return { status: 200, body: { msg_id: "am_1", say: `done: ${b.text}`, patch: null } };
      },
    });
    const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 10, idlePollMs: 10 });
    return { host, panel, doc };
  };
  const a = mk();
  const b = mk();
  await a.panel.ready;
  await b.panel.ready;
  const lines = (s) => s.host.querySelectorAll(".assist-msg-text").map((n) => n.textContent);
  const input = a.host.querySelector(".assist-input");
  input.value = "open the wiki";
  a.host.querySelector(".assist-form").dispatch("submit");
  await settle(150);
  const la = lines(a);
  const lb = lines(b);
  assert.equal(la.filter((t) => t === "open the wiki").length, 1, "sender: its own line once");
  assert.equal(la.filter((t) => t.includes("done: open the wiki")).length, 1, "sender: the reply once");
  assert.equal(lb.filter((t) => t === "open the wiki").length, 1, "other screen: the owner line once");
  assert.equal(lb.filter((t) => t === "done: open the wiki").length, 1, "other screen: the reply once");
  assert.ok(lb.findIndex((t) => t.includes("done:")) > lb.findIndex((t) => t === "open the wiki"), "in order");
});

// ---- R45/R89: Talk to picker ----
// R89: one Talk to pull-down; set the value, fire change
const talkSel = (host) => host.querySelector(".at-select");
function chooseAgent(host, v) {
  const sel = talkSel(host);
  sel.value = v;
  sel.dispatch("change");
}
function chooseMachine(host, to) {
  chooseAgent(host, to);
}
const optText = (sel) => sel.all().filter((o) => o.tagName === "OPTION").map((o) => o.textContent);

const AGENTS = {
  "GET /mission/api/m-1/chat/agents": () => ({
    status: 200,
    body: {
      agents: [
        { to: "task:t1", name: "a1", machine: "minion", node: "a1", task_id: "t1", title: "check prices", state: "running", running: true },
        { to: "task:t3", name: "main machine", machine: "main", node: null, task_id: "t3", title: "read the docs", state: "running", running: true },
        { to: "task:t2", name: "b1", machine: "minion", node: "b1", task_id: "t2", title: "export", state: "ready", running: false },
      ],
    },
  }),
};

test("R59/R89: the Talk to pull-down lists the chat helper first and every task agent in a Task agents group with its state", async () => {
  const { host } = await mountAt(AGENTS);
  const opts = optText(talkSel(host));
  assert.equal(opts.length, 4);
  assert.match(opts[0], /Chat agent/);
  assert.match(opts[1], /a1.*running/);
  assert.match(opts[2], /main machine.*running/);
  assert.match(opts[3], /b1.*ready/);
  const grp = talkSel(host).querySelector("optgroup");
  assert.equal(grp.getAttribute("label"), "Task agents");
  assert.equal(grp.querySelectorAll("option").length, 3);
  assert.equal(talkSel(host).value, "helper");
});

test("no mission, no picker; an agents route that fails leaves the chat helper alone", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }) });
  await mountAssist(host, { screen: "operate", fetch, doc }).ready;
  assert.equal(host.querySelector(".assist-talk").hidden, true);
  const m = await mountAt();
  assert.equal(m.host.querySelectorAll(".assist-talk-chip").length, 0);
  assert.equal(optText(talkSel(m.host)).length, 1);
});

test("picking a task agent sends the message to it as an instruction, not to /assist; its replies show under its name", async () => {
  const { host, calls, input } = await mountAt({
    ...AGENTS,
    "POST /mission/api/m-1/chat": () => ({ status: 201, body: {} }),
    "GET /mission/api/m-1/chat": () => ({
      status: 200,
      body: [
        { msg_id: "r1", from: "minion:a1", type: "report", refs: { task_id: "t1" }, text: "found 3 prices" },
        { msg_id: "r2", from: "minion:b1", type: "report", refs: { task_id: "t2" }, text: "other task" },
        { msg_id: "r3", from: "human:cheng", type: "text", refs: { task_id: "t1" }, text: "my own" },
      ],
    }),
  });
  chooseAgent(host, "task:task:t3"); // main machine
  input.value = "read page 2";
  input.dispatch("keydown", { key: "Enter", shiftKey: false });
  await tick();
  await tick();
  const posts = calls.filter((c) => c.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "/mission/api/m-1/chat");
  assert.deepEqual(posts[0].body, { text: "read page 2", to: "task:t3" });
  assert.match(host.textContent, /sent to main machine/);

  chooseAgent(host, "task:task:t1"); // a1: replies of t1 only
  await tick();
  await tick();
  const froms = host.querySelectorAll(".assist-msg-from");
  assert.ok(froms.some((f) => f.querySelector(".nm")?.textContent === "a1"));
  assert.match(host.textContent, /found 3 prices/);
  assert.doesNotMatch(host.textContent, /other task|my own/);
});

test("a task that is not running answers plainly and offers to start it again", async () => {
  const { host, calls, input } = await mountAt({
    ...AGENTS,
    "POST /mission/api/m-1/chat": (body) =>
      body.resume
        ? { status: 201, body: {} }
        : { status: 409, body: { error: { code: "E_CONFLICT", message: 'b1 has no running task in mission m-1 (its task "export" is ready). Start it again to send this.' } } },
  });
  chooseAgent(host, "task:task:t2");
  input.value = "do it now";
  input.dispatch("keydown", { key: "Enter", shiftKey: false });
  await tick();
  await tick();
  assert.match(host.textContent, /has no running task/);
  const btn = host.querySelector(".assist-resume-btn");
  assert.ok(btn);
  btn.dispatch("click");
  await tick();
  await tick();
  const posts = calls.filter((c) => c.method === "POST");
  assert.deepEqual(posts[1].body, { text: "do it now", to: "task:t2", resume: true });
  assert.match(host.textContent, /started again and sent to b1/);
  assert.equal(host.querySelector(".assist-resume").hidden, true);
});

test("@name still works while a task agent is picked", async () => {
  const { calls, host, input } = await mountAt({ ...AGENTS, "POST /mission/api/m-1/chat": () => ({ status: 201, body: {} }) });
  chooseAgent(host, "task:task:t2");
  input.value = "@a1 hello";
  input.dispatch("keydown", { key: "Enter", shiftKey: false });
  await tick();
  await tick();
  assert.deepEqual(calls.filter((c) => c.method === "POST")[0].body, { text: "hello", to: "minion:a1" });
});

test("R45/R57 minion page: no mission passed, Talk to is the one selected helper pill even when this machine has tasks", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/minion/agents": () => ({
      status: 200,
      body: { agents: [
        { to: "task:t1", name: "this machine", machine: "minion", node: null, task_id: "t1", title: "check prices", state: "running", running: true },
        { to: "task:t2", name: "this machine", machine: "minion", node: null, task_id: "t2", title: "export", state: "queued", running: false },
      ] },
    }),
    "POST /mission/api/minion/steer": () => ({ status: 200, body: { ok: true } }),
  });
  await mountAssist(host, { screen: "operate", fetch, doc }).ready;
  // R57 / R58 section 5: even with task agents the minion page's Talk to is the one selected helper pill
  const chips = host.querySelectorAll(".assist-talk-chip");
  assert.equal(chips.length, 1);
  assert.equal(chips[0].textContent.trim(), "Chat agent ✓");
  assert.equal(host.querySelectorAll("select").length, 0);
  assert.equal(host.querySelector(".assist-talk").hidden, false);
});

test("D21: a mission without task agents says so under the picker; with agents (incl. review/done, not running) the line is gone", async () => {
  const empty = await mountAt({ "GET /mission/api/m-1/chat/agents": () => ({ status: 200, body: { agents: [] } }) });
  assert.equal(optText(talkSel(empty.host)).length, 1);
  const hint = empty.host.querySelector(".assist-talk-hint");
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, "No task agents yet - they appear when the mission's tasks start");
  const full = await mountAt({
    "GET /mission/api/m-1/chat/agents": () => ({
      status: 200,
      body: { agents: [
        { to: "task:t6", name: "main machine", machine: "main", node: null, task_id: "t6", title: "review me", state: "review", running: false },
        { to: "task:t7", name: "b1", machine: "minion", node: "b1", task_id: "t7", title: "finished", state: "done", running: false },
      ] },
    }),
  });
  const opts = optText(talkSel(full.host));
  assert.equal(opts.length, 3);
  assert.match(opts[1], /main machine.*review/);
  assert.match(opts[2], /b1.*done/);
  assert.equal(full.host.querySelector(".assist-talk-hint").hidden, true);
});

// D24: real wiring: createAssist + handleAssist on a real HTTP server, two panels, a reply held back.
test("D24: a message sent on one screen shows on the other screen before the agent replies, with a working line, and is not doubled", async () => {
  const http = await import("node:http");
  const { createAssist } = await import("../src/assist/assist.ts");
  const { handleAssist } = await import("../src/assist/api.ts");
  let release;
  const gate = new Promise((r) => (release = r));
  const assist = createAssist({
    runTurn: async () => {
      await gate;
      return JSON.stringify({ say: "All good.", patch: null });
    },
    agentName: () => "",
  });
  const server = http.createServer((req, res) => {
    void handleAssist(req, res, { assist, owner: () => "owner" }).then((h) => {
      if (!h) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const realFetch = (url, init) => fetch(origin + url, init);
  try {
    const a = makeHost();
    const b = makeHost();
    const pa = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: realFetch, doc: a.doc, pollMs: 50, idlePollMs: 50 });
    const pb = mountAssist(b.host, { screen: "operate", missionId: "m-1", fetch: realFetch, doc: b.doc, pollMs: 50, idlePollMs: 50 });
    await Promise.all([pa.ready, pb.ready]);
    a.host.querySelector(".assist-input").value = "status please";
    a.host.querySelector(".assist-form").dispatch("submit");
    const t0 = Date.now();
    while (!/status please/.test(b.host.textContent) && Date.now() - t0 < 2000) await settle(50);
    assert.match(b.host.textContent, /status please/, "the owner line shows on the other screen within 2 s, reply still held");
    assert.ok(Date.now() - t0 < 2000);
    assert.ok(b.host.querySelector(".assist-thinking"), "the other screen shows a working line");
    release();
    const t1 = Date.now();
    while ((!/All good\./.test(a.host.textContent) || !/All good\./.test(b.host.textContent)) && Date.now() - t1 < 3000) await settle(50);
    await settle(150);
    assert.match(b.host.textContent, /All good\./);
    assert.match(a.host.textContent, /All good\./);
    assert.equal(b.host.querySelector(".assist-thinking"), null, "working line gone once the reply landed");
    for (const h of [a, b]) assert.equal((h.host.textContent.match(/status please/g) ?? []).length, 1, "no duplicate owner line");
  } finally {
    release();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test("R54: New chat posts confirmation with real agent + model and a second panel on the same history sees it", async () => {
  const os = await import("node:os");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const http = await import("node:http");
  const { createAssist, handleAssist } = await import("../src/assist/index.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-r54-panel-"));
  const cfg = path.join(dir, "cfg");
  const state = path.join(dir, "state");
  fs.mkdirSync(path.join(cfg, "agents"), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(cfg, "agents", "overlord-assist.toml"), 'persona = "a"\nmodel = "anthropic/claude-sonnet-4"\n');
  fs.writeFileSync(path.join(state, "welcome.json"), JSON.stringify({ name: "Nova" }));
  const assist = createAssist({ configDir: cfg, stateDir: state, machineName: () => "ryzen-box", runTurn: async () => JSON.stringify({ say: "hi", patch: null }) });
  const server = http.createServer((req, res) => {
    void handleAssist(req, res, { assist, owner: () => "human:owner" }).then((h) => {
      if (!h) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const realFetch = (url, init) => fetch(origin + url, init);
  try {
    const a = makeHost();
    const b = makeHost();
    const pa = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: realFetch, doc: a.doc, pollMs: 50, idlePollMs: 50 });
    const pb = mountAssist(b.host, { screen: "operate", missionId: "m-1", fetch: realFetch, doc: b.doc, pollMs: 50, idlePollMs: 50 });
    await Promise.all([pa.ready, pb.ready]);
    a.host.querySelector(".assist-input").value = "/new";
    a.host.querySelector(".assist-form").dispatch("submit");
    const t0 = Date.now();
    const want = /New chat started - earlier messages are forgotten\. Talking to Nova on ryzen-box, model anthropic\/claude-sonnet-4\./;
    while ((!want.test(a.host.textContent) || !want.test(b.host.textContent)) && Date.now() - t0 < 2000) await settle(50);
    assert.match(a.host.textContent, want, "first panel renders the confirmation line");
    assert.match(b.host.textContent, want, "second panel on the same history sees the confirmation line");
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- R49 + R55: machine agents and the Mission agent ----
const TALK = {
  "GET /mission/api/assist/talk?mission_id=m-1": () => ({
    status: 200,
    body: {
      targets: [
        { to: "mission", name: "Mission agent", kind: "mission", recommended: true },
        { to: "machine:effibit01", name: "effibit01 agent", kind: "machine", node: "effibit01", online: true },
      ],
    },
  }),
};

test("R49/R55/R89: the Talk to pull-down lists the helper, Mission agent (recommended) and machines", async () => {
  const { host } = await mountAt({ ...AGENTS, ...TALK });
  const t = optText(talkSel(host));
  assert.match(t[0], /Chat agent/);
  assert.match(t[1], /Mission agent \(recommended\)/);
  assert.ok(t.some((o) => /effibit01/.test(o)));
});

test("R49: picking a machine's agent posts to /assist with `to`, and so does '@effibit01 text'", async () => {
  const { host, calls, input } = await mountAt({
    ...AGENTS,
    ...TALK,
    "POST /mission/api/assist": (b) => ({ status: 200, body: { msg_id: "am_9", say: `effibit01: ${b.text}`, patch: null } }),
  });
  chooseMachine(host, "machine:effibit01");
  input.value = "status?";
  host.querySelector(".assist-form").dispatch("submit");
  await settle(80);
  chooseAgent(host, "helper");
  input.value = "@effibit01 and now?";
  host.querySelector(".assist-form").dispatch("submit");
  await settle(80);
  const posts = calls.filter((c) => c.method === "POST" && c.url.endsWith("/mission/api/assist")).map((c) => c.body);
  assert.deepEqual(posts.map((p) => [p.to, p.text]), [["machine:effibit01", "status?"], ["machine:effibit01", "and now?"]]);
  assert.ok(!calls.some((c) => c.method === "POST" && c.url.endsWith("/m-1/chat")), "not a task steer");
});

test("R55: the Mission agent chip sends `to: mission`", async () => {
  const { host, calls, input } = await mountAt({ ...AGENTS, ...TALK, "POST /mission/api/assist": () => ({ status: 200, body: { msg_id: "am_8", say: "Trellis: on track", patch: null } }) });
  chooseAgent(host, "mission");
  input.value = "how is it going?";
  host.querySelector(".assist-form").dispatch("submit");
  await settle(80);
  const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/mission/api/assist"));
  assert.equal(post.body.to, "mission");
});

// ---- R57: Agent Chat "Talk to" redesign ----
const RAW = "n_zdccf6cctgfx3lto5fz4dih5q";
const R57_TALK = (offline = []) => ({
  "GET /mission/api/assist/talk?mission_id=m-1": () => ({
    status: 200,
    body: {
      targets: [
        { to: "mission", name: "Mission agent", kind: "mission", recommended: true },
        { to: `machine:${RAW}`, name: `${RAW} agent`, kind: "machine", node: RAW, online: true, label: "Ryzen desktop", job: "running “Track SQ321”" },
        { to: "machine:n_u2u7650000000", name: "n_u2u7650000000 agent", kind: "machine", node: "n_u2u7650000000", online: true },
      ],
      offline,
    },
  }),
});

test("R89: one Talk to pull-down replaces Agent+Machine; friendly names, never a raw n_ id in option text", async () => {
  const { host } = await mountAt({ ...AGENTS, ...R57_TALK() });
  assert.equal(host.querySelectorAll("select").length, 1);
  assert.equal(host.querySelectorAll(".at-opt").length, 0);
  assert.equal(host.querySelectorAll(".at-group").length, 0);
  assert.deepEqual(host.querySelectorAll(".at-field-label").map((l) => l.textContent), ["Talk to"]);
  const all = optText(talkSel(host));
  for (const t of all) assert.doesNotMatch(t, /n_[a-z0-9]{8,}/);
  assert.ok(all.some((t) => /Ryzen desktop/.test(t)));
  assert.ok(all.some((t) => /Machine \(unnamed\)/.test(t)));
  const row = talkSel(host).all().find((o) => o.value === `machine:${RAW}`);
  assert.equal(row.getAttribute("title"), RAW);
});

test("R89: picking a machine or helper updates placeholder and selection", async () => {
  const { host, input } = await mountAt({ ...AGENTS, ...R57_TALK() });
  assert.equal(talkSel(host).disabled, false);
  talkSel(host).value = `machine:${RAW}`;
  talkSel(host).dispatch("change");
  assert.equal(input.placeholder, "Message Ryzen desktop…");
  assert.equal(talkSel(host).value, `machine:${RAW}`);
  chooseAgent(host, "helper");
  assert.equal(talkSel(host).value, "helper");
  assert.equal(input.placeholder, "Ask how to fill this in…");
});

test("R59 fix: a redraw that changes nothing keeps the same pull-down elements (an open list stays open)", async () => {
  const { host, panel } = await mountAt({ ...AGENTS, ...R57_TALK() });
  const before = talkSel(host);
  await panel.refresh?.();
  assert.equal(talkSel(host), before);
});

test("R59 fix: the pull-downs use the dark theme colours, not transparent text on a white list", () => {
  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  const rule = css.slice(css.indexOf(".at-select {"), css.indexOf("}", css.indexOf(".at-select {")));
  assert.match(rule, /background: var\(--card-2\)/);
  assert.match(rule, /color: var\(--text\)/);
  assert.match(rule, /color-scheme: dark/);
  assert.match(css, /\.at-select option,\s*\.at-select optgroup \{[^}]*background: var\(--card-2\)/);
});

test("R57: Agent Chat has exactly one heading on the Team page mount", async () => {
  const { host } = await mountAt({ ...AGENTS, ...R57_TALK() });
  const heads = host.querySelectorAll("h3").filter((h) => /Agent Chat/.test(h.textContent));
  assert.equal(heads.length, 1);
  const html = readFileSync(new URL("./team.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /<h3>\s*Agent Chat/);
  assert.match(html, /id="assist-slot"/);
});

test("R59/R89: an offline machine is listed as '<agent> (<machine>) - offline', disabled, and cannot be selected", async () => {
  const off = [{ to: "machine:old-box", name: "old-box agent", kind: "machine", node: "old-box", online: false, label: "Old box" }];
  const { host, input } = await mountAt({ ...AGENTS, ...R57_TALK(off) });
  const row = talkSel(host).all().find((o) => o.value === "machine:old-box");
  assert.equal(row.disabled, true);
  assert.equal(row.textContent, "Chat agent (Old box) - offline");
  talkSel(host).value = "machine:old-box";
  talkSel(host).dispatch("change");
  assert.match(input.placeholder, /Ask how to fill this in…/);
});

test("R57: a selected machine that drops offline shows the banner with a Switch to helper link", async () => {
  let up = true;
  const talk = () => ({
    status: 200,
    body: {
      targets: [{ to: `machine:${RAW}`, name: `${RAW} agent`, kind: "machine", node: RAW, online: true, label: "Ryzen desktop" }],
      offline: [],
    },
  });
  const down = () => ({ status: 200, body: { targets: [], offline: [{ to: `machine:${RAW}`, name: `${RAW} agent`, kind: "machine", node: RAW, online: false, label: "Ryzen desktop" }] } });
  const { host, input } = await mountAt({ ...AGENTS, "GET /mission/api/assist/talk?mission_id=m-1": () => (up ? talk() : down()) });
  chooseMachine(host, `machine:${RAW}`);
  assert.equal(input.placeholder, "Message Ryzen desktop…");
  assert.equal(host.querySelector(".at-banner"), null);
  up = false;
  host.querySelector(".assist-form"); // keep the panel alive
  chooseMachine(host, `machine:${RAW}`); // re-pick triggers a poll + reload
  await settle(80);
  const banner = host.querySelector(".at-banner");
  assert.ok(banner, "banner shown");
  assert.match(banner.textContent, /Ryzen desktop went offline — messages can't reach it; its replies stop until it's back\./);
  assert.doesNotMatch(banner.textContent, /n_z/);
  banner.querySelector(".at-switch").dispatch("click");
  await settle(20);
  assert.equal(host.querySelector(".at-banner"), null);
  assert.equal(input.placeholder, "Ask how to fill this in…");
});

test("R57: a machine's reply carries its friendly name and time in the from-line; owner bubbles do not", async () => {
  const { host, input } = await mountAt({
    ...AGENTS,
    ...R57_TALK(),
    "POST /mission/api/assist": () => ({ status: 200, body: { msg_id: "am_1", say: `Ryzen desktop: all quiet (${RAW})`, patch: null } }),
  });
  chooseMachine(host, `machine:${RAW}`);
  input.value = "status?";
  host.querySelector(".assist-form").dispatch("submit");
  await settle(80);
  const from = host.querySelectorAll(".assist-msg-from").pop();
  assert.equal(from.querySelector(".nm").textContent, "Ryzen desktop");
  assert.match(from.querySelector(".t").textContent, /^\d{2}:\d{2}$/);
  assert.doesNotMatch(host.querySelector(".assist-log").textContent, /n_z/);
  assert.equal(host.querySelector(".assist-msg-owner").querySelector(".assist-msg-from"), null);
});

test("R57: @ offers friendly machine names, inserts a name handle and sends to that machine", async () => {
  const posts = [];
  const { host, input } = await mountAt({
    ...AGENTS,
    ...R57_TALK(),
    "POST /mission/api/assist": (init) => (posts.push(init), { status: 200, body: { msg_id: "am_2", say: "ok", patch: null } }),
  });
  input.value = "@";
  input.dispatch("input");
  await tick();
  const opts = host.querySelectorAll(".assist-mention-option").map((o) => o.textContent);
  assert.ok(opts.some((o) => /Ryzen desktop/.test(o)));
  assert.ok(!opts.some((o) => /n_[a-z0-9]{8,}/.test(o)));
  assert.equal(host.querySelector(".assist-mention-hint").textContent, "Say: new mission · open notepad on effibit01 · show the plan · stop");
  input.value = "@ry";
  input.dispatch("input");
  await tick();
  input.dispatch("keydown", { key: "Enter" });
  assert.match(input.value, /^@ryzen-desktop /);
  input.value = "@ryzen-desktop how are you";
  host.querySelector(".assist-form").dispatch("submit");
  await settle(80);
  assert.equal(posts.length, 1);
});

test("R57: the minion page (operate, no mission) shows one selected pill 'Chat agent ✓'", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/assist/talk": () => ({ status: 404, body: {} }),
    "GET /mission/api/minion/agents": () => ({ status: 200, body: { agents: [] } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc });
  await panel.ready;
  const pills = host.querySelectorAll(".at-opt");
  assert.equal(pills.length, 1);
  assert.equal(pills[0].textContent, "Chat agent ✓");
  assert.equal(host.querySelectorAll("select").length, 0);
});

test("R57/R58: placeholders follow the recipient; Send is disabled while the input is empty", async () => {
  const { host, input } = await mountAt({ ...AGENTS, ...R57_TALK() });
  const send = host.querySelector(".assist-send");
  assert.equal(send.disabled, true);
  input.value = "hello";
  input.dispatch("input");
  assert.equal(send.disabled, false);
  input.value = "   ";
  input.dispatch("input");
  assert.equal(send.disabled, true);
  chooseMachine(host, `machine:${RAW}`);
  assert.equal(input.placeholder, "Message Ryzen desktop…");
  chooseAgent(host, "helper");
  assert.equal(input.placeholder, "Ask how to fill this in…");
});

test("R57: the CSS keeps ember tokens, the small Send button scale and the new picker classes", () => {
  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  for (const c of [".at-talk", ".at-select", ".at-field", ".at-opt.sel", ".at-banner", ".at-row", ".at-msg .t"]) assert.ok(css.includes(c), c);
  assert.match(css, /\.assist-send\s*\{[^}]*min-height:\s*30px/);
  assert.match(css, /\.at-select\s*\{[^}]*height:\s*30px/);
  assert.doesNotMatch(css, /\.at-group|\.at-opt\.dim/);
  assert.match(css, /\.assist-send:not\(:disabled\)\s*\{[^}]*var\(--grad-btn\)/);
});

test("R61: Agent Chat CSS sets Arial on .assist-panel, font-family inherit on form controls, and keeps monospace for code", () => {
  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  assert.match(css, /\.assist-panel\s*\{[^}]*font-family:\s*Arial,\s*"Helvetica Neue",\s*Helvetica,\s*sans-serif/);
  const controlsMatch = css.match(/\.assist-panel\s+input[\s\S]*?\{[^}]*font-family:\s*inherit[^}]*\}/);
  assert.ok(controlsMatch, "expected .assist-panel form controls rule with font-family: inherit");
  for (const tag of ["input", "textarea", "select", "button", "option", "optgroup"]) {
    assert.match(controlsMatch[0], new RegExp(`\\.assist-panel\\s+${tag}\\b`), `expected .assist-panel ${tag} in controls rule`);
  }
  assert.match(css, /\.assist-mention-hint\s+code\s*\{[^}]*font-family:\s*ui-monospace,\s*monospace/);
});

// ---- R62: the owner's chosen agent survives sends, polls and target-list refreshes ----
test("R62: a picked machine stays picked over 3 sends, with polls where the talk list is empty or fails", async () => {
  let mode = "ok";
  const talk = () => {
    if (mode === "fail") return { status: 500, body: {} };
    if (mode === "empty") return { status: 200, body: { targets: [], offline: [] } };
    return { status: 200, body: R57_TALK()["GET /mission/api/assist/talk?mission_id=m-1"]().body };
  };
  const posts = [];
  const { host, input, panel } = await mountAt({
    ...AGENTS,
    "GET /mission/api/assist/talk?mission_id=m-1": talk,
    "POST /mission/api/assist": (b) => (posts.push(b), { status: 200, body: { msg_id: `am_${posts.length}`, say: "ok", patch: null } }),
  });
  chooseMachine(host, `machine:${RAW}`);
  for (const m of ["ok", "empty", "fail"]) {
    mode = m;
    input.value = `msg ${m}`;
    host.querySelector(".assist-form").dispatch("submit");
    await settle(120);
    await panel.refresh();
    assert.equal(panel.getTalkTo(), `machine:${RAW}`, `still the machine after ${m} poll`);
    assert.equal(talkSel(host).value, `machine:${RAW}`);
  }
  assert.equal(posts.length, 3);
  assert.ok(posts.every((p) => p.to === `machine:${RAW}`), "every send went to the machine");
});

test("R62: a mission agent that vanishes from the list stays chosen; New chat and a mission change drop it", async () => {
  let mode = "ok";
  const { host, panel } = await mountAt({
    ...AGENTS,
    "GET /mission/api/assist/talk?mission_id=m-1": () => (mode === "ok" ? R57_TALK()["GET /mission/api/assist/talk?mission_id=m-1"]() : { status: 200, body: { targets: [], offline: [] } }),
  });
  chooseAgent(host, "mission");
  assert.equal(panel.getTalkTo(), "mission");
  mode = "empty";
  await panel.refresh();
  await settle(80);
  assert.equal(panel.getTalkTo(), "mission", "kept");
  await panel.setMission("m-2");
  assert.equal(panel.getTalkTo(), null, "mission change drops it");
});

test("R62: New chat drops the chosen agent back to the chat helper", async () => {
  const { host, panel } = await mountAt({ ...AGENTS, ...R57_TALK(), "POST /mission/api/assist/new": () => ({ status: 200, body: { session_id: "s-new" } }) });
  chooseMachine(host, `machine:${RAW}`);
  assert.equal(panel.getTalkTo(), `machine:${RAW}`);
  await panel.newChat();
  assert.equal(panel.getTalkTo(), null, "New chat drops it");
});

test("R62: the machine choice stays when the machine is missing from both lists, and the offline banner shows", async () => {
  let gone = false;
  const { host, panel } = await mountAt({
    ...AGENTS,
    "GET /mission/api/assist/talk?mission_id=m-1": () => (gone ? { status: 200, body: { targets: [], offline: [] } } : R57_TALK()["GET /mission/api/assist/talk?mission_id=m-1"]()),
  });
  chooseMachine(host, `machine:${RAW}`);
  gone = true;
  await panel.refresh();
  await settle(150);
  assert.equal(panel.getTalkTo(), `machine:${RAW}`);
  assert.ok(host.querySelector(".at-banner"), "banner shown");
});

// ---- R67b: Agent Chat look + leftovers ----
test("R67b: the hint line separates each example phrase with ·", async () => {
  const { host } = await mountAt({ ...AGENTS, ...R57_TALK() });
  const hint = host.querySelector(".assist-mention-hint");
  assert.equal(hint.textContent, "Say: new mission · open notepad on effibit01 · show the plan · stop");
  assert.ok(hint.textContent.includes(" · "));
});

test("R67b: new tokens with fallbacks, AA text colours, input well, talk row padding, tooltips", async () => {
  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  assert.match(css, /background: var\(--surface-2, var\(--card-2\)\)/);
  assert.match(css, /background: var\(--inset, var\(--bg-2\)\)/);
  assert.doesNotMatch(css, /var\(--faint/, "no faint text colour");
  assert.match(css, /\.assist-talk,\s*\.at-talk \{[^}]*padding: 8px 14px/);
  const { host } = await mountAt({ ...AGENTS, ...R57_TALK() });
  for (const b of host.querySelectorAll("button")) assert.ok(b.getAttribute("title") || b.getAttribute("aria-label") || b.textContent.trim(), "button has a name");
  assert.equal(host.querySelector(".assist-send").getAttribute("title"), "Send message (Enter)");
});

test("R62: when the talk list comes back empty the pull-downs still show the chosen machine", async () => {
  let gone = false;
  const { host, panel } = await mountAt({
    ...AGENTS,
    "GET /mission/api/assist/talk?mission_id=m-1": () => (gone ? { status: 200, body: { targets: [], offline: [] } } : R57_TALK()["GET /mission/api/assist/talk?mission_id=m-1"]()),
  });
  chooseMachine(host, `machine:${RAW}`);
  gone = true;
  await panel.refresh();
  await settle(150);
  assert.equal(talkSel(host).value, `machine:${RAW}`);
});

// ---- R78 (v0.11.1): an open judgement is pinned at the top of the chat while the mission waits for the owner ----
import { MSG_TYPES, messageActions, renderChatMessages } from "./chat.mjs";

const WAIT_TEXT = "Waiting for you: check the goals and press Complete.";

test("R78: Agent Chat pins the waiting judgement above the log, with no Complete button of its own", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({ status: 200, body: { messages: [{ msg_id: "1", role: "agent", text: "hello", at: "2026-11-30T10:00:00Z" }] } }) });
  let opened = 0;
  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, onOpenGoalCheck: () => { opened++; } });
  await panel.ready;
  assert.equal(host.querySelector(".assist-pin").hidden, true);
  panel.setJudgement({ waiting_for_owner: true, state: "judging", rows: [{ criterion: 1, text: "x", verdict: "unmet" }] });
  const pin = host.querySelector(".assist-pin");
  assert.equal(pin.hidden, false);
  assert.match(pin.textContent, new RegExp(WAIT_TEXT.replace(/[.]/g, "\\.")));
  assert.equal(pin.querySelectorAll("button").filter((b) => /^Complete$/.test(b.textContent)).length, 0, "the only Complete button is beside the mission picker");
  // the pin sits above the log, outside the scrolling list
  const kids = host.children;
  assert.ok(kids.indexOf(pin) < kids.indexOf(host.querySelector(".assist-log")));
  pin.querySelector("button").click();
  assert.equal(opened, 1);
  panel.setJudgement({ waiting_for_owner: false, state: "done" });
  assert.equal(host.querySelector(".assist-pin").hidden, true);
  panel.setJudgement(null);
  assert.equal(host.querySelector(".assist-pin").hidden, true);
});

test("R78: chat.mjs pins the open judgement first while the mission is judging; no Confirm or Override when told so", () => {
  const doc = new FakeDocument();
  const feed = doc.createElement("div");
  const msgs = [
    { msg_id: "j1", from: "overlord", type: "judgement", text: "2 goals checked", actions: [], at: "2026-11-30T10:00:00Z" },
    ...Array.from({ length: 5 }, (_, i) => ({ msg_id: `t${i}`, from: "overlord", type: "text", text: `line ${i}`, actions: [] })),
  ];
  renderChatMessages(feed, msgs, { doc, missionState: "judging", judgementButtons: false });
  const cards = feed.querySelectorAll(".chat-msg");
  assert.equal(cards[0].dataset.type, "judgement", "pinned at the top, not message 45 of 51");
  assert.match(cards[0].className, /chat-pinned/);
  assert.match(cards[0].textContent, new RegExp(WAIT_TEXT.replace(/[.]/g, "\\.")));
  assert.equal(cards[0].querySelectorAll("button").length, 0);
  assert.equal(cards.length, 6);
  // a finished mission pins nothing
  renderChatMessages(feed, msgs, { doc, missionState: "done", judgementButtons: false });
  assert.doesNotMatch(feed.querySelectorAll(".chat-msg")[0].className, /chat-pinned/);
  // the old page keeps its Confirm and Override unless the caller turns them off
  assert.deepEqual(messageActions(msgs[0], "judging").map((a) => a.action), ["confirm", "override"]);
  assert.ok(MSG_TYPES.includes("judgement"));
});

// ---- R80 (v0.11.1): approvals are Agent Chat messages with Approve / Deny inside ----

const hhmm = (iso) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const runMsg = (over = {}, text = "I need your approval to do this: open the price list. It waits until you answer.") => ({
  msg_id: "ap-run:1",
  role: "agent",
  text,
  at: "2026-11-30T10:00:00Z",
  approval: { request_id: "run:1", state: "pending", label: "", summary: "open the price list", kind: "run", wait_s: 0, deadline: 0, ...over },
});

test("R80 Approve and Deny sit inside the approval message itself (no overlay, no separate row)", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [runMsg()] } }) });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  const msg = host.querySelector(".assist-msg-approval");
  assert.ok(msg, "the approval is a chat message");
  assert.match(msg.querySelector(".assist-msg-text").textContent, /open the price list/);
  assert.deepEqual(msg.querySelectorAll("button").map((b) => b.textContent), ["Approve", "Deny"], "both buttons are inside the message");
  assert.equal(host.querySelectorAll(".assist-approve").length, 1);
  assert.equal(msg.dataset.approval, "pending");
});

test("R80 a run approval is decided through the node route only, and the message then shows the choice, who and when", async () => {
  const { doc, host } = makeHost();
  let server = runMsg();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [server] } }),
    "POST /mission/api/assist/approval": (body) => {
      const decided_at = "2026-11-30T10:05:00Z";
      server = runMsg({ state: "approved", decided_by: "sam", decided_at }, "Approved: open the price list.");
      return { status: 200, body: { request_id: body.request_id, state: "approved", decided_by: "sam", decided_at } };
    },
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  host.querySelector(".assist-approve").click();
  await settle();
  assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => [c.url, c.body]), [["/mission/api/assist/approval", { request_id: "run:1", decision: "approve" }]], "run:<n> is not a core approval: no canvas route");
  const msg = host.querySelector(".assist-msg-approval");
  assert.equal(host.querySelector(".assist-approve"), null, "the buttons are gone");
  assert.equal(msg.dataset.approval, "approved");
  assert.match(msg.textContent, /Approved/);
  assert.match(msg.querySelector(".assist-approval-note").textContent, new RegExp(`Approved by sam at ${hhmm("2026-11-30T10:05:00Z")}`));
  assert.equal(host.querySelectorAll(".assist-msg-approval").length, 1, "one message, no separate line");
});

test("R80 right after the click the message already says Denied by you with the time, before the server answers again", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [runMsg()] } }),
    "POST /mission/api/assist/approval": (body) => ({ status: 200, body: { request_id: body.request_id, state: "denied" } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  host.querySelector(".assist-deny").click();
  await settle();
  const msg = host.querySelector(".assist-msg-approval");
  assert.match(msg.querySelector(".assist-msg-text").textContent, /^Denied: open the price list/);
  assert.match(msg.querySelector(".assist-approval-note").textContent, /^Denied by you at \d\d:\d\d$/);
});

test("R80 a decided message from the server shows who and when", async () => {
  const { doc, host } = makeHost();
  const m = runMsg({ state: "denied", decided_by: "alex", decided_at: "2026-11-30T11:20:00Z", kind: "learn_api" }, "Denied: open the price list. I did not run it.");
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [m] } }) });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  assert.equal(host.querySelector(".assist-approve"), null);
  assert.equal(host.querySelector(".assist-approval-note").textContent, `Denied by alex at ${hhmm("2026-11-30T11:20:00Z")}`);
});

test("R80 an expired request says so in the same message, with no buttons and no separate line", async () => {
  const { doc, host } = makeHost();
  const m = { ...approvalMsg("expired", "The approval expired before it was used, so I did not run: Clicked link."), msg_id: "ap-req-x" };
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [m] } }) });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  assert.equal(host.querySelector(".assist-approve"), null);
  assert.match(host.querySelector(".assist-msg-approval").querySelector(".assist-msg-text").textContent, /expired before it was used/);
  assert.doesNotMatch(host.textContent, /Timed out/);
  assert.equal(host.querySelectorAll(".assist-msg-approval").length, 1);
  assert.equal(host.querySelectorAll(".assist-msg").length, 1);
});

test("R113k a request whose 15 minutes ran out while the page was open says so in the same message and has no buttons", async () => {
  const { doc, host } = makeHost();
  const past = new Date(Date.now() - 60_000).toISOString();
  const m = { ...approvalMsg("pending", "I need your approval to do this: Clicked link. I will wait 2 minutes."), msg_id: "ap-req-late" };
  m.approval = { ...m.approval, expires_at: past };
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [m] } }) });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  const msg = host.querySelector(".assist-msg-approval");
  assert.match(msg.querySelector(".assist-approval-note").textContent, /ran out of time/i);
  assert.equal(msg.querySelector(".assist-approve"), null, "nothing can be approved after it ran out of time");
  assert.equal(host.querySelectorAll(".assist-msg").length, 1);
});

test("R113k a request still inside its time shows how long is left", async () => {
  const { doc, host } = makeHost();
  const m = approvalMsg("pending", "I need your approval to do this.");
  m.approval = { ...m.approval, expires_at: new Date(Date.now() + 5 * 60_000 - 1000).toISOString() };
  const { fetch } = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [m] } }) });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  assert.match(host.querySelector(".assist-approval-note").textContent, /Runs out of time in 5 minutes/);
  assert.ok(host.querySelector(".assist-approve"));
});

test("R80 a terminal command approval is a chat message with the same inline buttons", async () => {
  const { doc, host } = makeHost();
  const m = { msg_id: "ap-term-1", role: "agent", text: "I need your approval to do this: Run in the terminal: ls. I will wait 120 s.", at: "2026-11-30T10:00:00Z", approval: { request_id: "term-1", state: "pending", label: "", summary: "Run in the terminal: ls", kind: "terminal", wait_s: 120, deadline: 0 } };
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [m] } }),
    "POST /canvas/approvals/term-1": () => ({ status: 200, body: { ok: true } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  const msg = host.querySelector(".assist-msg-approval");
  assert.deepEqual(msg.querySelectorAll("button").map((b) => b.textContent), ["Approve", "Deny"]);
  host.querySelector(".assist-approve").click();
  await settle();
  assert.equal(calls.find((c) => c.method === "POST").url, "/canvas/approvals/term-1", "terminal approvals are core approvals: the canvas route first");
});

function makeFakeVoiceHarness(voices = [{ lang: "en-US", name: "English", default: true }, { lang: "zh-CN", name: "Chinese" }]) {
  const spoken = [];
  let cancelled = 0;
  const speechSynthesis = {
    getVoices: () => voices,
    speak: (u) => {
      spoken.push(u);
    },
    cancel: () => {
      cancelled += 1;
    },
  };
  class FakeUtterance {
    constructor(text) {
      this.text = text;
      this.lang = "";
      this.voice = null;
      this.onend = null;
      this.onerror = null;
    }
  }
  const voiceInstances = [];
  const createVoice = (vOpts) => {
    const inst = {
      opts: vOpts,
      started: false,
      stopped: false,
      muted: false,
      sayCalls: [],
      interrupted: 0,
      state: "off",
      start: async () => {
        inst.started = true;
        inst.state = "listening";
        vOpts.onState?.("listening");
      },
      stop: () => {
        inst.stopped = true;
        inst.state = "off";
        vOpts.onState?.("off");
      },
      mute: (on) => {
        inst.muted = Boolean(on);
        inst.state = inst.muted ? "muted" : "listening";
        vOpts.onState?.(inst.state);
      },
      say: (...args) => {
        inst.sayCalls.push(args);
        return [];
      },
      interrupt: () => {
        inst.interrupted += 1;
      },
      emitTranscript: (text, lang = "en") => {
        vOpts.onState?.("thinking");
        vOpts.onTranscript?.(text, lang, { t: "text", text, lang });
      },
      emitError: (reason) => {
        vOpts.onState?.("error", reason);
      },
    };
    voiceInstances.push(inst);
    return inst;
  };
  return {
    speechSynthesis,
    SpeechSynthesisUtterance: FakeUtterance,
    createVoice,
    spoken,
    get cancelled() { return cancelled; },
    voiceInstances,
  };
}

test("R77 Talk button is hidden with reason tooltip when voice/status says unavailable", async () => {
  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({
      status: 200,
      body: { available: false, stt: false, tts: false, langs: [], reason: "Voice pack is not installed" },
    }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await panel.ready;
  const talkBtn = host.querySelector(".assist-voice-talk");
  assert.ok(talkBtn, "Talk button exists in DOM");
  assert.equal(talkBtn.hidden, true);
  assert.equal(talkBtn.getAttribute("title"), "Voice pack is not installed");
});

test("R77 Talk button toggles state, Mute mic, and sends spoken transcript through same send path with mic mark", async () => {
  const { doc, host } = makeHost();
  const harness = makeFakeVoiceHarness();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({
      status: 200,
      body: { available: true, stt: true, tts: false, langs: ["en", "zh"] },
    }),
    "GET /mission/api/assist/talk?mission_id=m-1": () => ({
      status: 200,
      body: {
        targets: [
          { kind: "mission", to: "mission", name: "Mission agent" },
          { kind: "machine", to: "node:n_abc12345", node: "n_abc12345", name: "ryzen" },
        ],
      },
    }),
    "POST /mission/api/assist": (body) => ({
      status: 200,
      body: { msg_id: `r-${calls.length}`, say: `Reply to: ${body.text}` },
    }),
  });
  const win = { location: { protocol: "https:", host: "overlord.local:8443" } };
  const panel = mountAssist(host, {
    screen: "operate",
    missionId: "m-1",
    fetch,
    doc,
    win,
    pollMs: 0,
    createVoice: harness.createVoice,
    speechSynthesis: harness.speechSynthesis,
    SpeechSynthesisUtterance: harness.SpeechSynthesisUtterance,
  });
  await panel.ready;

  const talkBtn = host.querySelector(".assist-voice-talk");
  const muteBtn = host.querySelector(".assist-voice-mute");
  const statusEl = host.querySelector(".assist-voice-status");
  assert.equal(talkBtn.hidden, false);
  assert.equal(talkBtn.textContent.trim(), "");
  assert.ok(talkBtn.querySelector("svg"));
  assert.equal(talkBtn.getAttribute("aria-label"), "Talk");
  assert.equal(talkBtn.getAttribute("title"), "Talk");
  assert.equal(talkBtn.getAttribute("aria-pressed"), "false");
  assert.equal(muteBtn.hidden, true);

  // Pick machine target "ryzen"
  const talkSelEl = host.querySelector(".at-select");
  assert.ok(talkSelEl, "talk select exists");
  talkSelEl.value = "node:n_abc12345";
  talkSelEl.dispatch("change");

  talkBtn.click();
  await settle();
  assert.equal(talkBtn.textContent.trim(), "");
  assert.ok(talkBtn.querySelector("svg"));
  assert.equal(talkBtn.getAttribute("aria-label"), "Stop talking");
  assert.equal(talkBtn.getAttribute("title"), "Stop talking");
  assert.equal(talkBtn.getAttribute("aria-pressed"), "true");
  assert.equal(muteBtn.hidden, false);
  assert.equal(statusEl.hidden, false);
  assert.equal(statusEl.textContent, "Listening");
  assert.equal(harness.voiceInstances[0].opts.wsUrl, "wss://overlord.local:8443/mission/api/voice");
  assert.equal(harness.voiceInstances[0].opts.assetsBase, "/mission/api/voice/assets");

  // Mute / unmute
  muteBtn.click();
  assert.equal(muteBtn.textContent, "Unmute mic");
  assert.equal(statusEl.textContent, "Muted");
  muteBtn.click();
  assert.equal(muteBtn.textContent, "Mute mic");
  assert.equal(statusEl.textContent, "Listening");

  // Spoken transcript goes through same POST /mission/api/assist with same `to`
  harness.voiceInstances[0].emitTranscript("Check disk space.", "en");
  await settle();
  const postCall = calls.find((c) => c.method === "POST" && c.url === "/mission/api/assist");
  assert.ok(postCall);
  assert.equal(postCall.body.text, "Check disk space.");
  assert.equal(postCall.body.to, "node:n_abc12345");

  // History shows owner message with mic mark
  const ownerMsg = host.querySelector(".assist-msg-owner");
  assert.ok(ownerMsg.querySelector(".assist-msg-mic"), "spoken owner message has mic mark");

  // Spoken reply uses browser speechSynthesis, NOT server voice.say
  assert.equal(harness.voiceInstances[0].sayCalls.length, 0, "server Kokoro say() must not be called");
  assert.equal(harness.spoken.length, 1);
  assert.equal(harness.spoken[0].text, "Reply to: Check disk space.");
  assert.equal(harness.spoken[0].voice.lang, "en-US");
  assert.equal(statusEl.textContent, "Speaking");
  harness.spoken[0].onend();
  assert.equal(statusEl.textContent, "Listening");

  // Typed question while Talk is on does NOT trigger speechSynthesis
  const input = host.querySelector(".assist-input");
  input.value = "Typed question";
  host.querySelector(".assist-form").dispatch("submit");
  await settle();
  assert.equal(harness.spoken.length, 1, "reply to typed question must not be spoken");

  // Stop talking cancels speechSynthesis and stops voice
  talkBtn.click();
  assert.equal(talkBtn.textContent.trim(), "");
  assert.ok(talkBtn.querySelector("svg"));
  assert.equal(talkBtn.getAttribute("aria-label"), "Talk");
  assert.equal(talkBtn.getAttribute("title"), "Talk");
  assert.equal(talkBtn.getAttribute("aria-pressed"), "false");
  assert.equal(muteBtn.hidden, true);
  assert.ok(harness.cancelled >= 1);
  assert.equal(harness.voiceInstances[0].stopped, true);
});

test("R77 browser speechSynthesis picks Chinese voice, warns once when missing, and fires all voice hooks", async () => {
  const { doc, host } = makeHost();
  const harness = makeFakeVoiceHarness([{ lang: "en-US", name: "English", default: true }]); // no zh voice!
  const hookEvents = { replies: [], busy: [], tools: [], announcements: [], beforeSend: [] };
  let n = 0;
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({ status: 200, body: { available: true, stt: true, tts: false, langs: ["en", "zh"] } }),
    "POST /mission/api/assist": (body) => {
      n += 1;
      if (n === 1) return { status: 200, body: { msg_id: "r1", say: "你好，世界。" } };
      return { status: 200, body: { msg_id: "r2", say: "再见。" } };
    },
  });

  const panel = mountAssist(host, {
    screen: "operate",
    fetch,
    doc,
    pollMs: 0,
    createVoice: harness.createVoice,
    speechSynthesis: harness.speechSynthesis,
    SpeechSynthesisUtterance: harness.SpeechSynthesisUtterance,
    voiceHooks: {
      beforeSend: (t) => {
        hookEvents.beforeSend.push(t);
        return t.replace(/^um\s+/i, "");
      },
      onReply: (t) => hookEvents.replies.push(t),
      onAgentBusy: (b) => hookEvents.busy.push(b),
      onToolStatus: (tool) => hookEvents.tools.push(tool),
      onAnnouncement: (a) => hookEvents.announcements.push(a),
    },
  });
  await panel.ready;

  host.querySelector(".assist-voice-talk").click();
  await settle();

  // Spoken message triggers beforeSend, onAgentBusy(true/false), onReply
  harness.voiceInstances[0].emitTranscript("um 你好", "zh");
  await settle();
  assert.deepEqual(hookEvents.beforeSend, ["um 你好"]);
  assert.equal(harness.spoken.length, 0, "no Chinese voice -> text only");
  const statusEl = host.querySelector(".assist-voice-status");
  assert.match(statusEl.textContent, /no browser voice/i);
  const firstNotice = statusEl.textContent;

  // Second Chinese reply does NOT repeat the missing-voice notice
  harness.voiceInstances[0].emitTranscript("再见", "zh");
  await settle();
  assert.notEqual(statusEl.textContent, firstNotice, "missing-voice notice is shown only once");
  assert.deepEqual(hookEvents.replies, ["你好，世界。", "再见。"]);
  assert.deepEqual(hookEvents.busy, [true, false, true, false]);

  // Typed message does NOT trigger beforeSend
  const input = host.querySelector(".assist-input");
  input.value = "um typed";
  host.querySelector(".assist-form").dispatch("submit");
  await settle();
  assert.deepEqual(hookEvents.beforeSend, ["um 你好", "再见"]);
});

test("R76 fast replies show ⚡ fast tag and Redo button that posts 'redo' to the same machine", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({
      status: 200,
      body: {
        messages: [
          { msg_id: "o1", role: "owner", text: "note: ⚡ fast path in text", at: "2026-12-01T10:00:00Z" },
          { msg_id: "a1", role: "agent", text: "Regular reply.", at: "2026-12-01T10:00:01Z" },
          {
            msg_id: "a2",
            role: "agent",
            text: 'alpha agent: ran "check disk" (2 steps, 0.3 s). ⚡ fast path - say "redo" to have the full agent do it.',
            at: "2026-12-01T10:00:02Z",
          },
        ],
      },
    }),
    "GET /mission/api/assist/talk?mission_id=m-1": () => ({
      status: 200,
      body: {
        targets: [
          { kind: "mission", to: "mission:m-1", name: "Mission agent", assist: true, recommended: true },
          { kind: "machine", to: "node:alpha", name: "alpha agent", node: "alpha", assist: true },
        ],
      },
    }),
    "POST /mission/api/assist": (body) => ({
      status: 200,
      body: { msg_id: `r-${calls.length}`, say: "Redone by full agent." },
    }),
  });

  const panel = mountAssist(host, {
    screen: "operate",
    missionId: "m-1",
    fetch,
    doc,
    pollMs: 0,
  });
  await panel.ready;

  const msgs = host.querySelectorAll(".assist-msg");
  assert.equal(msgs.length, 3);
  assert.equal(msgs[0].querySelector(".assist-fast-tag"), null, "owner message never gets fast tag");
  assert.equal(msgs[0].querySelector(".assist-redo"), null, "owner message never gets Redo");
  assert.equal(msgs[1].querySelector(".assist-fast-tag"), null, "regular reply never gets fast tag");
  assert.equal(msgs[1].querySelector(".assist-redo"), null, "regular reply never gets Redo");

  const fastTag = msgs[2].querySelector(".assist-fast-tag");
  const redoBtn = msgs[2].querySelector(".assist-redo");
  assert.ok(fastTag, "fast reply shows ⚡ fast tag");
  assert.equal(fastTag.textContent, "⚡ fast");
  assert.ok(redoBtn, "fast reply shows Redo button");
  assert.equal(redoBtn.textContent, "Redo");

  // Even though Mission agent is selected, Redo sends 'redo' to alpha!
  redoBtn.click();
  await settle();

  const posts = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/assist");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.text, "redo");
  assert.equal(posts[0].body.to, "node:alpha");
});

// ---- R89: one 'Talk to' list with '<agent name> (<machine name>)' ----
test("R89: one Talk to select with agent (machine) entries, disabled offline, Task agents optgroup, unchanged poll keeps select", async () => {
  const { host, panel, calls } = await mountAt({
    "GET /mission/api/assist/talk?mission_id=m-1": () => ({
      status: 200,
      body: {
        overlord: { machine_name: "ryzen" },
        targets: [
          { to: "mission", name: "Mission agent", kind: "mission", machine_name: "ryzen" },
          { to: "machine:effibit01", name: "effibit01 agent", kind: "machine", node: "effibit01", online: true, label: "effibit01", machine_name: "effibit01" },
        ],
        offline: [
          { to: "machine:mn", name: "mn agent", kind: "machine", node: "mn", online: false, label: "mn", machine_name: "mn" },
        ],
      },
    }),
    "GET /mission/api/m-1/chat/agents": () => ({
      status: 200,
      body: {
        agents: [
          { to: "task:t1", name: "effibit01", agent_name: "Checker", machine: "minion", node: "effibit01", machine_name: "effibit01", task_id: "t1", title: "check", state: "running", running: true },
        ],
      },
    }),
    "POST /mission/api/assist": (b) => ({ status: 200, body: { msg_id: "am_r89", say: `ok ${b.to ?? "helper"}`, patch: null } }),
    "POST /mission/api/m-1/chat": () => ({ status: 201, body: {} }),
  });

  // Exactly one select (aria-label 'Talk to') and no Agent/Machine selects
  const selects = host.querySelectorAll("select");
  assert.equal(selects.length, 1);
  const talkSel = selects[0];
  assert.equal(talkSel.getAttribute("aria-label"), "Talk to");
  assert.equal(host.querySelector(".at-agent"), null);
  assert.equal(host.querySelector(".at-machine"), null);

  // Exact option labels in order
  const opts = talkSel.all().filter((o) => o.tagName === "OPTION");
  assert.deepEqual(opts.map((o) => o.textContent), [
    "Chat agent (ryzen)",
    "Mission agent (ryzen)",
    "Chat agent (effibit01)",
    "Chat agent (mn) - offline",
    "Checker (effibit01) - running",
  ]);
  assert.equal(opts[3].disabled, true);
  const grp = talkSel.querySelector("optgroup");
  assert.equal(grp.getAttribute("label"), "Task agents");
  assert.equal(grp.querySelectorAll("option").length, 1);
  assert.equal(talkSel.value, "helper");

  // Unchanged poll keeps the exact same select element
  await panel.refresh?.();
  assert.equal(host.querySelector("select"), talkSel);

  // Picking each calls the same talk target as before
  talkSel.value = "mission";
  talkSel.dispatch("change");
  assert.equal(panel.getTalkTo(), "mission");

  talkSel.value = "machine:effibit01";
  talkSel.dispatch("change");
  assert.equal(panel.getTalkTo(), "machine:effibit01");

  talkSel.value = "task:task:t1";
  talkSel.dispatch("change");
  assert.equal(panel.getTalkTo(), "task:t1");

  talkSel.value = "helper";
  talkSel.dispatch("change");
  assert.equal(panel.getTalkTo(), null);
  void calls;
});

test("R77 a question spoken while the agent is busy is sent after the reply, and BOTH replies are spoken in order", async () => {
  const { doc, host } = makeHost();
  const harness = makeFakeVoiceHarness();
  // the fake voice holds a transcript while the panel is busy and releases it like voice.mjs onAgentBusy (next task)
  const base = harness.createVoice;
  harness.createVoice = (vOpts) => {
    const inst = base(vOpts);
    let busy = false;
    let held = null;
    let timer = null;
    inst.onAgentBusy = (b) => {
      busy = Boolean(b);
      if (busy || !held || timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (busy || !held) return;
        const h = held;
        held = null;
        vOpts.onTranscript?.(h, "en", { t: "text", text: h, lang: "en" });
      }, 0);
    };
    inst.hear = (text) => {
      if (busy) held = text;
      else inst.emitTranscript(text, "en");
    };
    return inst;
  };
  let release1;
  const gate1 = new Promise((r) => { release1 = r; });
  let n = 0;
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({ status: 200, body: { available: true, stt: true, tts: false, langs: ["en"] } }),
    "POST /mission/api/assist": async (body) => {
      n += 1;
      if (n === 1) await gate1; // the first answer takes a while
      return { status: 200, body: { msg_id: `r-${n}`, say: `Answer to ${body.text}` } };
    },
  });
  const panel = mountAssist(host, {
    screen: "operate", fetch, doc, pollMs: 0,
    createVoice: harness.createVoice, speechSynthesis: harness.speechSynthesis, SpeechSynthesisUtterance: harness.SpeechSynthesisUtterance,
  });
  await panel.ready;
  host.querySelector(".assist-voice-talk").click();
  await settle();
  const voice = harness.voiceInstances[0];
  voice.hear("Q1");
  await settle();
  voice.hear("Q2"); // the panel is busy with Q1: held
  await settle();
  release1();
  await settle(120);
  const texts = harness.spoken.map((u) => u.text);
  assert.deepEqual(texts.filter((t) => t.startsWith("Answer to")), ["Answer to Q1", "Answer to Q2"], "both replies are spoken, in order");
  const log = [...host.querySelectorAll(".assist-msg")].map((m) => m.textContent);
  const i1 = log.findIndex((t) => t.includes("Answer to Q1"));
  const q2 = log.findIndex((t) => t.includes("Q2") && !t.includes("Answer"));
  assert.ok(i1 >= 0 && q2 > i1, `Q2 shows after the answer to Q1: ${JSON.stringify(log)}`);
});

test("R198-P: no Steps, New chat, or Maximize buttons; mic icon inside message box; hint line; /new and 'new chat' words start a fresh chat", async () => {
  const doc = new FakeDocument();
  const bus = new EventTarget();
  doc.addEventListener = bus.addEventListener.bind(bus);
  doc.removeEventListener = bus.removeEventListener.bind(bus);
  doc.dispatchEvent = bus.dispatchEvent.bind(bus);
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);

  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)) };
  let newCount = 0;
  let postCount = 0;
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({
      status: 200,
      body: { messages: [{ msg_id: "old-1", role: "agent", text: "old message", at: "2026-12-01T10:00:00Z" }] },
    }),
    "GET /mission/api/voice/status": () => ({
      status: 200,
      body: { available: true, stt: true, tts: false, langs: ["en"] },
    }),
    "POST /mission/api/assist/new": () => {
      newCount += 1;
      return { status: 200, body: { session_id: `assist-operate-m-1-new${newCount}` } };
    },
    "POST /mission/api/assist": (body) => {
      postCount += 1;
      if (body.text === "new chat") {
        return {
          status: 200,
          body: {
            msg_id: "act-1~p~" + Buffer.from(JSON.stringify({ page_action: "new_chat", args: {} })).toString("base64url"),
            say: "Starting a new chat.",
          },
        };
      }
      if (body.text === "hide the steps") {
        return {
          status: 200,
          body: {
            msg_id: "act-2~p~" + Buffer.from(JSON.stringify({ page_action: "steps", args: { on: false } })).toString("base64url"),
            say: "Hiding the steps.",
          },
        };
      }
      return { status: 200, body: { msg_id: `r-${postCount}`, say: "ok" } };
    },
  });

  const panel = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 0, storage });
  try {
    await panel.ready;

    assert.equal(host.querySelector(".assist-verbose-toggle"), null);
    assert.equal(host.querySelector(".assist-new-chat"), null);
    assert.equal(host.querySelector(".assist-maximize-btn"), null);

    const form = host.querySelector(".assist-form");
    const inputBox = form?.querySelector(".assist-input-box");
    const input = host.querySelector(".assist-input");
    const talkBtn = host.querySelector(".assist-voice-talk");
    assert.ok(inputBox, ".assist-input-box exists inside .assist-form");
    assert.equal(input.parentNode, inputBox, ".assist-input is a direct child of .assist-input-box");
    assert.equal(talkBtn.parentNode, inputBox, ".assist-voice-talk is a direct child of .assist-input-box");

    assert.equal(talkBtn.hidden, false);
    assert.equal(talkBtn.textContent.trim(), "");
    assert.ok(talkBtn.querySelector("svg"), ".assist-voice-talk has an <svg> child");
    assert.equal(talkBtn.getAttribute("aria-label"), "Talk");
    assert.equal(talkBtn.getAttribute("title"), "Talk");
    assert.equal(talkBtn.getAttribute("aria-pressed"), "false");

    const hint = host.querySelector(".assist-mention-hint");
    assert.equal(hint.hidden, false);
    assert.equal(hint.textContent, "Say: new mission · open notepad on effibit01 · show the plan · stop");

    assert.ok(host.querySelector(".assist-new-messages"), ".assist-new-messages button still exists");

    // /new via .assist-input + .assist-form submit calls POST /mission/api/assist/new and clears old messages
    assert.equal(host.querySelectorAll(".assist-msg").length, 1);
    input.value = "/new";
    form.dispatch("submit");
    await settle();
    assert.equal(calls.filter((c) => c.method === "POST" && c.url === "/mission/api/assist/new").length, 1);
    assert.equal(host.querySelectorAll(".assist-msg").length, 0);

    // 'new chat' words trigger POST /mission/api/assist/new and clear the chat
    input.value = "new chat";
    form.dispatch("submit");
    await settle();
    assert.equal(calls.filter((c) => c.method === "POST" && c.url === "/mission/api/assist/new").length, 2);
    assert.equal(host.querySelectorAll(".assist-msg").length, 0);

    // 'hide the steps' words update storage verbose setting to "off"
    input.value = "hide the steps";
    form.dispatch("submit");
    await settle();
    assert.equal(storage.getItem("trellis.assist.verbose:operate:m-1"), "off");
  } finally {
    panel.close();
  }
});
