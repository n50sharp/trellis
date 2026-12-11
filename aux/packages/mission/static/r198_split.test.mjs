// R198-0: "Talk to" (talk-to.mjs) and the chat log's cards (chat-cards.mjs) move out of assist-panel.mjs with no change in behaviour.
// The row and markup expectations below were read off the panel BEFORE the move, so they pass on both sides of it; the
// module, import and source-guard tests are red until the two new files exist.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";

const source = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const NEW_FILES = ["talk-to.mjs", "chat-cards.mjs"];

function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
const notFound = () => reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });

// ---- a. the two modules ----

test("R198-0: talk-to.mjs loads and exports createTalkTo", async () => {
  const talk = await import("./talk-to.mjs");
  assert.equal(typeof talk.createTalkTo, "function");
});

test("R198-0: chat-cards.mjs loads and exports createChatCards, approvalNote and approvalIsOpen", async () => {
  const cards = await import("./chat-cards.mjs");
  assert.equal(typeof cards.createChatCards, "function");
  assert.equal(typeof cards.approvalNote, "function");
  assert.equal(typeof cards.approvalIsOpen, "function");
});

test("R198-0: assist-panel.mjs imports talk-to.mjs and chat-cards.mjs", () => {
  const panel = source("assist-panel.mjs");
  for (const name of NEW_FILES) {
    assert.match(panel, new RegExp(`^import\\s[^;]*?\\sfrom\\s+"\\./${name.replace(".", "\\.")}";`, "m"), `assist-panel.mjs imports ./${name}`);
  }
});

test("R198-0: approvalNote and approvalIsOpen of assist-panel.mjs are the same functions as in chat-cards.mjs", async () => {
  const panel = await import("./assist-panel.mjs");
  const cards = await import("./chat-cards.mjs");
  assert.equal(typeof panel.approvalNote, "function");
  assert.equal(typeof panel.approvalIsOpen, "function");
  assert.equal(panel.approvalNote, cards.approvalNote);
  assert.equal(panel.approvalIsOpen, cards.approvalIsOpen);
});

// ---- b. Talk to ----

const ALPHA_KEY = "n_alphaalpha1234567";
const BETA_KEY = "n_betabetabe1234567";

function talkNode(talkAnswer, agents = []) {
  return async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist/talk")) return reply(200, talkAnswer);
    if (method === "GET" && url.endsWith("/chat/agents")) return reply(200, { agents });
    if (method === "GET" && url.startsWith("/mission/api/assist?")) return reply(200, { messages: [] });
    return notFound();
  };
}

const rowsOf = (el) => el.querySelectorAll("option").map((o) => [o.value, o.textContent, o.disabled, o.getAttribute("title")]);

/** The Talk to row's frame: the row, its one label field and the select in it. Returns the select. */
function assertTalkFrame(host) {
  const row = host.querySelector(".assist-talk");
  assert.equal(row.className, "assist-talk at-talk");
  assert.equal(row.getAttribute("aria-label"), "Talk to");
  assert.equal(row.hidden, false);
  assert.equal(row.children.length, 1);
  const field = row.children[0];
  assert.deepEqual([field.tagName, field.className], ["LABEL", "at-field"]);
  assert.deepEqual(field.children.map((c) => [c.tagName, c.className]), [["SPAN", "at-field-label"], ["SELECT", "at-select"]]);
  assert.equal(field.children[0].textContent, "Talk to");
  const sel = field.children[1];
  assert.equal(sel.getAttribute("aria-label"), "Talk to");
  return sel;
}

function pick(sel, value) {
  sel.value = value;
  sel.dispatch("change");
}

