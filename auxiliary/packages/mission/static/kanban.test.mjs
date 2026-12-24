// T109 kanban.mjs tests with a fake DOM (run through src/kanban/static.test.ts, which the package test glob picks up).
import assert from "node:assert/strict";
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

// Mission cards on the board: card number, machine, gate chips, "waits for" line.
const missionCard = (over = {}) => ({
  task_id: "c1", title: "find the route", minion: "m1", app: "App A", state: "running", degraded: false, progress: "", last_step: "",
  card_no: 1, cards: 2, gates: [{ id: "G1", says: "route shown on the page" }], ...over,
});
const renderIn = (column, card) => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");
  renderBoard(el, { mission_id: "M1", columns: { [column]: [card] }, minions: [] }, { doc, navigate: () => {} });
  return el.querySelector(".kanban-card");
};

test("mission cards: the card says which card of how many it is, its machine and its app", () => {
  const card = renderIn("in_progress", missionCard());
  const no = card.querySelector(".kanban-card-no");
  assert.equal(no?.tagName, "SPAN");
  assert.equal(no.textContent, "Card 1 of 2");
  const machine = card.querySelector(".kanban-minion");
  assert.equal(machine.tagName, "BUTTON");
  assert.equal(machine.textContent, "m1");
  assert.equal(card.querySelector(".kanban-machine"), null);
  assert.equal(card.querySelector(".kanban-app").textContent, "App A");
});

test("mission cards: a card no machine has yet says 'any machine'", () => {
  const card = renderIn("todo", missionCard({ minion: null, state: "ready" }));
  const machine = card.querySelector(".kanban-machine");
  assert.equal(machine?.tagName, "SPAN");
  assert.equal(machine.textContent, "any machine");
  assert.equal(card.querySelector(".kanban-minion"), null);
});

test("mission cards: one chip per gate, with its mark and its plain-words title", () => {
  const gates = [
    { id: "G1", says: "route shown on the page", met: "yes" },
    { id: "G2", says: "time shown", met: "no" },
    { id: "G3", says: "price shown", met: "unsure" },
    { id: "G4", says: "map saved" },
  ];
  const chips = renderIn("needs_you", missionCard({ state: "review", gates })).querySelectorAll(".kanban-gate");
  assert.deepEqual(
    chips.map((c) => [c.tagName, c.classList.contains("kanban-badge"), c.textContent, c.getAttribute("title")]),
    [
      ["SPAN", true, "✓ route shown on the page", "Done"],
      ["SPAN", true, "✗ time shown", "Not done"],
      ["SPAN", true, "? price shown", "Not sure"],
      ["SPAN", true, "map saved", "Not checked yet"],
    ],
  );
});

test("mission cards: a To do card says which cards it waits for", () => {
  for (const [waits_for, text] of [[[1], "waits for card 1"], [[1, 2], "waits for cards 1 and 2"], [[1, 2, 3], "waits for cards 1, 2 and 3"]]) {
    const p = renderIn("todo", missionCard({ state: "todo", card_no: 4, cards: 4, waits_for })).querySelector(".kanban-waits");
    assert.equal(p?.tagName, "P");
    assert.equal(p.textContent, text);
  }
  for (const column of ["assigned", "in_progress", "needs_you", "done"]) {
    assert.equal(renderIn(column, missionCard({ waits_for: [1] })).querySelector(".kanban-waits"), null, column);
  }
});

test("mission cards: markup in a gate's words stays text", () => {
  const says = '<img src=x onerror="alert(1)"><b>bold</b>';
  const card = renderIn("needs_you", missionCard({ gates: [{ id: "G1", says, met: "yes" }] }));
  const chip = card.querySelector(".kanban-gate");
  assert.equal(chip?.textContent, `✓ ${says}`);
  assert.equal(chip.children.length, 0);
  assert.equal(card.querySelector("img"), null);
  assert.equal(card.querySelector("b"), null);
  assert.equal([card, ...card.all()].reduce((n, e) => n + e.innerHTMLWrites, 0), 0);
});

test("mission cards: a task that is not a card shows no card number, machine line, gates or waits", () => {
  assert.ok(renderIn("todo", missionCard()).querySelector(".kanban-card-no"), "a card task does");
  const card = renderIn("todo", { task_id: "t", title: "plain", minion: null, app: "App A", state: "todo", degraded: false, progress: "", last_step: "" });
  for (const cls of [".kanban-card-no", ".kanban-machine", ".kanban-gate", ".kanban-waits"]) assert.equal(card.querySelector(cls), null, cls);
});
