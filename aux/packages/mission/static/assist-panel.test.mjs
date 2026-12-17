// T205 assistant panel tests (DOM-free, run by the static glob in package.json).
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist, approvalNote, CHAT_COMMANDS, parseChatCommand } from "./assist-panel.mjs";
import { MSG_TYPES, messageActions, renderChatMessages } from "./chat.mjs";
import { makeFakeFetch, makeFakeTimers, makeHost, makeMemoryStorage, tick, waitFor } from "./test-kit.mjs";

// Shared helpers (one copy for the merged cards below).
function buttons(root) {
  const out = [];
  const walk = (n) => {
    if (n?.tagName === "BUTTON") out.push(n);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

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

test("R61: Agent Chat CSS sets Space Grotesk on .assist-panel, font-family inherit on form controls, and keeps monospace for code", () => {
  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  assert.match(css, /\.assist-panel\s*\{[^}]*font-family:\s*"Space Grotesk",\s*"Segoe UI",\s*system-ui,\s*sans-serif/);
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

// ===== merged from static/approvals-in-chat.test.mjs =====
{
// R113b (Kheira v1.0.7): approvals live only in Agent Chat. A pending approval shows in the chat with Approve / Deny; the
// Operation page drawer has Alerts, Audit and Findings but no Approvals tab or badge (the drawer test is in operate.test.mjs).
test("R113b: a pending approval shows in Agent Chat with Approve and Deny", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  const fetch = async (url) => {
    if (url === "/mission/api/assist?screen=operate") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          messages: [
            {
              msg_id: "ap-run:1",
              role: "agent",
              text: "May I restart the database?",
              at: "2026-12-05T10:00:00.000Z",
              approval: { request_id: "run:1", state: "pending", label: "Restart db", summary: "Restart db", kind: "run", wait_s: 0, deadline: 0 },
            },
          ],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
  };
  mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));
  const labels = buttons(host).map((b) => b.textContent);
  assert.ok(labels.includes("Approve"), "chat has Approve");
  assert.ok(labels.includes("Deny"), "chat has Deny");
});

test("R113b: nothing else shows approvals: the old tab, cards and badge are gone", () => {
  const here = (p) => new URL(p, import.meta.url);
  const operate = readFileSync(here("./operate.mjs"), "utf8");
  const html = readFileSync(here("./operate.html"), "utf8");
  const ops = readFileSync(here("./ops.mjs"), "utf8");
  assert.doesNotMatch(operate, /id:\s*"approvals"/, "no approvals tab registered in the drawer");
  assert.doesNotMatch(operate, /tabs-approvals|approvalsBadge|menuApprovalsBadge/);
  assert.doesNotMatch(html, /approvals/i, "no approvals tab, label or badge in operate.html");
  assert.doesNotMatch(ops, /tabs-approvals|change-card|recommend-card|confirm-card|tabs-machines/);
  for (const gone of [
    "tabs-approvals.mjs", "approvals.css", "change-card.mjs", "recommend-card.mjs", "confirm-card.mjs", "trust-cards.css",
    "sidepanel.mjs", "tabs-machines.mjs", "backup-card.mjs", "updates.mjs",
  ]) {
    assert.equal(existsSync(here(`./${gone}`)), false, `${gone} is deleted`);
  }
});
}

// ===== merged from static/assist-panel-d101.test.mjs =====
{
// D101 (Kheira v1.0.4): a window that did not press New chat (another page window, or the add-on) shows the new empty chat on its
// next poll when the node says the chat session changed; the window that pressed it stays empty on every poll after.
/** One node: a chat log, a session id, New chat clears the log and changes the session (what the minion page does). */
function node() {
  const state = { session: "minion-page", log: [{ msg_id: "c0", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" }, { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" }], gets: 0 };
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (method === "GET" && url.startsWith("/mission/api/assist?screen=operate")) {
      state.gets += 1;
      return reply(200, { messages: state.log.slice(), session_id: state.session });
    }
    if (method === "POST" && url === "/mission/api/assist/new") {
      state.session = "minion-page-1";
      state.log = [];
      return reply(200, { session_id: state.session });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return { state, fetch };
}

test("D101: the window that did not press New chat shows the new empty chat on its next poll, and stays empty", async () => {
  const n = node();
  const a = makeHost();
  const b = makeHost();
  const pa = mountAssist(a.host, { screen: "operate", fetch: n.fetch, doc: a.doc, pollMs: 15, idlePollMs: 15 });
  const pb = mountAssist(b.host, { screen: "operate", fetch: n.fetch, doc: b.doc, pollMs: 15, idlePollMs: 15 });
  try {
    await Promise.all([pa.ready, pb.ready]);
    await waitFor(() => /old answer/.test(b.host.textContent) && n.state.gets >= 4);
    assert.equal(a.host.querySelector(".assist-new-chat"), null);
    a.host.querySelector(".assist-input").value = "/new";
    a.host.querySelector(".assist-form").dispatch("submit");
    await waitFor(() => !/old (question|answer)/.test(b.host.textContent) && !/old (question|answer)/.test(a.host.textContent));
    const seen = n.state.gets;
    await waitFor(() => n.state.gets >= seen + 3);
    assert.doesNotMatch(a.host.textContent, /old (question|answer)/, "the window that pressed New chat stays empty");
    assert.doesNotMatch(b.host.textContent, /old (question|answer)/, "the other window stays empty");
    assert.equal(b.host.querySelectorAll(".assist-msg-agent").length, 0);
  } finally {
    pa.close();
    pb.close();
  }
});

test("D101: a node that names no chat session (the overlord) never clears the window", async () => {
  const n = node();
  const plain = async (url, init) => {
    const r = await n.fetch(url, init);
    const body = await r.json();
    delete body.session_id;
    return { ok: r.ok, status: r.status, json: async () => body };
  };
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", fetch: plain, doc: a.doc, pollMs: 15, idlePollMs: 15 });
  try {
    await p.ready;
    await waitFor(() => /old answer/.test(a.host.textContent) && n.state.gets >= 4);
    n.state.session = "minion-page-1"; // would have changed, but the reply does not say so
    await waitFor(() => n.state.gets >= 7);
    assert.match(a.host.textContent, /old answer/);
  } finally {
    p.close();
  }
});
}

// ===== merged from static/assist-panel-d85.test.mjs =====
{
// D85: assist-panel deduplicates agent reply between POST /mission/api/assist and GET poll rows.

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
}

// ===== merged from static/assist-panel-r112c.test.mjs =====
{
// R112c: Agent Chat renders Approve / Change / Cancel on a plan approval message.

function findByClass(root, cls) {
  const out = [];
  const walk = (n) => {
    if (n?.classList?.contains?.(cls)) out.push(n);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

test("R112c: plan approval renders Approve, Change and Cancel buttons and submits Change with owner words", async () => {
  const { doc, host } = makeHost();
  let state = "pending";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({
      status: 200,
      body: {
        messages: [
          {
            msg_id: "ap-plan:m1:r1",
            role: "agent",
            text: "Plan for Track flight (1 step):\n1. Go to Changi (on box-a, https://map.test) — done when: Changi shows\n\nApprove to run, Change to revise, or Cancel to stop.",
            at: "2026-12-04T12:00:00.000Z",
            approval: {
              request_id: "plan:m1:r1",
              state,
              label: "",
              summary: "Plan for Track flight",
              kind: "plan",
              wait_s: 0,
              deadline: 0,
              mission_id: "m1",
              revision: 1,
            },
          },
        ],
      },
    }),
    "POST /mission/api/assist/approval": (body) => {
      state = body.decision === "approve" ? "approved" : body.decision === "change" ? "changed" : "cancelled";
      return { status: 200, body: { request_id: body.request_id, state, decided_by: "cheng", decided_at: "2026-12-04T12:01:00.000Z" } };
    },
  });

  mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));

  const btns = buttons(host).map((b) => b.textContent);
  assert.ok(btns.includes("Approve"), "has Approve");
  assert.ok(btns.includes("Change"), "has Change");
  assert.ok(btns.includes("Cancel"), "has Cancel");
  assert.ok(!btns.includes("Deny"), "plan approval uses Cancel, not Deny");

  // Click Change -> shows inline input, submit sends { request_id, decision: "change", note }
  const changeBtn = buttons(host).find((b) => b.textContent === "Change");
  changeBtn.click();
  const input = findByClass(host, "assist-change-input")[0];
  assert.ok(input, "inline change input appears");
  input.value = "Check for 5 mins instead";
  const form = findByClass(host, "assist-change-form")[0];
  form.dispatch("submit");
  await new Promise((r) => setTimeout(r, 20));

  const post = calls.find((c) => c.method === "POST" && c.url === "/mission/api/assist/approval");
  assert.ok(post);
  assert.deepEqual(post.body, { request_id: "plan:m1:r1", decision: "change", note: "Check for 5 mins instead" });
});

test("R112c: Approve and Cancel on a plan approval post directly to /mission/api/assist/approval", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({
      status: 200,
      body: {
        messages: [
          {
            msg_id: "ap-plan:m2:r1",
            role: "agent",
            text: "Plan for m2",
            at: "2026-12-04T12:00:00.000Z",
            approval: { request_id: "plan:m2:r1", state: "pending", label: "", summary: "Plan for m2", kind: "plan", wait_s: 0, deadline: 0 },
          },
        ],
      },
    }),
    "POST /mission/api/assist/approval": (body) => ({
      status: 200,
      body: { request_id: body.request_id, state: "approved", decided_by: "cheng", decided_at: "2026-12-04T12:01:00.000Z" },
    }),
  });

  mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));

  const approveBtn = buttons(host).find((b) => b.textContent === "Approve");
  approveBtn.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(!calls.some((c) => c.url.startsWith("/canvas/approvals")), "never hits /canvas/approvals for plan:");
  const post = calls.find((c) => c.method === "POST" && c.url === "/mission/api/assist/approval");
  assert.deepEqual(post?.body, { request_id: "plan:m2:r1", decision: "approve" });
});
}