test("R198-0: Talk to draws the same rows for an R193 talk list; picking a machine names it in the input", async () => {
  const fetch = talkNode({
    talk: [
      { kind: "overlord", name: "Overlord" },
      { kind: "mission", name: "Changi departures", mission_id: "m-1", state: "running" },
      { kind: "mission", name: "Bravo orders", mission_id: "m-2", state: "failed" },
      { kind: "machine", name: "alpha-box", to: `machine:${ALPHA_KEY}`, online: true },
      { kind: "machine", name: "beta-box", to: `machine:${BETA_KEY}`, online: false },
    ],
    targets: [{ to: "mission", name: "Mission agent", kind: "mission" }],
    offline: [],
    overlord: { machine_name: "main-box", agent_name: "Kheira" },
  });
  const { doc, host } = makeHost();
  const p = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 0 });
  try {
    await p.ready;
    const sel = assertTalkFrame(host);
    assert.deepEqual(rowsOf(sel), [
      ["overlord", "Overlord", false, null],
      ["mission:m-1", "Changi departures", false, null],
      ["mission:m-2", "Bravo orders", false, null],
      [`machine:${ALPHA_KEY}`, "alpha-box", false, null],
      [`machine:${BETA_KEY}`, "beta-box - offline", true, null],
    ]);
    assert.equal(sel.querySelectorAll("optgroup").length, 0);
    assert.equal(sel.value, "mission:m-1");
    const input = host.querySelector(".assist-input");
    assert.equal(input.placeholder, "Ask how to fill this in…");
    pick(sel, `machine:${ALPHA_KEY}`);
    assert.equal(input.placeholder, "Message alpha-box…");
    assert.equal(p.getTalkTo(), `machine:${ALPHA_KEY}`);
    assert.equal(assertTalkFrame(host).value, `machine:${ALPHA_KEY}`);
  } finally {
    p.close();
  }
});

test("R198-0: Talk to draws the same rows for the older picker (no talk list); picking a machine names it in the input", async () => {
  const fetch = talkNode(
    {
      targets: [
        { to: "mission", name: "Mission agent", kind: "mission" },
        { to: `machine:${ALPHA_KEY}`, name: "alpha-box", kind: "machine", node: ALPHA_KEY, agent_name: "Hermes" },
      ],
      offline: [{ to: `machine:${BETA_KEY}`, name: "beta-box", kind: "machine", node: BETA_KEY }],
      overlord: { machine_name: "main-box", agent_name: "Kheira" },
    },
    [{ to: "t-1", task_id: "t-1", name: "alpha-box", machine: "minion", machine_name: "alpha-box", agent_name: "Scout", title: "Open the map", state: "running", running: true }],
  );
  const { doc, host } = makeHost();
  const p = mountAssist(host, { screen: "operate", missionId: "m-1", fetch, doc, pollMs: 0 });
  try {
    await p.ready;
    const sel = assertTalkFrame(host);
    assert.deepEqual(rowsOf(sel), [
      ["helper", "Kheira (main-box)", false, null],
      ["mission", "Mission agent (main-box)", false, null],
      [`machine:${ALPHA_KEY}`, "Hermes (alpha-box)", false, ALPHA_KEY],
      [`machine:${BETA_KEY}`, "Chat agent (beta-box) - offline", true, BETA_KEY],
      ["task:t-1", "Scout (alpha-box) - running", false, "Open the map"],
    ]);
    assert.deepEqual(sel.children.map((c) => c.tagName), ["OPTION", "OPTION", "OPTION", "OPTION", "OPTGROUP"]);
    const group = sel.children[4];
    assert.equal(group.className, "at-optgroup");
    assert.equal(group.getAttribute("label"), "Task agents");
    assert.deepEqual(group.children.map((o) => o.value), ["task:t-1"]);
    assert.equal(sel.value, "helper");
    const input = host.querySelector(".assist-input");
    assert.equal(input.placeholder, "Ask how to fill this in…");
    pick(sel, `machine:${ALPHA_KEY}`);
    assert.equal(input.placeholder, "Message alpha-box…");
    assert.equal(p.getTalkTo(), `machine:${ALPHA_KEY}`);
    assert.equal(assertTalkFrame(host).value, `machine:${ALPHA_KEY}`);
  } finally {
    p.close();
  }
});

// ---- c. approval cards ----

/** A DOM subtree as plain data: only what is set shows up. */
function shape(e) {
  const out = { tag: e.tagName, class: e.className };
  if (e.text) out.text = e.text;
  if (e.getAttribute("type") !== null) out.type = e.getAttribute("type");
  if (e.disabled) out.disabled = true;
  if (e.hidden) out.hidden = true;
  if (e.dataset.approval !== undefined) out.approval = e.dataset.approval;
  const placeholder = e.placeholder ?? e.getAttribute("placeholder");
  if (placeholder) out.placeholder = placeholder;
  if (e.children.length) out.children = e.children.map(shape);
  return out;
}

