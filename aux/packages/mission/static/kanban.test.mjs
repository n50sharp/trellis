// T109 kanban.mjs tests with a fake DOM (run through src/kanban/static.test.ts, which the package test glob picks up).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { canvasHref, chatHref, mountKanban, renderBoard } from "./kanban.mjs";

const board = {
  mission_id: "M1",
  columns: {
    todo: [{ task_id: "t1", title: "plan", minion: null, app: "App A", state: "ready", degraded: false, progress: "", last_step: "" }],
    assigned: [],
    in_progress: [
      { task_id: "t2", title: "<b>watch</b>", minion: "m1", app: "App A", state: "running", degraded: true, progress: "step 3", last_step: "click Search", pane_id: "p 7" },
    ],
    needs_you: [
      { task_id: "t3", title: "gap", minion: "m2", app: "App B", state: "blocked", block_reason: "capability_gap", degraded: false, progress: "", last_step: "", msg_id: "msg-1" },
    ],
    done: [],
  },
  minions: [
    { minion: "m1", online: false, heartbeat_age_ms: 90000, current_task: "t2" },
    { minion: "m2", online: true, heartbeat_age_ms: 10, current_task: null },
  ],
};

test("renders five columns with cards; text stays text", () => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderBoard(el, board, { doc, navigate: () => {} });
  const cols = el.querySelectorAll(".kanban-col").map((c) => c.dataset.column);
  assert.deepEqual(cols, ["todo", "assigned", "in_progress", "needs_you", "done"]);
  const t2 = el.querySelectorAll(".kanban-card").find((c) => c.dataset.taskId === "t2");
  assert.match(t2.textContent, /<b>watch<\/b>/);
  assert.ok(t2.querySelector(".kanban-degraded"));
  assert.equal(el.all().reduce((n, e) => n + e.innerHTMLWrites, 0), 0);
});

test("one click on a card or a minion name opens /canvas/?pane=<pane_id>", () => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  const went = [];
  renderBoard(el, board, { doc, navigate: (h) => went.push(h) });
  el.querySelectorAll(".kanban-card").find((c) => c.dataset.taskId === "t2").click();
  el.querySelector(".kanban-minion").click(); // the m1 chip in the minion strip
  assert.deepEqual(went, [canvasHref("p 7"), canvasHref("p 7")]);
  assert.equal(canvasHref("p 7"), "/canvas/?pane=p%207");
});

test("a Needs-you card links to its chat message", () => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderBoard(el, board, { doc, navigate: () => {} });
  const link = el.querySelector(".kanban-chat-link");
  assert.equal(link.href, chatHref("msg-1"));
  assert.equal(link.href, "#msg-msg-1");
});

test("mountKanban fetches the board and re-renders on an SSE kanban event", async () => {
  const doc = new FakeDocument();
  const el = doc.createElement("section");
  const keep = doc.createElement("p");
  el.append(keep);
  const urls = [];
  let es;
  class FakeES {
    constructor(u) {
      urls.push(u);
      this.l = {};
      es = this;
    }
    addEventListener(t, fn) {
      this.l[t] = fn;
    }
    close() {}
  }
  const fetch = async (u) => {
    urls.push(u);
    return { ok: true, json: async () => board };
  };
  const k = mountKanban(el, { missionId: "M1", fetch, EventSource: FakeES, navigate: () => {} });
  await k.ready;
  assert.deepEqual(urls, ["/mission/api/stream", "/mission/api/M1/kanban"]);
  assert.equal(el.children[0], keep, "existing content kept");
  assert.equal(el.querySelectorAll(".kanban-card").length, 3);
  const next = { ...board, columns: { ...board.columns, done: [{ ...board.columns.todo[0], state: "done" }], todo: [] } };
  es.l.kanban({ data: JSON.stringify({ ...next, mission_id: "other" }) });
  assert.equal(el.querySelector(".kanban-col-done").querySelectorAll(".kanban-card").length, 0);
  es.l.kanban({ data: JSON.stringify(next) });
  assert.equal(el.querySelector(".kanban-col-done").querySelectorAll(".kanban-card").length, 1);
});