// ===== merged from static/assist-panel-r113k.test.mjs =====
{
// R113k (Kheira v1.0.7): an approval card ends at 15 minutes ("ran out of time") or when stopped; the panel shows how long is left,
// polls at most every 5 s once an approval has been open for more than a minute, and nothing keeps the fast poll after it ended.
const MIN = 60_000;

const T0 = Date.parse("2026-12-05T10:00:00.000Z");

function approval(over = {}) {
  return {
    msg_id: "ap-run:1",
    role: "agent",
    text: "I need your approval to do this: open the price list. You have 15 minutes to answer.",
    at: new Date(T0).toISOString(),
    approval: { request_id: "run:1", state: "pending", label: "", summary: "open the price list", kind: "run", wait_s: 900, deadline: T0 + 15 * MIN, expires_at: new Date(T0 + 15 * MIN).toISOString(), ...over },
  };
}

/** A fake feed: keeps what the panel subscribed with, so the test asks for the interval itself. */
function fakeFeed() {
  const f = { sub: null, subscribe(s) { f.sub = s; return () => { f.sub = null; }; } };
  return f;
}

async function mountWith(messages, clock) {
  const { doc, host } = makeHost();
  const feed = fakeFeed();
  const fetch = makeFakeFetch({ "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages } }) }).fetch;
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 1500, now: () => clock.t, feed });
  await panel.ready;
  for (let i = 0; i < 20 && !feed.sub; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(feed.sub, "the panel subscribed to the poll feed");
  return { host, feed, panel };
}

test("an open approval polls every 1.5 s for the first minute, then at most every 5 s", async () => {
  const clock = { t: T0 + 10_000 };
  const { feed, panel } = await mountWith([approval()], clock);
  assert.equal(feed.sub.getIntervalMs(), 1500, "fast while it is new");
  clock.t = T0 + MIN;
  assert.equal(feed.sub.getIntervalMs(), 1500, "exactly one minute is still fast");
  clock.t = T0 + MIN + 1000;
  assert.equal(feed.sub.getIntervalMs(), 5000, "open longer than a minute: at most every 5 s");
  clock.t = T0 + 14 * MIN;
  assert.equal(feed.sub.getIntervalMs(), 5000);
  panel.close?.();
});

test("after the approval runs out of time nothing keeps the fast poll, and the card says so with no buttons", async () => {
  const clock = { t: T0 + 2 * MIN };
  const { feed, host } = await mountWith([approval()], clock);
  assert.equal(feed.sub.getIntervalMs(), 5000);
  clock.t = T0 + 15 * MIN;
  assert.equal(feed.sub.getIntervalMs(), 0, "past its end time on this page's clock: not an open approval");
  // the server's next answer says expired
  await feed.sub.onData({ messages: [approval({ state: "expired" })] });
  const msg = host.querySelector(".assist-msg-approval");
  assert.equal(msg.dataset.approval, "expired");
  assert.equal(msg.querySelector(".assist-approve"), null);
  assert.match(msg.querySelector(".assist-approval-note").textContent, /Ran out of time\. Nothing was done\./);
  assert.equal(feed.sub.getIntervalMs(), 0);
});

test("a stopped approval keeps nothing polling and says 'Stopped'", async () => {
  const clock = { t: T0 + 3 * MIN };
  const { feed, host } = await mountWith([approval()], clock);
  assert.equal(feed.sub.getIntervalMs(), 5000);
  await feed.sub.onData({ messages: [approval({ state: "cancelled", stopped: true })] });
  assert.equal(feed.sub.getIntervalMs(), 0);
  assert.match(host.querySelector(".assist-approval-note").textContent, /^Stopped\. Nothing was done\./);
  assert.equal(host.querySelector(".assist-approve"), null);
});

test("the countdown under an open approval is redrawn as the minutes pass", async () => {
  const clock = { t: T0 + 2 * MIN };
  const { feed, host } = await mountWith([approval()], clock);
  assert.match(host.querySelector(".assist-approval-note").textContent, /Runs out of time in 13 minutes\./);
  clock.t = T0 + 10 * MIN;
  await feed.sub.onData({ messages: [approval()] });
  assert.match(host.querySelector(".assist-approval-note").textContent, /Runs out of time in 5 minutes\./);
  clock.t = T0 + 15 * MIN - 5000;
  await feed.sub.onData({ messages: [approval()] });
  assert.match(host.querySelector(".assist-approval-note").textContent, /Runs out of time in less than a minute\./);
});

test("approvalNote words", () => {
  const exp = new Date(T0 + 15 * MIN).toISOString();
  assert.equal(approvalNote({ state: "expired" }, T0), "Ran out of time. Nothing was done.");
  assert.equal(approvalNote({ state: "cancelled", stopped: true }, T0), "Stopped. Nothing was done.");
  assert.equal(approvalNote({ state: "pending", expires_at: exp }, T0 + 14 * MIN), "Runs out of time in 1 minute.");
  assert.equal(approvalNote({ state: "pending", expires_at: exp }, T0 + 15 * MIN), "This request ran out of time. Nothing was done.");
  assert.equal(approvalNote({ state: "pending" }, T0), "", "no end time: no line");
});
}

// ===== merged from static/assist-panel-r123.test.mjs =====
{
// R123 (Kheira v1.0.7): chat commands /new /stop /steer /btw typed at the start of a chat message, the "/" list, and that
// commands never wait behind a running turn. Run for the overlord-style mount (operate + missionId) and the minion page (operate).

/** A fake agent endpoint. POST /assist stays pending until releaseTurn(); everything else answers at once. */
function agent() {
  const s = { posts: [], commands: [], news: 0, turnPending: false, log: [], commandReply: null };
  let release;
  const turn = new Promise((r) => { release = r; });
  s.releaseTurn = () => release();
  s.fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (method === "GET" && url.startsWith("/mission/api/assist?")) return reply(200, { messages: s.log.slice() });
    if (method === "POST" && url === "/mission/api/assist") {
      const body = JSON.parse(init.body);
      s.posts.push(body);
      if (body.text === "long task") {
        s.turnPending = true;
        await turn;
        s.turnPending = false;
        return reply(200, { msg_id: "a-long", say: "long task done" });
      }
      return reply(200, { msg_id: `a-${s.posts.length}`, say: `echo ${body.text}` });
    }
    if (method === "POST" && url === "/mission/api/assist/command") {
      const body = JSON.parse(init.body);
      s.commands.push(body);
      if (s.commandReply) return s.commandReply(body, reply);
      if (body.command === "btw") return reply(200, { msg_id: `c-${s.commands.length}`, say: "side answer", side: true });
      if (body.command === "steer") return reply(200, { msg_id: `c-${s.commands.length}`, say: `steering: ${body.text}` });
      return reply(200, { msg_id: `c-${s.commands.length}`, say: "Stopped." });
    }
    if (method === "POST" && url === "/mission/api/assist/new") {
      s.news += 1;
      return reply(200, { session_id: `s-${s.news}` });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return s;
}

const MOUNTS = [
  { label: "overlord (operate + missionId)", opts: { screen: "operate", missionId: "m1" }, mission: "m1" },
  { label: "minion page (operate)", opts: { screen: "operate" }, mission: undefined },
];

async function mount(m) {
  const a = agent();
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { ...m.opts, fetch: a.fetch, doc, pollMs: 0 });
  await panel.ready;
  const input = host.querySelector("textarea") ?? host.querySelector("input[type=text]") ?? host.querySelector("input");
  assert.ok(input, "chat input found");
  const type = (text) => {
    input.value = text;
    input.dispatch("input");
  };
  const submit = async (text) => {
    type(text);
    host.querySelector("form").dispatch("submit");
    await new Promise((r) => setTimeout(r, 5));
  };
  const lines = (sel) => host.querySelectorAll(sel).map((e) => e.textContent);
  return { a, host, panel, input, type, submit, lines };
}

test("parseChatCommand", () => {
  assert.deepEqual(parseChatCommand("/stop"), { name: "stop", arg: "" });
  assert.deepEqual(parseChatCommand("/STEER use blue"), { name: "steer", arg: "use blue" });
  assert.deepEqual(parseChatCommand("  /btw what now?  "), { name: "btw", arg: "what now?" });
  assert.deepEqual(parseChatCommand("/new"), { name: "new", arg: "" });
  assert.equal(parseChatCommand("/foo"), null);
  assert.equal(parseChatCommand("/foo bar"), null);
  assert.equal(parseChatCommand("hello /stop"), null);
  assert.equal(parseChatCommand(""), null);
  assert.equal(parseChatCommand(undefined), null);
});

test("CHAT_COMMANDS lists new, stop, steer, btw, verbose each with a plain line", () => {
  assert.deepEqual(CHAT_COMMANDS.map((c) => c.name), ["new", "stop", "steer", "btw", "verbose"]);
  for (const c of CHAT_COMMANDS) {
    assert.ok(c.usage.startsWith(`/${c.name}`));
    assert.ok(c.line.length > 10);
  }
});

test("the composer has a column for the Steps chip and hides hidden controls", () => {
  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  const form = /(?:^|\n)\.assist-form\s*\{([^}]*)\}/.exec(css);
  assert.ok(form, ".assist-form rule");
  assert.match(form[1], /grid-template-columns:\s*auto minmax\(0, 1fr\) auto\s*;/);
  const hidden = /\.assist-panel \.assist-form > \[hidden\]\s*\{([^}]*)\}/.exec(css);
  assert.ok(hidden, "a rule for hidden children of the composer");
  assert.match(hidden[1], /display:\s*none/);
});

