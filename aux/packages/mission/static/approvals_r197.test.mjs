// R197 (v1.1.2 D17): Apprentice step check (Approve / Change / Skip / Stop + pre-filled editable step box)
// and Operator start check ("Start this run on <machine>?" + Approve / Stop) in chat-cards.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import { test } from "node:test";

import { createChatApprovals, handleChatApprovalHttp, runApprovalMessage } from "../src/assist/approvals.ts";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { createRunApprovals } from "../src/trust/run_approvals.ts";
import { createChatCards } from "./chat-cards.mjs";

const NOW = Date.parse("2026-12-11T10:00:00Z");

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) await new Promise((r) => setTimeout(r, 0));
}

function setup(answer = () => json(404, {})) {
  const doc = new FakeDocument();
  const calls = [];
  let redraws = 0;
  let polls = 0;
  const errorLine = { textContent: "" };
  const doFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
    return answer(url, init);
  };
  const talk = { whoAnswered: () => ({ name: "Kheira", raw: "" }), targetForReply: () => null, friendlyText: (t) => t };
  const cards = createChatCards({
    doc,
    talk,
    doFetch,
    base: "/mission/api",
    nowMs: () => NOW,
    errorLine,
    isVerbose: () => true,
    isSending: () => false,
    redraw: () => { redraws++; },
    redo: () => {},
    applyPatch: () => {},
    holdLive: () => {},
    pollApprovals: async () => { polls++; },
  });
  return { doc, cards, calls, errorLine, get redraws() { return redraws; }, get polls() { return polls; } };
}

function stepMsg(overApproval = {}, overMsg = {}) {
  return {
    msg_id: "ap-run:1",
    role: "agent",
    text: "I need your approval before this step: Step 1 of 3: Click Live Flights. Approve, Change, Skip or Stop. You have 15 minutes to answer.",
    at: new Date(NOW - 5000).toISOString(),
    ...overMsg,
    approval: {
      request_id: "run:1",
      state: "pending",
      kind: "step",
      mode: "advisor",
      step: 1,
      steps: 3,
      step_text: "Click Live Flights",
      summary: "Step 1 of 3: Click Live Flights",
      choices: ["approve", "change", "skip", "deny"],
      expires_at: new Date(NOW + 14 * 60_000).toISOString(),
      ...overApproval,
    },
  };
}

function buttonLabels(root) {
  return root.querySelectorAll("button").map((b) => b.textContent);
}

function findButton(root, label) {
  return root.querySelectorAll("button").find((b) => b.textContent === label) ?? null;
}

test("R197: Apprentice step ask renders pre-filled .assist-step-input and Approve / Change / Skip / Stop; runApprovalMessage extracts step text", () => {
  const s = setup();
  const [item] = s.cards.render([stepMsg()]);
  const input = item.querySelector(".assist-step-input");
  assert.ok(input, "step edit box .assist-step-input is rendered");
  assert.ok(input.tagName === "TEXTAREA" || input.tagName === "INPUT", `expected textarea or input, got ${input.tagName}`);
  assert.equal(input.value, "Click Live Flights");
  const labels = buttonLabels(item);
  assert.deepEqual(labels, ["Approve", "Change", "Skip", "Stop"]);
  assert.ok(!labels.includes("Deny"), "step ask offers Stop, not Deny");

  const ra = createRunApprovals(() => new Date(NOW));
  const { approval } = ra.request({
    mission_id: "m1",
    task_id: "t1",
    minion: "effibit01",
    what: "Step 2 of 3: Select filter All",
    kind: "step",
    mode: "advisor",
    step: 2,
    steps: 3,
  });
  const fromRun = runApprovalMessage(approval);
  assert.equal(fromRun.approval.kind, "run");
  assert.equal(fromRun.approval.step_text, undefined);
  assert.deepEqual(fromRun.approval.choices, ["approve", "change", "skip", "deny"]);

  const [item2] = s.cards.render([fromRun]);
  const input2 = item2.querySelector(".assist-step-input");
  assert.ok(input2, "runApprovalMessage step ask renders .assist-step-input");
  assert.equal(input2.value, "Select filter All");
});

test("R197: editing .assist-step-input and clicking Change posts to /mission/api/assist/approval, closes card; blank text errors and posts nothing", async () => {
  const s = setup((url) => (
    url === "/mission/api/assist/approval"
      ? json(200, { request_id: "run:1", state: "changed", decided_at: new Date(NOW).toISOString(), decided_by: "owner" })
      : json(404, {})
  ));
  const msg = stepMsg();
  const [item] = s.cards.render([msg]);
  const input = item.querySelector(".assist-step-input");
  assert.ok(input, ".assist-step-input must exist");
  const changeBtn = item.querySelector(".assist-change");
  assert.ok(changeBtn, ".assist-change button must exist");

  input.value = "   ";
  input.dispatch("input");
  changeBtn.click();
  await flush();
  assert.ok(s.errorLine.textContent.trim().length > 0, "blank step text sets errorLine.textContent");
  assert.equal(s.calls.length, 0, "blank step text posts nothing");
  assert.equal(msg.approval.state, "pending");

  input.value = "Click Departures";
  input.dispatch("input");
  changeBtn.click();
  await flush();

  assert.deepEqual(s.calls, [
    {
      url: "/mission/api/assist/approval",
      method: "POST",
      body: { request_id: "run:1", decision: "change", note: "Click Departures" },
    },
  ]);
  assert.ok(!s.calls.some((c) => c.url.includes("/canvas/approvals/")), "never posts to /canvas/approvals/...");
  assert.equal(msg.approval.state, "changed");

  const [after] = s.cards.render([msg]);
  assert.equal(after.dataset.approval, "changed");
  assert.equal(after.querySelector(".assist-step-input"), null, "changed card removes edit box");
  assert.equal(after.querySelectorAll("button").length, 0, "changed card removes buttons");
});