test("kanban.mjs and tabs.mjs never use innerHTML", () => {
  for (const f of ["kanban.mjs", "tabs.mjs", "tabs-builtin.mjs"]) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML/, f);
  }
});

test("R87: a card blocked on a cap shows the plain line instead of 'blocked: wall_cap'", () => {
  const line = "Ran out of time on step 2 of 5 (Fill in the form) after 50 minutes";
  const b = { ...board, columns: { ...board.columns, needs_you: [{ task_id: "t4", title: "run", minion: "m2", app: "App B", state: "blocked", block_reason: "wall_cap", block_detail: line, degraded: false, progress: "", last_step: "" }] } };
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderBoard(el, b, { doc, navigate: () => {} });
  const card = el.querySelectorAll(".kanban-card").find((c) => c.dataset.taskId === "t4");
  assert.match(card.textContent, /Ran out of time on step 2 of 5 \(Fill in the form\) after 50 minutes/);
  assert.doesNotMatch(card.textContent, /wall_cap/);
});

test("R87: a block without a plain line shows today's 'blocked: reason'", () => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderBoard(el, board, { doc, navigate: () => {} });
  const card = el.querySelectorAll(".kanban-card").find((c) => c.dataset.taskId === "t3");
  assert.match(card.textContent, /blocked: capability_gap/);
});

test("R147 / R161: a card with steps lists each plan step as one short line; skill, inputs, Done when sit in a closed Details", async () => {
  const { planSteps } = await import("./kanban.mjs");
  const withSteps = {
    ...board,
    columns: {
      ...board.columns,
      todo: [
        {
          task_id: "t9", title: "plan", minion: "m1", app: "App A", state: "ready", degraded: false, progress: "", last_step: "",
          steps: [
            { step_no: 1, instruction: "Put Changi in view", line: "Step 1: Put Changi in view (skill: Search and fly to a place)", way: 'Skill: "Search and fly to a place" with place: Changi.', done_when: "The map shows Changi", goal: "see Changi" },
            { step_no: 2, instruction: "Watch it", line: "Step 2: Watch it for 10 min", way: "No skill: the agent works the page itself.", done_when: "newer points", repeats: "checks every 30 s for 10 min" },
            { step_no: 3, instruction: "Say it", line: "Step 3: Say it" },
          ],
        },
      ],
    },
  };
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderBoard(el, withSteps, { doc, navigate: () => {} });
  const card = el.querySelectorAll(".kanban-card").find((c) => c.dataset.taskId === "t9");
  const lis = card.querySelectorAll(".kanban-plan-step");
  assert.equal(lis.length, 3);
  // by default: the short line only (the details are inside a Details element the owner opens)
  const words = lis.map((li) => li.querySelector(".kanban-plan-step-words").textContent);
  assert.deepEqual(words, ["Step 1: Put Changi in view (skill: Search and fly to a place)", "Step 2: Watch it for 10 min", "Step 3: Say it"]);
  const details = lis.map((li) => li.querySelector(".kanban-plan-step-details"));
  assert.ok(details[0] && details[1], "steps that have detail get a Details element");
  assert.equal(details[2], null, "a step with no detail gets none");
  assert.match(details[0].textContent, /Skill: "Search and fly to a place" with place: Changi\./);
  assert.match(details[0].textContent, /Goal: see Changi/);
  assert.match(details[0].textContent, /Done when: The map shows Changi/);
  assert.match(details[1].textContent, /Repeats: checks every 30 s for 10 min/);
  assert.equal(card.querySelectorAll(".kanban-plan-steps").length, 1);
  // an older server without `line`: "Step n: words"
  const old = planSteps(doc, [{ step_no: 4, instruction: "Do it" }]);
  assert.match(old.textContent, /Step 4: Do it/);
  // a card without steps gets no list; planSteps(null) is null
  assert.equal(el.querySelectorAll(".kanban-card").find((c) => c.dataset.taskId === "t2").querySelector(".kanban-plan-steps"), null);
  assert.equal(planSteps(doc, undefined), null);
  assert.equal(planSteps(doc, []), null);
});
