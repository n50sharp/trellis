// v1.1.1 D20 (R196) + R198-E: the mission chat of a minion lives in Agent Chat's Talk to, not in a per-task link.
// Each assigned task names its mission in plain words (never an id) and carries no "Mission chat" button; Talk to lists the
// machine's own chat and one entry per open mission (GET /mission/api/assist/talk), and picking one reads GET /mission/api/assist?mission_id=<id>.
// Run through src/ui/minion_r196.static.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";

function makeDom() {
  const doc = new FakeDocument();
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
    return el;
  };
  return { doc, list: add("ul", "tasks-list"), empty: add("p", "tasks-empty"), count: add("span", "tasks-count"), assistSlot: add("div", "assist-slot") };
}

function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method });
    const out = handlers[`${method} ${url}`]?.() ?? { status: 404, body: {} };
    return { ok: out.status < 400, status: out.status, json: async () => out.body };
  };
  fn.calls = calls;
  return fn;
}

const TASKS = [
  { task_id: "ta", title: "Open the map", state: "running", mission_id: "m-a" },
  { task_id: "tb", title: "Open the order list", state: "running", mission_id: "m-b" },
  { task_id: "tc", title: "Old job", state: "done" },
];

async function waitFor(fn, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("each task names its mission in words, has no Mission chat button and no id; a new mission shows on the next poll", async () => {
  const d = makeDom();
  let missions = [{ mission_id: "m-a", name: "Find flights", state: "running" }];
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, mountAssist: () => ({ close() {} }), pollMs: 0 });
  await page.ready;
  let cards = d.list.querySelectorAll(".task-card");
  assert.match(cards[0].textContent, /Mission: Find flights/);
  assert.equal(cards[0].querySelector(".task-mission-chat"), null, "the mission chat is in Talk to, not a task button");
  assert.equal(d.list.querySelectorAll(".task-mission-chat").length, 0);
  assert.doesNotMatch(d.list.textContent, /Mission chat/);
  for (const c of cards) assert.doesNotMatch(c.textContent, /\bm-[ab]\b|\bt[abc]\b/, "no raw id on a card");
  assert.doesNotMatch(cards[0].textContent, /m-a/);
  // a task without a mission names none
  assert.doesNotMatch(cards[2].textContent, /Mission/);

  missions = [...missions, { mission_id: "m-b", name: "Order paper", state: "running" }];
  await page.refresh();
  cards = d.list.querySelectorAll(".task-card");
  assert.match(cards[1].textContent, /Mission: Order paper/);
  assert.deepEqual(page.state().missions.map((m) => m.name), ["Find flights", "Order paper"]);
  assert.equal("openMissionChat" in page, false, "the page handle has no per-task chat opener");
  assert.equal("chatMission" in page.state(), false);
  page.close();
});

test("the mission chat exists in Agent Chat's Talk to: the mission is listed by name and picking it reads that mission's chat", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  const gets = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist/talk")) {
      return reply(200, {
        talk: [
          { kind: "overlord", name: "This machine" },
          { kind: "mission", name: "Find flights", mission_id: "m-a", state: "running" },
        ],
        targets: [],
        offline: [],
      });
    }
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      gets.push(url);
      return reply(200, { messages: [], session_id: "s1", live: true });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  const p = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!host.querySelector(".at-select"));
    const sel = host.querySelector(".at-select");
    const opts = sel.querySelectorAll("option");
    assert.deepEqual(opts.map((o) => o.textContent), ["This machine", "Find flights"]);
    for (const o of opts) assert.doesNotMatch(o.textContent, /m-a|mission:/);
    sel.value = "mission:m-a";
    sel.dispatch("change");
    await waitFor(() => gets.some((u) => new URL(u, "http://x").searchParams.get("mission_id") === "m-a"));
  } finally {
    p.close();
  }
});

test("minion-operate.mjs keeps no Mission chat button and hands Agent Chat its slot", async () => {
  const src = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /task-mission-chat|Mission chat/);
  const d = makeDom();
  let mounted;
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: fakeFetch({}),
    pollMs: 0,
    mountAssist: (el, o) => ((mounted = { el, o }), { close() {} }),
  });
  await page.ready;
  assert.equal(mounted.el, d.assistSlot);
  assert.equal(mounted.o.screen, "operate");
  page.close();
});

test("a node without the missions route keeps the task list, and says the mission name is not known yet instead of showing an id", async () => {
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await page.ready;
  const cards = d.list.querySelectorAll(".task-card");
  assert.equal(cards.length, 3);
  assert.match(cards[0].textContent, /Mission: name not known yet/);
  assert.doesNotMatch(cards[0].textContent, /m-a/);
  page.close();
});