test("R197: unsaved edits in .assist-step-input survive a redraw", () => {
  const s = setup();
  const msg = stepMsg();
  const [item] = s.cards.render([msg]);
  const input = item.querySelector(".assist-step-input");
  assert.ok(input, ".assist-step-input must exist");
  input.value = "Click Arrivals";
  input.dispatch("input");

  const [redrawn] = s.cards.render([structuredClone(msg)]);
  const inputAfter = redrawn.querySelector(".assist-step-input");
  assert.ok(inputAfter, ".assist-step-input still present after redraw");
  assert.equal(inputAfter.value, "Click Arrivals");
});

test("R197: Approve, Skip and Stop post expected decisions and render Skipped by you / Stopped by you notes", async () => {
  const sApprove = setup(() => json(200, { request_id: "run:1", state: "approved", decided_at: new Date(NOW).toISOString(), decided_by: "owner" }));
  const msgApprove = stepMsg({ request_id: "run:1" }, { msg_id: "ap-run:1" });
  const [itemApprove] = sApprove.cards.render([msgApprove]);
  const approveBtn = findButton(itemApprove, "Approve");
  assert.ok(approveBtn, "Approve button exists");
  approveBtn.click();
  await flush();
  assert.deepEqual(sApprove.calls, [
    { url: "/mission/api/assist/approval", method: "POST", body: { request_id: "run:1", decision: "approve" } },
  ]);
  assert.equal(msgApprove.approval.state, "approved");

  const sSkip = setup(() => json(200, { request_id: "run:2", state: "skipped", decided_at: new Date(NOW).toISOString(), decided_by: "owner" }));
  const msgSkip = stepMsg({ request_id: "run:2" }, { msg_id: "ap-run:2" });
  const [itemSkip] = sSkip.cards.render([msgSkip]);
  const skipBtn = findButton(itemSkip, "Skip");
  assert.ok(skipBtn, "Skip button exists");
  skipBtn.click();
  await flush();
  assert.deepEqual(sSkip.calls, [
    { url: "/mission/api/assist/approval", method: "POST", body: { request_id: "run:2", decision: "skip" } },
  ]);
  assert.equal(msgSkip.approval.state, "skipped");
  const [afterSkip] = sSkip.cards.render([msgSkip]);
  assert.match(afterSkip.querySelector(".assist-approval-note")?.textContent ?? "", /Skipped by you/);

  const sStop = setup(() => json(200, { request_id: "run:3", state: "denied", decided_at: new Date(NOW).toISOString(), decided_by: "owner" }));
  const msgStop = stepMsg({ request_id: "run:3" }, { msg_id: "ap-run:3" });
  const [itemStop] = sStop.cards.render([msgStop]);
  const stopBtn = findButton(itemStop, "Stop");
  assert.ok(stopBtn, "Stop button exists");
  stopBtn.click();
  await flush();
  assert.deepEqual(sStop.calls, [
    { url: "/mission/api/assist/approval", method: "POST", body: { request_id: "run:3", decision: "deny" } },
  ]);
  assert.equal(msgStop.approval.state, "denied");
  const [afterStop] = sStop.cards.render([msgStop]);
  assert.match(afterStop.querySelector(".assist-approval-note")?.textContent ?? "", /Stopped by you/);
});