// local-time dates, so the clock in the message head reads 10:00 in every time zone
const SENT = new Date(2026, 11, 11, 10, 0, 0);
const NOW = SENT.getTime() + 30_000;
const EXPIRES = new Date(SENT.getTime() + 14 * 60_000);

async function renderApproval(kind, text) {
  const message = {
    msg_id: `ap-${kind}`,
    role: "agent",
    agentName: "alpha-box",
    text,
    at: SENT.toISOString(),
    approval: { request_id: `${kind}:1`, state: "pending", label: "Restart db", summary: "Restart db", kind, expires_at: EXPIRES.toISOString() },
  };
  const fetch = async (url) => (url === "/mission/api/assist?screen=operate" ? reply(200, { messages: [message] }) : notFound());
  const { doc, host } = makeHost();
  const p = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0, now: () => NOW });
  try {
    await p.ready;
    const log = host.querySelector(".assist-log");
    assert.equal(log.children.length, 1, "one message in the log");
    return shape(log.children[0]);
  } finally {
    p.close();
  }
}

const HEAD = {
  tag: "DIV",
  class: "assist-msg-from at-row",
  children: [
    { tag: "SPAN", class: "sd", text: "●" },
    { tag: "SPAN", class: "nm", text: "alpha-box" },
    { tag: "SPAN", class: "t", text: "10:00" },
  ],
};
const NOTE = { tag: "P", class: "assist-approval-note", text: "Runs out of time in 14 minutes." };

test("R198-0: a pending tool approval card has the same markup (Approve / Deny)", async () => {
  assert.deepEqual(await renderApproval("tool", "May I restart the database?"), {
    tag: "DIV",
    class: "assist-msg assist-msg-agent assist-msg-approval",
    approval: "pending",
    children: [
      HEAD,
      { tag: "P", class: "assist-msg-text", text: "May I restart the database?" },
      NOTE,
      {
        tag: "DIV",
        class: "assist-approval-actions",
        children: [
          { tag: "BUTTON", class: "btn assist-approve", text: "Approve", type: "button" },
          { tag: "BUTTON", class: "btn assist-deny", text: "Deny", type: "button" },
        ],
      },
    ],
  });
});

test("R198-0: a pending plan approval card has the same markup (Approve / Change / Cancel and the hidden change form)", async () => {
  assert.deepEqual(await renderApproval("plan", "Here is my plan: restart the database."), {
    tag: "DIV",
    class: "assist-msg assist-msg-agent assist-msg-approval",
    approval: "pending",
    children: [
      HEAD,
      { tag: "P", class: "assist-msg-text", text: "Here is my plan: restart the database." },
      NOTE,
      {
        tag: "DIV",
        class: "assist-approval-actions",
        children: [
          { tag: "BUTTON", class: "btn assist-approve", text: "Approve", type: "button" },
          { tag: "BUTTON", class: "btn assist-change", text: "Change", type: "button" },
          { tag: "BUTTON", class: "btn assist-cancel", text: "Cancel", type: "button" },
        ],
      },
      {
        tag: "FORM",
        class: "assist-change-form",
        hidden: true,
        children: [
          { tag: "INPUT", class: "assist-change-input", type: "text", placeholder: "What should change?" },
          { tag: "BUTTON", class: "btn assist-change-send", text: "Send", type: "submit" },
        ],
      },
    ],
  });
});

// ---- d. source guards ----

/** The string literals of a module (comments skipped). */
function stringLiterals(src) {
  const tokens = src.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g) ?? [];
  return tokens.filter((t) => !t.startsWith("/"));
}

for (const name of NEW_FILES) {
  test(`R198-0: ${name} writes no HTML strings, keeps no browser storage, no live feed, no machine or old product name`, () => {
    const src = source(name);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/);
    assert.doesNotMatch(src, /localStorage/);
    assert.doesNotMatch(src, /live-feed\.mjs/);
    assert.doesNotMatch(src, /ryzen/i);
    assert.deepEqual(stringLiterals(src).filter((s) => /\bTrellis\b/.test(s)), [], "no visible 'Trellis' text");
  });
}