for (const m of MOUNTS) {
  test(`${m.label}: typing "/" shows the five commands, "/s" shows stop and steer`, async () => {
    const t = await mount(m);
    try {
      t.type("/");
      const list = t.host.querySelector(".assist-slash-list");
      assert.ok(list);
      assert.equal(list.hidden, false);
      const items = list.querySelectorAll("li");
      assert.equal(items.length, 5);
      for (const [i, c] of CHAT_COMMANDS.entries()) {
        assert.ok(items[i].textContent.includes(c.usage));
        assert.ok(items[i].textContent.includes(c.line));
      }
      t.type("/s");
      const some = list.querySelectorAll("li").map((li) => li.textContent);
      assert.equal(some.length, 2);
      assert.match(some[0], /\/stop/);
      assert.match(some[1], /\/steer/);
      t.type("hello");
      assert.equal(list.hidden, true);
      t.type("/zzz");
      assert.equal(list.hidden, true);
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: /stop, /steer, /btw go to /assist/command while a plain turn is still pending`, async () => {
    const t = await mount(m);
    try {
      await t.submit("long task");
      await waitFor(() => t.a.turnPending);
      assert.equal(t.a.posts.length, 1);

      await t.submit("/stop");
      await waitFor(() => t.a.commands.length === 1);
      assert.equal(t.a.turnPending, true, "plain POST /assist still unresolved");
      assert.deepEqual(t.a.commands[0], { screen: "operate", command: "stop", text: "", ...(m.mission ? { mission_id: m.mission } : {}) });

      await t.submit("/steer use the blue one");
      await waitFor(() => t.a.commands.length === 2);
      assert.equal(t.a.turnPending, true);
      assert.equal(t.a.commands[1].command, "steer");
      assert.equal(t.a.commands[1].text, "use the blue one");
      assert.equal(t.a.commands[1].screen, "operate");
      assert.equal(t.a.commands[1].mission_id, m.mission);
      await waitFor(() => /steering: use the blue one/.test(t.host.textContent));
      assert.equal(t.host.textContent.includes("/steer use the blue one"), false, "steer shows only the steering line");

      await t.submit("/btw how far along?");
      await waitFor(() => t.a.commands.length === 3);
      assert.equal(t.a.turnPending, true);
      assert.equal(t.a.commands[2].command, "btw");
      assert.equal(t.a.commands[2].text, "how far along?");
      await waitFor(() => /side answer/.test(t.host.textContent));
      const side = t.host.querySelectorAll(".assist-msg-side");
      assert.equal(side.length, 2, "owner line and answer are both side notes");
      assert.ok(side.some((e) => /\/btw how far along\?/.test(e.textContent)));
      const answer = side.find((e) => /side answer/.test(e.textContent));
      assert.ok(answer.querySelector(".assist-msg-side-tag"));
      assert.equal(answer.querySelector(".assist-msg-side-tag").textContent, "side note");
      assert.equal(t.a.posts.length, 1, "no command went out as a normal message");

      t.a.releaseTurn();
      await waitFor(() => /long task done/.test(t.host.textContent));
    } finally {
      t.a.releaseTurn();
      t.panel.close();
    }
  });

  test(`${m.label}: /stop alone shows the owner line then the answer`, async () => {
    const t = await mount(m);
    try {
      await t.submit("/stop");
      await waitFor(() => /Stopped\./.test(t.host.textContent));
      assert.equal(t.a.commands.length, 1);
      assert.equal(t.host.querySelectorAll(".assist-msg-side").length, 0);
      assert.equal(t.input.value, "");
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: /new calls /assist/new, also while a turn is pending`, async () => {
    const t = await mount(m);
    try {
      await t.submit("long task");
      await waitFor(() => t.a.turnPending);
      await t.submit("/new");
      await waitFor(() => t.a.news === 1);
      assert.equal(t.a.commands.length, 0, "/new is not sent to /assist/command");
      assert.equal(t.a.posts.length, 1);
      assert.equal(t.a.turnPending, true);
    } finally {
      t.a.releaseTurn();
      t.panel.close();
    }
  });

  test(`${m.label}: an unknown /foo bar is sent as normal text`, async () => {
    const t = await mount(m);
    try {
      await t.submit("/foo bar");
      await waitFor(() => t.a.posts.length === 1);
      assert.equal(t.a.posts[0].text, "/foo bar");
      assert.equal(t.a.commands.length, 0);
      await waitFor(() => /echo \/foo bar/.test(t.host.textContent));
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: /steer and /btw with no text show the usage and send nothing`, async () => {
    const t = await mount(m);
    try {
      await t.submit("/steer");
      await waitFor(() => /Type \/steer and then/.test(t.host.textContent));
      await t.submit("/btw");
      await waitFor(() => /Type \/btw and then/.test(t.host.textContent));
      assert.equal(t.a.commands.length, 0);
      assert.equal(t.a.posts.length, 0);
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: the Steps chip turns steps off and on, and follows /verbose off`, async () => {
    const t = await mount({ ...m, opts: { ...m.opts, storage: makeMemoryStorage() } });
    try {
      const form = t.host.querySelector(".assist-form");
      const chip = form.querySelector(".assist-steps-chip");
      assert.ok(chip, "Steps chip is in the form");
      assert.equal(chip.tagName, "BUTTON");
      assert.equal(chip.getAttribute("type"), "button");
      const all = form.all();
      assert.ok(all.indexOf(chip) < all.indexOf(form.querySelector(".assist-send")), "chip is before Send");
      const is = (on) => {
        assert.equal(chip.textContent, `Steps: ${on ? "on" : "off"}`);
        assert.equal(chip.getAttribute("aria-pressed"), String(on));
      };
      is(true);
      chip.click();
      is(false);
      chip.click();
      is(true);
      assert.equal(t.a.posts.length, 0, "the chip posts nothing to /assist");
      assert.equal(t.a.commands.length, 0);
      await t.submit("/verbose off");
      await waitFor(() => chip.textContent === "Steps: off");
      is(false);
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: Stop replaces Send while a turn runs and the box is empty`, async () => {
    const t = await mount({ ...m, opts: { ...m.opts, storage: makeMemoryStorage() } });
    try {
      const form = t.host.querySelector(".assist-form");
      const send = form.querySelector(".assist-send");
      const stop = form.querySelector(".assist-stop-btn");
      assert.ok(stop, "Stop button is in the form");
      assert.equal(stop.tagName, "BUTTON");
      assert.equal(stop.getAttribute("type"), "button");
      assert.equal(stop.textContent, "Stop");
      assert.equal(send.textContent, "Send", "the first .assist-send is still Send");
      const all = form.all();
      assert.ok(all.indexOf(stop) > all.indexOf(send), "Stop is after Send");
      const shows = (stopShown, why) => {
        assert.equal(stop.hidden, !stopShown, why);
        assert.equal(send.hidden, stopShown, why);
      };
      assert.equal(stop.hidden, true, "idle");
      assert.ok(!send.hidden, "idle");

      await t.submit("long task");
      await waitFor(() => t.a.turnPending);
      shows(true, "pending, box empty");
      t.type("one more thing");
      shows(false, "pending, text in the box");
      t.type("");
      shows(true, "pending, box cleared");

      stop.click();
      await waitFor(() => t.a.commands.length >= 1);
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(t.a.commands.map((c) => c.command), ["stop"]);
      assert.equal(t.a.posts.length, 1);

      t.a.releaseTurn();
      await waitFor(() => /long task done/.test(t.host.textContent));
      await waitFor(() => stop.hidden === true && send.hidden === false);
    } finally {
      t.a.releaseTurn();
      t.panel.close();
    }
  });

  test(`${m.label}: a failed command shows the server message`, async () => {
    const t = await mount(m);
    try {
      t.a.commandReply = (_b, reply) => reply(409, { error: { code: "E_X", message: "nothing is running" } });
      await t.submit("/stop");
      await waitFor(() => /nothing is running/.test(t.host.textContent));
    } finally {
      t.panel.close();
    }
  });
}

test("v1.3.1: Steps chip shares Send button look/tokens and has >= 4.5:1 contrast in on and off states", async () => {
  const stripCssComments = (css) => {
    let out = "";
    let quote = "";
    for (let i = 0; i < css.length; i++) {
      const ch = css[i];
      if (quote) {
        out += ch;
        if (ch === "\\" && i + 1 < css.length) {
          out += css[++i];
        } else if (ch === quote) {
          quote = "";
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        continue;
      }
      if (ch === "/" && css[i + 1] === "*") {
        i += 2;
        while (i < css.length && !(css[i] === "*" && css[i + 1] === "/")) i++;
        i++;
        continue;
      }
      out += ch;
    }
    return out;
  };

  const findClosing = (s, start, openCh, closeCh) => {
    let depth = 1;
    let quote = "";
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (quote) {
        if (ch === "\\" && i + 1 < s.length) i++;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === openCh) depth++;
      else if (ch === closeCh) {
        depth--;
        if (depth === 0) return i;
      }
    }
    return s.length;
  };

  const splitTopLevel = (s, sep) => {
    const out = [];
    let start = 0;
    let pDepth = 0;
    let bDepth = 0;
    let quote = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quote) {
        if (ch === "\\" && i + 1 < s.length) i++;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "(") pDepth++;
      else if (ch === ")" && pDepth > 0) pDepth--;
      else if (ch === "[") bDepth++;
      else if (ch === "]" && bDepth > 0) bDepth--;
      else if (ch === sep && pDepth === 0 && bDepth === 0) {
        out.push(s.slice(start, i));
        start = i + 1;
      }
    }
    out.push(s.slice(start));
    return out;
  };

  const parseStylesheets = (sheets) => {
    const rootVars = {};
    const rules = [];
    let order = 0;
    for (const raw of sheets) {
      const css = stripCssComments(raw);
      let i = 0;
      while (i < css.length) {
        while (i < css.length && /\s/.test(css[i])) i++;
        if (i >= css.length) break;
        if (css[i] === "@") {
          let quote = "";
          while (i < css.length) {
            const ch = css[i];
            if (quote) {
              if (ch === "\\" && i + 1 < css.length) i++;
              else if (ch === quote) quote = "";
              i++;
              continue;
            }
            if (ch === '"' || ch === "'") {
              quote = ch;
              i++;
              continue;
            }
            if (ch === ";") {
              i++;
              break;
            }
            if (ch === "{") {
              i = findClosing(css, i + 1, "{", "}") + 1;
              break;
            }
            i++;
          }
          continue;
        }
        const brace = css.indexOf("{", i);
        if (brace < 0) break;
        const selectorText = css.slice(i, brace).trim();
        const close = findClosing(css, brace + 1, "{", "}");
        const body = css.slice(brace + 1, close);
        i = close + 1;
        const decls = [];
        for (const item of splitTopLevel(body, ";")) {
          const colon = item.indexOf(":");
          if (colon < 0) continue;
          const prop = item.slice(0, colon).trim().toLowerCase();
          let val = item.slice(colon + 1).trim();
          let important = false;
          if (/!\s*important\s*$/i.test(val)) {
            important = true;
            val = val.replace(/!\s*important\s*$/i, "").trim();
          }
          if (prop) decls.push({ prop, val, important });
        }
        const selectors = splitTopLevel(selectorText, ",").map((s) => s.trim()).filter(Boolean);
        for (const sel of selectors) {
          if (sel === ":root") {
            for (const d of decls) {
              if (d.prop.startsWith("--")) rootVars[d.prop] = d.val;
            }
          } else {
            rules.push({ selector: sel, decls, order: order++ });
          }
        }
      }
    }
    return { rootVars, rules };
  };

  const resolveVars = (val, vars, depth = 0) => {
    if (depth > 16 || !val.includes("var(")) return val;
    let out = "";
    let i = 0;
    while (i < val.length) {
      const idx = val.indexOf("var(", i);
      if (idx < 0) {
        out += val.slice(i);
        break;
      }
      out += val.slice(i, idx);
      const end = findClosing(val, idx + 4, "(", ")");
      const inner = val.slice(idx + 4, end);
      const parts = splitTopLevel(inner, ",");
      const name = parts[0].trim();
      const fallback = parts.length > 1 ? parts.slice(1).join(",").trim() : "";
      const replacement = vars[name] !== undefined && vars[name] !== "" ? vars[name] : fallback;
      out += resolveVars(replacement, vars, depth + 1);
      i = end + 1;
    }
    return out;
  };

  const hasAttr = (el, name) => {
    if (name === "disabled") return Boolean(el.disabled) || el.getAttribute("disabled") !== null;
    if (name === "hidden") return Boolean(el.hidden) || el.getAttribute("hidden") !== null;
    return el.getAttribute(name) !== null;
  };

  const matchCompound = (el, part) => {
    let rest = part.trim();
    if (!rest) return null;
    let a = 0;
    let b = 0;
    let c = 0;
    if (rest.startsWith("*")) {
      rest = rest.slice(1);
    } else {
      const tm = /^[a-zA-Z][a-zA-Z0-9_-]*/.exec(rest);
      if (tm) {
        if (el.tagName.toLowerCase() !== tm[0].toLowerCase()) return null;
        c += 1;
        rest = rest.slice(tm[0].length);
      }
    }
    while (rest.length > 0) {
      if (rest.startsWith("#")) {
        const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || el.id !== m[1]) return null;
        a += 1;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith(".")) {
        const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || !el.classList.contains(m[1])) return null;
        b += 1;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith("[")) {
        const close = findClosing(rest, 1, "[", "]");
        const inner = rest.slice(1, close).trim();
        rest = rest.slice(close + 1);
        const eq = inner.indexOf("=");
        if (eq < 0) {
          if (!hasAttr(el, inner)) return null;
        } else {
          const attr = inner.slice(0, eq).trim();
          let expected = inner.slice(eq + 1).trim();
          if ((expected.startsWith('"') && expected.endsWith('"')) || (expected.startsWith("'") && expected.endsWith("'"))) {
            expected = expected.slice(1, -1);
          }
          if (el.getAttribute(attr) !== expected) return null;
        }
        b += 1;
      } else if (rest.startsWith("::")) {
        return null;
      } else if (rest.startsWith(":")) {
        const m = /^:([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m) return null;
        const pseudo = m[1].toLowerCase();
        rest = rest.slice(m[0].length);
        if (rest.startsWith("(")) {
          const close = findClosing(rest, 1, "(", ")");
          const arg = rest.slice(1, close).trim();
          rest = rest.slice(close + 1);
          if (pseudo === "not") {
            const subMatches = splitTopLevel(arg, ",").map((s) => matchCompound(el, s)).filter(Boolean);
            if (subMatches.length > 0) return null;
            const innerSpec = matchCompound(
              { tagName: "*", id: "", classList: { contains: () => true }, getAttribute: () => null, disabled: false, hidden: false },
              arg.replace(/[^#.[:\w-]+/g, ""),
            );
            const firstSpec = splitTopLevel(arg, ",").map((s) => {
              const sTrim = s.trim();
              if (sTrim === ":disabled") return [0, 1, 0];
              if (sTrim.startsWith("#")) return [1, 0, 0];
              if (sTrim.startsWith(".") || sTrim.startsWith("[") || sTrim.startsWith(":")) return [0, 1, 0];
              return [0, 0, 1];
            })[0];
            void innerSpec;
            a += firstSpec[0];
            b += firstSpec[1];
            c += firstSpec[2];
          } else if (pseudo === "is" || pseudo === "where") {
            const subMatches = splitTopLevel(arg, ",").map((s) => matchCompound(el, s)).filter(Boolean);
            if (subMatches.length === 0) return null;
            if (pseudo === "is") {
              subMatches.sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2]);
              a += subMatches[0][0];
              b += subMatches[0][1];
              c += subMatches[0][2];
            }
          } else {
            return null;
          }
        } else if (pseudo === "disabled") {
          if (!hasAttr(el, "disabled")) return null;
          b += 1;
        } else if (pseudo === "root") {
          if (el.tagName.toLowerCase() !== "html") return null;
          b += 1;
        } else {
          return null;
        }
      } else {
        return null;
      }
    }
    return [a, b, c];
  };

  const tokenizeComplex = (selector) => {
    const tokens = [];
    let buf = "";
    let pDepth = 0;
    let bDepth = 0;
    let quote = "";
    const flushBuf = () => {
      if (buf.trim()) tokens.push(buf.trim());
      buf = "";
    };
    for (let i = 0; i < selector.length; i++) {
      const ch = selector[i];
      if (quote) {
        buf += ch;
        if (ch === "\\" && i + 1 < selector.length) buf += selector[++i];
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        continue;
      }
      if (ch === "(") pDepth++;
      else if (ch === ")" && pDepth > 0) pDepth--;
      else if (ch === "[") bDepth++;
      else if (ch === "]" && bDepth > 0) bDepth--;
      if (pDepth === 0 && bDepth === 0) {
        if (ch === ">" || ch === "+" || ch === "~") {
          flushBuf();
          if (tokens[tokens.length - 1] === " ") tokens.pop();
          tokens.push(ch);
          continue;
        }
        if (/\s/.test(ch)) {
          flushBuf();
          const last = tokens[tokens.length - 1];
          if (last && last !== ">" && last !== "+" && last !== "~" && last !== " ") {
            tokens.push(" ");
          }
          continue;
        }
      }
      buf += ch;
    }
    flushBuf();
    if (tokens[tokens.length - 1] === " ") tokens.pop();
    return tokens;
  };

  const matchComplex = (el, selector) => {
    const tokens = tokenizeComplex(selector);
    if (tokens.length === 0) return null;
    const headSpec = matchCompound(el, tokens[tokens.length - 1]);
    if (!headSpec) return null;
    let [a, b, c] = headSpec;
    let cur = el;
    let idx = tokens.length - 2;
    while (idx >= 0) {
      let comb = tokens[idx];
      if (comb === " " && idx > 0 && (tokens[idx - 1] === ">" || tokens[idx - 1] === "+" || tokens[idx - 1] === "~")) {
        comb = tokens[--idx];
      }
      idx--;
      if (idx < 0) return null;
      const targetPart = tokens[idx];
      idx--;
      if (idx >= 0 && tokens[idx] === " " && idx > 0 && (tokens[idx - 1] === ">" || tokens[idx - 1] === "+" || tokens[idx - 1] === "~")) {
        // leave combinator handling for next iteration
      }
      if (comb === ">") {
        cur = cur.parentNode;
        if (!cur) return null;
        const sp = matchCompound(cur, targetPart);
        if (!sp) return null;
        a += sp[0];
        b += sp[1];
        c += sp[2];
      } else if (comb === " ") {
        let p = cur.parentNode;
        let matched = null;
        while (p) {
          const sp = matchCompound(p, targetPart);
          if (sp) {
            matched = sp;
            cur = p;
            break;
          }
          p = p.parentNode;
        }
        if (!matched) return null;
        a += matched[0];
        b += matched[1];
        c += matched[2];
      } else if (comb === "+" || comb === "~") {
        const siblings = cur.parentNode?.children ?? [];
        const pos = siblings.indexOf(cur);
        if (pos <= 0) return null;
        if (comb === "+") {
          const prev = siblings[pos - 1];
          const sp = matchCompound(prev, targetPart);
          if (!sp) return null;
          cur = prev;
          a += sp[0];
          b += sp[1];
          c += sp[2];
        } else {
          let matched = null;
          for (let s = pos - 1; s >= 0; s--) {
            const sp = matchCompound(siblings[s], targetPart);
            if (sp) {
              matched = sp;
              cur = siblings[s];
              break;
            }
          }
          if (!matched) return null;
          a += matched[0];
          b += matched[1];
          c += matched[2];
        }
      } else {
        return null;
      }
    }
    return [a, b, c];
  };

  const extractBorderColor = (val) => {
    if (val === "0" || val === "none") return "transparent";
    const parts = splitTopLevel(val, " ").map((s) => s.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      if (/^(#|rgb|rgba|hsl|hsla|transparent|currentcolor)/i.test(p)) return p;
    }
    return val;
  };

  const computeStyle = (el, rules, vars) => {
    const matched = [];
    for (const rule of rules) {
      const spec = matchComplex(el, rule.selector);
      if (spec) matched.push({ spec, order: rule.order, decls: rule.decls });
    }
    matched.sort((x, y) => x.spec[0] - y.spec[0] || x.spec[1] - y.spec[1] || x.spec[2] - y.spec[2] || x.order - y.order);
    const style = {};
    const imp = {};
    const apply = (k, v, isImp) => {
      if (imp[k] && !isImp) return;
      style[k] = v;
      if (isImp) imp[k] = true;
    };
    for (const m of matched) {
      for (const d of m.decls) {
        const val = resolveVars(d.val, vars).replace(/\s+/g, " ").trim();
        if (d.prop === "background") {
          apply("background", val, d.important);
          if (val === "none" || val === "transparent") {
            apply("background-image", "none", d.important);
            apply("background-color", "transparent", d.important);
          } else if (/gradient\(/i.test(val)) {
            apply("background-image", val, d.important);
            apply("background-color", "transparent", d.important);
          } else {
            apply("background-image", "none", d.important);
            apply("background-color", val, d.important);
          }
        } else if (d.prop === "background-image") {
          apply("background-image", val, d.important);
        } else if (d.prop === "background-color") {
          apply("background-color", val, d.important);
        } else if (d.prop === "border") {
          apply("border", val, d.important);
          apply("border-color", extractBorderColor(val), d.important);
        } else if (d.prop === "border-color") {
          apply("border-color", val, d.important);
        } else {
          apply(d.prop, val, d.important);
        }
      }
    }
    return style;
  };

  const parseColor = (raw) => {
    const s = raw.trim().toLowerCase();
    if (!s || s === "transparent" || s === "none") return { r: 0, g: 0, b: 0, a: 0 };
    if (s.startsWith("#")) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        return {
          r: parseInt(hex[0] + hex[0], 16),
          g: parseInt(hex[1] + hex[1], 16),
          b: parseInt(hex[2] + hex[2], 16),
          a: 1,
        };
      }
      if (hex.length === 6 || hex.length === 8) {
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
          a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
      }
    }
    const rgbm = /^rgba?\((.+)\)$/.exec(s);
    if (rgbm) {
      const nums = rgbm[1].replace(/\//g, ",").split(/[\s,]+/).filter(Boolean).map(Number);
      return { r: nums[0], g: nums[1], b: nums[2], a: nums.length >= 4 && !Number.isNaN(nums[3]) ? nums[3] : 1 };
    }
    throw new Error(`Unsupported CSS color: ${raw}`);
  };

  const compositeOver = (fg, bg) => {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
      a,
    };
  };

  const extractGradientStops = (gradVal) => {
    const idx = gradVal.toLowerCase().indexOf("linear-gradient(");
    if (idx < 0) return null;
    const close = findClosing(gradVal, idx + "linear-gradient(".length, "(", ")");
    const args = splitTopLevel(gradVal.slice(idx + "linear-gradient(".length, close), ",").map((s) => s.trim());
    const stops = [];
    for (let i = 0; i < args.length; i++) {
      if (i === 0 && (/^(to\s+|-?\d+(\.\d+)?(deg|rad|grad|turn))$/i.test(args[i]))) continue;
      const colorPart = args[i].replace(/\s+\d+(\.\d+)?%\s*$/, "").trim();
      stops.push(parseColor(colorPart));
    }
    return stops;
  };

  const paintedColorsForLayer = (layerRaw, backdrops) => {
    const layer = layerRaw.trim();
    if (!layer || layer === "none" || layer === "transparent") return backdrops;
    if (/^linear-gradient\(/i.test(layer)) {
      const stops = extractGradientStops(layer);
      const out = [];
      for (const bg of backdrops) {
        for (const stop of stops) out.push(compositeOver(stop, bg));
      }
      return out;
    }
    if (/gradient\(|url\(/i.test(layer)) return backdrops;
    const col = parseColor(layer);
    return backdrops.map((bg) => compositeOver(col, bg));
  };

  const paintedBackgrounds = (el, rules, vars) => {
    const chain = [];
    for (let cur = el; cur; cur = cur.parentNode) chain.unshift(cur);
    let colors = [parseColor(resolveVars("var(--bg-ink)", vars))];
    for (const node of chain) {
      if (node.tagName === "BODY") continue;
      const st = computeStyle(node, rules, vars);
      const bgVal = st["background-image"] && st["background-image"] !== "none" ? st["background-image"] : st["background-color"] || st.background || "";
      if (!bgVal || bgVal === "none" || bgVal === "transparent") continue;
      const layers = splitTopLevel(bgVal, ",").reverse();
      for (const layer of layers) {
        colors = paintedColorsForLayer(layer, colors);
      }
    }
    return colors;
  };

  const luminance = (c) => {
    const lin = (v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  };

  const contrastRatio = (fg, bg) => {
    const f = fg.a < 1 ? compositeOver(fg, bg) : fg;
    const l1 = luminance(f);
    const l2 = luminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const emberCss = readFileSync(new URL("../../canvas/static/theme/ember.css", import.meta.url), "utf8");
  const assistCss = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  const chatCss = readFileSync(new URL("./chat.css", import.meta.url), "utf8");
  const { rootVars, rules } = parseStylesheets([emberCss, assistCss, chatCss]);

  const { doc, host } = makeHost();
  const { fetch } = makeFakeFetch({});
  const panel = mountAssist(host, {
    screen: "operate",
    missionId: "m-1",
    fetch,
    doc,
    pollMs: 0,
    storage: makeMemoryStorage(),
  });
  await panel.ready;

  try {
    const form = host.querySelector(".assist-form");
    const chip = form.querySelector(".assist-steps-chip");
    const send = form.querySelector(".assist-send");
    assert.ok(chip && send);

    const themes = [
      { name: "ember dark", vars: rootVars },
      {
        name: "light theme",
        vars: {
          ...rootVars,
          "--bg-ink": "#fbf7f2",
          "--surface-1": "rgba(242, 232, 220, 0.9)",
          "--surface-2": "#efe3d5",
          "--inset": "#f6ede2",
          "--line-2": "rgba(28, 18, 13, 0.24)",
          "--text": "#1c120d",
          "--grad-btn": "linear-gradient(135deg, #f6bc62, #e07a4f)",
        },
      },
    ];

    for (const theme of themes) {
      send.disabled = false;
      const sendStyle = computeStyle(send, rules, theme.vars);
      const expectedGrad = resolveVars("var(--grad-btn)", theme.vars).replace(/\s+/g, " ").trim();
      const expectedSurface2 = resolveVars("var(--surface-2)", theme.vars).replace(/\s+/g, " ").trim();
      const expectedLine2 = resolveVars("var(--line-2)", theme.vars).replace(/\s+/g, " ").trim();
      const expectedText = resolveVars("var(--text)", theme.vars).replace(/\s+/g, " ").trim();

      if (chip.getAttribute("aria-pressed") !== "true") chip.click();
      assert.equal(chip.getAttribute("aria-pressed"), "true");
      const onStyle = computeStyle(chip, rules, theme.vars);
      assert.equal(onStyle["border-radius"], sendStyle["border-radius"], `${theme.name} ON border-radius matches Send`);
      assert.equal(onStyle["border-radius"], "8px", `${theme.name} ON border-radius is 8px`);
      assert.equal(onStyle["font-weight"], sendStyle["font-weight"], `${theme.name} ON font-weight matches Send`);
      assert.equal(onStyle["font-weight"], "600", `${theme.name} ON font-weight is 600`);
      assert.equal(onStyle.color, sendStyle.color, `${theme.name} ON color matches Send`);
      assert.equal(onStyle.color, expectedText, `${theme.name} ON color resolves from var(--text)`);
      const onBg = onStyle["background-image"] && onStyle["background-image"] !== "none" ? onStyle["background-image"] : onStyle.background;
      const sendBg = sendStyle["background-image"] && sendStyle["background-image"] !== "none" ? sendStyle["background-image"] : sendStyle.background;
      assert.equal(onBg, sendBg, `${theme.name} ON background matches active Send`);
      assert.equal(onBg, expectedGrad, `${theme.name} ON background resolves from var(--grad-btn)`);

      const onFg = parseColor(onStyle.color);
      for (const bg of paintedBackgrounds(chip, rules, theme.vars)) {
        const cr = contrastRatio(onFg, bg);
        assert.ok(cr >= 4.5, `${theme.name} ON contrast ${cr.toFixed(2)}:1 < 4.5:1`);
      }

      chip.click();
      assert.equal(chip.getAttribute("aria-pressed"), "false");
      const offStyle = computeStyle(chip, rules, theme.vars);
      assert.equal(offStyle["border-radius"], sendStyle["border-radius"], `${theme.name} OFF border-radius matches Send`);
      assert.equal(offStyle["border-radius"], "8px", `${theme.name} OFF border-radius is 8px`);
      assert.equal(offStyle["font-weight"], sendStyle["font-weight"], `${theme.name} OFF font-weight matches Send`);
      assert.equal(offStyle["font-weight"], "600", `${theme.name} OFF font-weight is 600`);
      assert.equal(offStyle.color, sendStyle.color, `${theme.name} OFF color matches Send`);
      assert.equal(offStyle.color, expectedText, `${theme.name} OFF color resolves from var(--text)`);
      const offBg = offStyle["background-color"] && offStyle["background-color"] !== "transparent" ? offStyle["background-color"] : offStyle.background;
      assert.equal(offBg, expectedSurface2, `${theme.name} OFF background resolves from var(--surface-2)`);
      assert.equal(offStyle["border-color"], expectedLine2, `${theme.name} OFF border-color resolves from var(--line-2)`);

      const offFg = parseColor(offStyle.color);
      for (const bg of paintedBackgrounds(chip, rules, theme.vars)) {
        const cr = contrastRatio(offFg, bg);
        assert.ok(cr >= 4.5, `${theme.name} OFF contrast ${cr.toFixed(2)}:1 < 4.5:1`);
      }

      chip.click();
    }
  } finally {
    panel.close();
  }
});
}

// ===== merged from static/assist-panel-r124.test.mjs =====
{
// R124 (Kheira v1.0.7): Agent Chat shows what the agent is doing, step by step ("verbose", on by default, /verbose on|off).
// A fake agent turn: opens a skill, calls two tools (one fails), waits for an approval; the lines come on the chat's own poll.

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

async function mount(a, storage = makeMemoryStorage()) {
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
    assert.match(t.host.querySelector(".assist-steps-toggle").textContent, /^Steps \(3\)$/);
    t.host.querySelector(".assist-steps-toggle").dispatch("click");
    assert.equal(t.lines().length, 7, "opened again");
    assert.equal(t.lines()[0], "typed into an item");
  } finally {
    a.finish();
    t.panel.close();
  }
});

test("R124: /verbose off hides every extra line, and the choice is remembered", async () => {
  const a = agent();
  const t = await mount(a);
  try {
    assert.equal(t.host.querySelector(".assist-verbose-toggle"), null, "Steps toggle button is removed");
    await t.submit("/verbose off");
    assert.equal(t.storage.getItem("trellis.assist.verbose:operate:m1"), "off");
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
    // remembered: a new mount with the same storage starts off; /verbose on turns it on again
    const t2 = await mount(agent(), t.storage);
    assert.equal(t2.host.querySelector(".assist-verbose-toggle"), null);
    await t2.submit("/verbose");
    assert.match(t2.host.textContent, /Steps are off\. Type \/verbose on or \/verbose off/);
    await t2.submit("/verbose on");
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
}

// ===== merged from static/assist-panel-r13.test.mjs =====
{
// v1.1.1 D13: Approving a plan opens a 150s live polling window (livePollMs) even when the server reports live: false,
// then falls back to idlePollMs once 150s has elapsed. Denying an approval does NOT open the live window.

async function flushPromises(turns = 20) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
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
}

// ===== merged from static/assist-panel-r148b.test.mjs =====
{
// R148(b) (Cheng: "the plan when approved should remain the chat and not disappear"): after Approve, Agent Chat keeps the plan message
// with every step and an "Approved at hh:mm" mark, both right after the click and after the next poll brings the server's text.
const PLAN = [
  "Plan for Changi departure (2 steps):",
  "1. Put Singapore Changi Airport in view\n   Machine: effibit01, in God's Eye View\n   Skill: \"Search and fly to a place\" with place: Singapore Changi Airport.\n   Done when: the place readout shows Singapore Changi Airport",
  "2. Track the chosen aircraft for 10 minutes\n   Machine: effibit01, in God's Eye View\n   App command: \"Get aircraft track\" (the app answers by itself, no clicks) with icao24: the id an earlier step found, run again at every check.\n   Done when: each answer has newer track points\n   Repeats: checks every 30 s for 10 min",
].join("\n\n");

const DECIDED = "2026-12-07T00:15:00.000Z";

function texts(root) {
  const out = [];
  const walk = (n) => {
    if (n?.classList?.contains?.("assist-msg-text")) out.push(n.textContent);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

test("R148(b): the approved plan stays in Agent Chat with every step and the time it was approved", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  doc.body.append(host);
  let state = "pending";
  let failNext = false;
  const serverText = () => (state === "pending" ? `${PLAN}\n\nApprove to run, Change to revise, or Cancel to stop.` : `Approved at ${hhmm(DECIDED)}. Running now.\n\n${PLAN}`);
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      // the poll right after the click does not get through: the panel's own text must already hold the whole plan
      if (failNext) {
        failNext = false;
        return { ok: false, status: 503, json: async () => ({}) };
      }
      const approval = { request_id: "plan:m1:r1", state, label: "", summary: PLAN, kind: "plan", wait_s: 900, deadline: 0, mission_id: "m1", revision: 1, ...(state !== "pending" ? { decided_at: DECIDED, decided_by: "cheng" } : {}) };
      return { ok: true, status: 200, json: async () => ({ messages: [{ msg_id: "ap-plan:m1:r1", role: "agent", text: serverText(), at: "2026-12-07T00:14:00.000Z", approval }] }) };
    }
    if (method === "POST" && url === "/mission/api/assist/approval") {
      state = "approved";
      failNext = true;
      return { ok: true, status: 200, json: async () => ({ request_id: "plan:m1:r1", state, decided_by: "cheng", decided_at: DECIDED }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));
  buttons(host).find((b) => b.textContent === "Approve").click();
  await new Promise((r) => setTimeout(r, 30));
  for (const when of ["right after the click (its poll failed)", "after the next poll brings the server's text"]) {
    const plan = texts(host).filter((t) => t.includes("Plan for Changi departure"));
    assert.equal(plan.length, 1, when);
    assert.ok(plan[0].startsWith(`Approved at ${hhmm(DECIDED)}. Running now.`), `${when}: ${plan[0].slice(0, 60)}`);
    assert.match(plan[0], /1\. Put Singapore Changi Airport in view\n   Machine: effibit01/, when);
    assert.match(plan[0], /App command: "Get aircraft track" .* with icao24: the id an earlier step found/, when);
    assert.match(plan[0], /Done when: each answer has newer track points/, when);
    assert.ok(!buttons(host).some((b) => b.textContent === "Approve"), "no buttons once approved");
    await panel?.refresh?.();
    await new Promise((r) => setTimeout(r, 20));
  }
});
}

// ===== merged from static/assist-panel-r163.test.mjs =====
{
// R163 (Kheira v1.0.12, Windows): "the new chat does not seem to clear the old messages". Cause: the node's New chat could not save
// the sessions file (EPERM), answered 500, and the window showed the error and kept the old messages. Now the window starts an empty
// chat whatever the node answers, and every history read and message after it names the new session, so the old messages cannot
// come back from a poll or a reload of the history.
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
}

// ===== merged from static/assist-panel-r165.test.mjs =====
{
// R165 (Cheng 7 Dec: "why can't i see the interaction of what the Kheira trying to do, the verbose is zero ... nothing on the chat").
// Agent Chat (mount of assist-panel.mjs) on the Operate page draws the mission's lines the node sends with the history
// (`mission_line`), asks again within seconds while the node says `live` (instead of every 12 s), shows a line that appears between
// two polls, never reads one aloud as a helper reply, and after New chat does not bring the old lines back.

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
}

// ===== merged from static/assist-panel-r181.test.mjs =====
{
// R181 (Kheira v1.0.20) review fix (t_92c8d907 finding 1, 3, 5): the chat panel (minion page, browser add-on side panel, overlord
// Agent Chat; all mountAssist) lets the owner send while an answer runs. Owner, 8 Dec: "the agent can go into a loop and stuck when i
// asked a few questions in a row". Before, Send was off and Enter did nothing while a POST was open, so the second question was never
// sent. Now each question is POSTed at once, drawn "waiting" while an earlier one is being answered (the server queue runs them in
// order), and each answer lands under its own question. A full waiting list (409) marks the line "not sent: too many waiting".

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
}

// ===== merged from static/assist-panel-r193.test.mjs =====
{
// v1.1.1 D18 (R193, Cheng 10 Dec verbatim: "the agent chat should have overlord, the mission chats (one for each mission that not yet
// achieve or deleted), the other machine agents chat."; 10 Dec bug: "15 Talk-to entries per old run, every step line labelled Chat agent").
// Agent Chat (assist-panel.mjs) draws GET assist/talk's `talk` list: Overlord, one entry per open mission, one per other machine. No task
// entries (the old runs' 15 tasks of GET chat/agents never show), no ids in any label or tooltip. A mission entry is that mission's chat; the
// Overlord entry is the chat with no mission. A mission's step lines are named '<machine> · run <n>', never 'Chat agent'.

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

// ---- v1.1.2 R198-C1 (docs/ux/v112/r198-spec.md 3b): Talk to and the page's mission, joined by kheira:mission-selected ----

/** The page around the chat: a window (EventTarget) and the header selector, whose value is the mission the page shows. */
function withPage(a, missionId = "m-1", name = "Changi departures") {
  const bus = new EventTarget();
  a.doc.defaultView = bus;
  const picker = a.doc.createElement("button");
  picker.id = "mission-picker";
  picker.value = missionId;
  picker.dataset.missionName = name;
  a.doc.body.append(picker);
  const events = [];
  bus.addEventListener("kheira:mission-selected", (ev) => events.push({ ...ev.detail }));
  const waiting = [];
  bus.addEventListener("kheira:missions-waiting", (ev) => waiting.push(ev.detail.missions));
  return { bus, picker, events, waiting };
}

test("R198-C1: a mission chat picked in Talk to selects that mission on the page (one event, source talk-to); Overlord and a machine do not", { timeout: 15_000 }, async () => {
  const n = node();
  const a = makeHost();
  const page = withPage(a);
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!talkSel(a.host));
    pick(a.host, "mission:m-2");
    await waitFor(() => talkSel(a.host)?.value === "mission:m-2");
    assert.deepEqual(page.events, [{ missionId: "m-2", source: "talk-to" }]);
    page.picker.value = "m-2"; // the page followed

    pick(a.host, "overlord");
    await waitFor(() => talkSel(a.host)?.value === "overlord");
    pick(a.host, "machine:n_zdccf6cctgfx3lto5fz4dih5q");
    assert.equal(p.getTalkTo(), "machine:n_zdccf6cctgfx3lto5fz4dih5q");
    assert.equal(page.events.length, 1, "Overlord and machines never move the page");
  } finally {
    p.close();
  }
});

test("R198-C1: Talk to ignores its own event and redraws its note on the page's (picker, chip, chat-words): no loop", { timeout: 15_000 }, async () => {
  const n = node();
  const a = makeHost();
  const page = withPage(a);
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => a.host.querySelector(".at-sync")?.dataset.sync === "same");
    assert.match(a.host.querySelector(".at-sync").textContent, /Chat and page are on the same mission: Changi departures/);
    page.bus.dispatchEvent(new CustomEvent("kheira:mission-selected", { detail: { missionId: "m-3", source: "talk-to" } }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(talkSel(a.host).value, "mission:m-1", "its own event opens nothing");
    assert.equal(page.events.length, 1, "and sends nothing back (the one event is the one sent here)");

    // the page moved by itself (the header list): the chat is not this page's mission any more, the note turns amber
    page.picker.value = "m-2";
    page.picker.dataset.missionName = "Bravo orders";
    page.bus.dispatchEvent(new CustomEvent("kheira:mission-selected", { detail: { missionId: "m-2", source: "picker" } }));
    const note = a.host.querySelector(".at-sync");
    assert.equal(note.dataset.sync, "diverged");
    assert.match(note.textContent, /Talking to Changi departures · mission page: Bravo orders/);
    assert.equal(note.querySelector(".at-sync-back").textContent, "Back to Bravo orders's chat");
    assert.equal(page.events.length, 2, "the page's event is not answered (the two are the ones sent here)");
    note.querySelector(".at-sync-back").click();
    await waitFor(() => talkSel(a.host)?.value === "mission:m-2");
    await waitFor(() => a.host.querySelector(".at-sync")?.dataset.sync === "same");
    assert.equal(page.events.length, 2, "the way back changes the chat only");
  } finally {
    p.close();
  }
});

test("R198-C1: a waiting mission is marked in Talk to, the closed pull-down shows 'N waiting', and the page hears which missions wait", { timeout: 15_000 }, async () => {
  const n = node();
  TALK[2].waiting = true;
  const a = makeHost();
  const page = withPage(a);
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!talkSel(a.host));
    const texts = optionsOf(a.host).map((o) => o.textContent);
    assert.ok(texts.includes("Bravo orders · waiting for you"), JSON.stringify(texts));
    for (const t of texts) assert.doesNotMatch(t, ID_RE);
    assert.equal(a.host.querySelector(".at-waiting").textContent, "1 waiting");
    assert.deepEqual(page.waiting.at(-1), [{ missionId: "m-2", name: "Bravo orders" }]);
    pick(a.host, "mission:m-2");
    await waitFor(() => talkSel(a.host)?.value === "mission:m-2");
    await waitFor(() => a.host.querySelector(".at-waiting")?.hidden !== false, "no badge while on the waiting mission's chat");
  } finally {
    delete TALK[2].waiting;
    p.close();
  }
});

test("R198-C1: a page without the header selector (the minion) draws no sync note", { timeout: 15_000 }, async () => {
  const n = node();
  const a = makeHost();
  const p = mountAssist(a.host, { screen: "operate", missionId: "m-1", fetch: n.fetch, doc: a.doc, pollMs: 20, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!talkSel(a.host));
    assert.equal(a.host.querySelector(".at-sync"), null);
  } finally {
    p.close();
  }
});
}

// ===== merged from static/assist_stream_r200.test.mjs =====
{
// R200 F5b: Agent Chat partial reply streaming (250 ms polling of GET /mission/api/assist/partial while a turn runs).

async function flushPromises(turns = 30) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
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

test("assist-panel mounts live .assist-status line and keeps .assist-thinking working", async () => {
  const ctx = await setupMount({ screen: "operate", missionId: "m1" });
  try {
    const statusEl = ctx.host.querySelector(".assist-status");
    assert.ok(statusEl, "expected .assist-status element");
    assert.equal(statusEl.hidden, true, "expected .assist-status hidden when idle");

    await ctx.submit("Start turn");
    assert.ok(ctx.host.querySelector(".assist-thinking"), "expected .assist-thinking to keep working");
    assert.equal(statusEl.hidden, false, "expected .assist-status visible when working");
    assert.match(statusEl.textContent, /Waiting for the model's reply/);
  } finally {
    ctx.cleanup();
  }
});
}

// ---- v1.3.0 Talk 1: VT1 voice status states ----

test("V13H VT1: Talk shows Starting voice... until ready, never Listening; hearing you shows Hearing you; error shows in red", async () => {
  const { doc, host } = makeHost();
  let capturedOpts = null;
  const createVoice = (vOpts) => {
    capturedOpts = vOpts;
    return {
      start: async () => {},
      stop: () => {},
      mute: () => {},
      say: () => [],
      interrupt: () => {},
    };
  };
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({
      status: 200,
      body: { available: true, stt: true, tts: false, langs: ["en", "zh"] },
    }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0, createVoice });
  try {
    await panel.ready;
    const talkBtn = host.querySelector(".assist-voice-talk");
    const muteBtn = host.querySelector(".assist-voice-mute");
    const statusEl = host.querySelector(".assist-voice-status");

    talkBtn.click();
    await settle();

    assert.ok(capturedOpts, "createVoice was called with options");
    assert.equal(talkBtn.getAttribute("aria-pressed"), "true");
    assert.equal(statusEl.hidden, false);
    assert.equal(statusEl.dataset.voiceState, "starting");
    assert.equal(statusEl.textContent, "Starting voice...");

    capturedOpts.onState("hearing you");
    assert.equal(statusEl.textContent, "Hearing you");
    assert.equal(statusEl.dataset.voiceState, "hearing you");

    capturedOpts.onState("listening");
    assert.equal(statusEl.textContent, "Listening");
    assert.equal(statusEl.dataset.voiceState, "listening");

    capturedOpts.onState("error", "Voice did not start on this machine. Try again.");
    assert.equal(statusEl.dataset.voiceState, "error");
    assert.equal(statusEl.textContent, "Voice did not start on this machine. Try again.");
    assert.equal(statusEl.hidden, false);
    assert.equal(muteBtn.hidden, true);
    assert.equal(talkBtn.getAttribute("aria-pressed"), "false");
  } finally {
    panel.close();
  }
});

test("V13H VT1: typed message finishing while still starting keeps Starting voice...", async () => {
  const { doc, host } = makeHost();
  const createVoice = () => ({
    start: async () => {},
    stop: () => {},
    mute: () => {},
    say: () => [],
    interrupt: () => {},
  });
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({
      status: 200,
      body: { available: true, stt: true, tts: false, langs: ["en", "zh"] },
    }),
    "POST /mission/api/assist": () => ({ status: 200, body: { msg_id: "r1", say: "ok" } }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0, createVoice });
  try {
    await panel.ready;
    const talkBtn = host.querySelector(".assist-voice-talk");
    const statusEl = host.querySelector(".assist-voice-status");

    talkBtn.click();
    await settle();
    assert.equal(statusEl.textContent, "Starting voice...");

    const input = host.querySelector(".assist-input");
    input.value = "hello";
    host.querySelector(".assist-form").dispatch("submit");
    await settle();

    assert.equal(statusEl.textContent, "Starting voice...");
  } finally {
    panel.close();
  }
});

test("V13I VT4: voice/status available prefetches voice assets without getUserMedia", async () => {
  const { doc, host } = makeHost();
  let getUserMediaCalls = 0;
  doc.defaultView = {
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          return { getTracks: () => [] };
        },
      },
    },
  };
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({
      status: 200,
      body: { available: true, stt: true, tts: false, langs: ["en", "zh"] },
    }),
    "GET /mission/api/voice/assets/bundle.min.js": () => ({ status: 200, body: "" }),
    "GET /mission/api/voice/assets/silero_vad_v5.onnx": () => ({ status: 200, body: "" }),
    "GET /mission/api/voice/assets/ort-wasm-simd-threaded.wasm": () => ({ status: 200, body: "" }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  try {
    await panel.ready;
    const urls = calls.map((c) => c.url);
    assert.ok(urls.includes("/mission/api/voice/assets/bundle.min.js"), "prefetched bundle.min.js");
    assert.ok(urls.includes("/mission/api/voice/assets/silero_vad_v5.onnx"), "prefetched silero_vad_v5.onnx");
    assert.ok(urls.includes("/mission/api/voice/assets/ort-wasm-simd-threaded.wasm"), "prefetched ort-wasm-simd-threaded.wasm");
    assert.equal(getUserMediaCalls, 0, "did not call getUserMedia");
  } finally {
    panel.close();
  }
});

test("V13Q: page Talk shows E_BUSY busy sentence in red when voice emits E_BUSY", async () => {
  const { doc, host } = makeHost();
  let capturedOpts = null;
  const createVoice = (vOpts) => {
    capturedOpts = vOpts;
    return {
      start: async () => {},
      stop: () => {},
      mute: () => {},
      say: () => [],
      interrupt: () => {},
    };
  };
  const { fetch } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({ status: 200, body: { messages: [] } }),
    "GET /mission/api/voice/status": () => ({
      status: 200,
      body: { available: true, stt: true, tts: false, langs: ["en", "zh"] },
    }),
  });
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0, createVoice });
  try {
    await panel.ready;
    const talkBtn = host.querySelector(".assist-voice-talk");
    const muteBtn = host.querySelector(".assist-voice-mute");
    const statusEl = host.querySelector(".assist-voice-status");

    talkBtn.click();
    await settle();

    assert.ok(capturedOpts, "createVoice was called with options");
    capturedOpts.onState("error", "Voice is busy right now. Try again in a moment.");
    capturedOpts.onError({ t: "error", code: "E_BUSY", message: "Voice is busy right now. Try again in a moment." });

    assert.equal(statusEl.dataset.voiceState, "error");
    assert.equal(statusEl.textContent, "Voice is busy: Talk is on in another Kheira window. Stop it there, then try again.");
    assert.equal(statusEl.hidden, false);
    assert.equal(muteBtn.hidden, true);
    assert.equal(talkBtn.getAttribute("aria-pressed"), "false");
  } finally {
    panel.close();
  }
});