test("R197: real HTTP round-trip from createChatCards through handleChatApprovalHttp resolves runApprovals with edit", async () => {
  const ra = createRunApprovals(() => new Date(NOW));
  const chat = createChatApprovals({
    runApprovals: ra,
    decide: async () => ({}),
    now: () => new Date(NOW),
  });
  const srv = http.createServer(async (req, res) => {
    if (await handleChatApprovalHttp(chat, req, res, () => "owner")) return;
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();
  try {
    const req = ra.request({
      mission_id: "m1",
      task_id: "t1",
      minion: "effibit01",
      what: "Step 1 of 2: Click Live Flights",
      kind: "step",
      mode: "advisor",
      step: 1,
      steps: 2,
      step_text: "Click Live Flights",
    });
    const doc = new FakeDocument();
    const errorLine = { textContent: "" };
    const talk = { whoAnswered: () => ({ name: "Kheira", raw: "" }), targetForReply: () => null, friendlyText: (t) => t };
    const cards = createChatCards({
      doc,
      talk,
      doFetch: globalThis.fetch,
      base: `http://127.0.0.1:${port}/mission/api`,
      nowMs: () => NOW,
      errorLine,
      isVerbose: () => true,
      isSending: () => false,
      redraw: () => {},
      redo: () => {},
      applyPatch: () => {},
      holdLive: () => {},
      pollApprovals: async () => {},
    });
    const [item] = cards.render(chat.messages());
    const input = item.querySelector(".assist-step-input");
    assert.ok(input, ".assist-step-input must exist on live server message");
    input.value = "Click Departures";
    input.dispatch("input");
    const changeBtn = item.querySelector(".assist-change");
    assert.ok(changeBtn, ".assist-change button must exist");
    changeBtn.click();

    assert.equal(await req.decision, "edit");
    assert.equal(ra.get(req.approval.id)?.edited_text, "Click Departures");
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test("R197: Operator start ask shows machine prompt with Approve / Stop and fallback 'this machine'", async () => {
  const s = setup(() => json(200, { request_id: "run:5", state: "denied", decided_at: new Date(NOW).toISOString(), decided_by: "owner" }));
  const startMsg = {
    msg_id: "ap-run:5",
    role: "agent",
    text: "I need your approval to do this: 3 steps: ...",
    at: new Date(NOW - 5000).toISOString(),
    approval: {
      request_id: "run:5",
      state: "pending",
      kind: "start",
      mode: "operator",
      minion: "effibit01",
      summary: "3 steps: ...",
      expires_at: new Date(NOW + 14 * 60_000).toISOString(),
    },
  };
  const [item] = s.cards.render([startMsg]);
  assert.ok(item.textContent.includes("Start this run on effibit01?"), `expected 'Start this run on effibit01?' in '${item.textContent}'`);
  assert.equal(item.querySelector(".assist-step-input"), null, "Operator start ask has no edit box");
  assert.deepEqual(buttonLabels(item), ["Approve", "Stop"]);

  findButton(item, "Stop").click();
  await flush();
  assert.deepEqual(s.calls, [
    { url: "/mission/api/assist/approval", method: "POST", body: { request_id: "run:5", decision: "deny" } },
  ]);

  const noNodeMsg = {
    msg_id: "ap-run:6",
    role: "agent",
    text: "I need your approval to do this: 3 steps: ...",
    at: new Date(NOW - 5000).toISOString(),
    approval: {
      request_id: "run:6",
      state: "pending",
      kind: "start",
      mode: "operator",
      summary: "3 steps: ...",
      expires_at: new Date(NOW + 14 * 60_000).toISOString(),
    },
  };
  const [item2] = s.cards.render([noNodeMsg]);
  assert.ok(item2.textContent.includes("Start this run on this machine?"), `expected 'Start this run on this machine?' in '${item2.textContent}'`);
  assert.equal(item2.querySelector(".assist-step-input"), null);
  assert.deepEqual(buttonLabels(item2), ["Approve", "Stop"]);
});

test("R197: expired step ask renders no edit box or buttons; plain run ask still renders Approve and Deny", () => {
  const s = setup();
  const expired = stepMsg({ expires_at: new Date(NOW - 1000).toISOString() });
  const [expiredItem] = s.cards.render([expired]);
  assert.equal(expiredItem.querySelector(".assist-step-input"), null, "expired step ask has no edit box");
  assert.equal(expiredItem.querySelectorAll("button").length, 0, "expired step ask has no buttons");

  const plainRun = {
    msg_id: "ap-run:8",
    role: "agent",
    text: "I need your approval to do this: Restart db.",
    at: new Date(NOW - 5000).toISOString(),
    approval: {
      request_id: "run:8",
      state: "pending",
      kind: "run",
      label: "Restart db",
      summary: "Restart db",
      expires_at: new Date(NOW + 14 * 60_000).toISOString(),
    },
  };
  const [plainItem] = s.cards.render([plainRun]);
  assert.equal(plainItem.querySelector(".assist-step-input"), null);
  assert.deepEqual(buttonLabels(plainItem), ["Approve", "Deny"]);
});

test("R197: assist-panel.css defines .assist-step-input, flex-wrap: wrap on .assist-approval-actions, and :focus-visible on approval buttons", () => {
  const css = readFileSync(new URL("./assist-panel.css", import.meta.url), "utf8");
  assert.match(css, /\.assist-step-input\b[^{]*\{[^}]+\}/, "assist-panel.css defines .assist-step-input");
  assert.match(css, /\.assist-approval-actions\b[^{]*\{[^}]*\bflex-wrap\s*:\s*wrap\b/, "assist-panel.css sets flex-wrap: wrap on .assist-approval-actions");
  assert.match(
    css,
    /(?:\.assist-approve|\.assist-deny|\.assist-change|\.assist-skip|\.assist-approval-actions\b[^,{]*):focus-visible/,
    "assist-panel.css defines :focus-visible on approval buttons",
  );
});
