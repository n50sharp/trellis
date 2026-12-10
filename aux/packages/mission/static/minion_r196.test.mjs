// v1.1.1 D20 (R196): the minion page picks a mission chat. Each assigned task names its mission in plain words (never its id once the
// name is known) and has a "Mission chat" button that opens that mission's chat in Agent Chat (the shared panel's setMission).
// Run through src/ui/minion_r196.static.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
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

test("each task names its mission and opens that mission's chat; a new mission shows on the next poll", async () => {
  const d = makeDom();
  let missions = [{ mission_id: "m-a", name: "Find flights", state: "running" }];
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions } }),
  });
  const opened = [];
  const mountAssist = () => ({ setMission: (id) => (opened.push(id), Promise.resolve()), close() {} });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, mountAssist, pollMs: 0 });
  await page.ready;
  let cards = d.list.querySelectorAll(".task-card");
  assert.match(cards[0].textContent, /Mission: Find flights/);
  assert.doesNotMatch(cards[0].textContent, /m-a/);
  const btn = cards[0].querySelector(".task-mission-chat");
  assert.ok(btn, "a Mission chat button");
  assert.equal(btn.textContent, "Mission chat");
  btn.click();
  assert.deepEqual(opened, ["m-a"]);
  assert.equal(page.state().chatMission, "m-a");
  // the task without a mission has no button
  assert.equal(cards[2].querySelector(".task-mission-chat"), null);

  missions = [...missions, { mission_id: "m-b", name: "Order paper", state: "running" }];
  await page.refresh();
  cards = d.list.querySelectorAll(".task-card");
  assert.match(cards[1].textContent, /Mission: Order paper/);
  cards[1].querySelector(".task-mission-chat").click();
  assert.deepEqual(opened, ["m-a", "m-b"]);
  assert.deepEqual(page.state().missions.map((m) => m.name), ["Find flights", "Order paper"]);
});

test("a node without the missions route keeps the task list as before", async () => {
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await page.ready;
  const cards = d.list.querySelectorAll(".task-card");
  assert.equal(cards.length, 3);
  assert.match(cards[0].textContent, /mission m-a/);
});
