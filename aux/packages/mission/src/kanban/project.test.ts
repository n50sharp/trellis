// Kanban projection tests (spec 009 decision 6 column map, scenario 4).
import assert from "node:assert/strict";
import { test } from "node:test";

import { COLUMNS, KanbanProjection, columnOf, projectKanban, type KanbanEvent } from "./project.ts";

const T0 = Date.parse("2026-11-24T10:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const app = { app_id: "app-a", name: "Example app", source: "web", origin: "https://app.example" };

let seq = 0;
const ev = (kind: string, payload: Record<string, unknown>, s = 0): KanbanEvent => ({ seq: ++seq, event_id: `e${seq}`, kind, ts: at(s), payload });
const create = (task_id: string, extra: Record<string, unknown> = {}) =>
  ev("task_assigned", { task_id, idempotency_key: task_id, title: `do ${task_id}`, assignee: "minion:m1", mission_id: "M1", app, ...extra });
const claim = (task_id: string, by = "m1", s = 0) => ev("task_claimed", { task_id, run_id: `r-${task_id}`, claimed_by: by }, s);
const progress = (task_id: string, text: string, s = 0) => ev("task_progress", { task_id, run_id: `r-${task_id}`, text }, s);

/** One task per task state plus the chat/approval and final-block cases; expected column per task. */
function recorded(): { events: KanbanEvent[]; want: Record<string, string> } {
  const events: KanbanEvent[] = [
    create("t-todo", { parents: ["t-done"] }),
    create("t-ready"),
    create("t-claimed"), claim("t-claimed"),
    create("t-running"), claim("t-running"), progress("t-running", "x".repeat(300), 1),
    ev("pane_action", { pane_id: "p-7", task_id: "t-running", mission_id: "M1", summary: "click Search", kind: "click" }),
    create("t-blocked"), claim("t-blocked"), ev("task_blocked", { task_id: "t-blocked", run_id: "r-t-blocked", block_reason: "capability_gap" }),
    create("t-change"), ev("task_blocked", { task_id: "t-change", block_reason: "needs_change" }),
    create("t-final"), ev("task_blocked", { task_id: "t-final", block_reason: "failure_breaker", final: true }),
    create("t-returned"), claim("t-returned"), ev("task_result", { task_id: "t-returned", run_id: "r-t-returned", outcome: "returned" }),
    create("t-review"), claim("t-review"), ev("task_result", { task_id: "t-review", run_id: "r-t-review", outcome: "review" }),
    create("t-accepted"), claim("t-accepted"), ev("task_result", { task_id: "t-accepted", outcome: "review" }), ev("task_result", { task_id: "t-accepted", outcome: "accepted" }),
    create("t-done"), claim("t-done"), ev("task_result", { task_id: "t-done", run_id: "r-t-done", outcome: "done" }),
    create("t-approval"), claim("t-approval"), progress("t-approval", "waiting"),
    ev("approval_requested", { request_id: "req-1", task_id: "t-approval", msg_id: "msg-9" }),
    create("t-other", { mission_id: "M2", assignee: "minion:m2" }),
  ];
  const want = {
    "t-todo": "todo", "t-ready": "todo", "t-claimed": "assigned", "t-running": "in_progress",
    "t-blocked": "needs_you", "t-change": "needs_you", "t-returned": "needs_you", "t-review": "needs_you",
    "t-approval": "needs_you", "t-final": "done", "t-accepted": "done", "t-done": "done",
  };
  return { events, want };
}

test("every task state lands in exactly one column", () => {
  const { events, want } = recorded();
  const board = projectKanban(events, "M1", { now: () => T0 + 2000 });
  const seen = new Map<string, string>();
  for (const col of COLUMNS) {
    for (const c of board.columns[col]) {
      assert.ok(!seen.has(c.task_id), `${c.task_id} in two columns`);
      seen.set(c.task_id, col);
    }
  }
  assert.deepEqual(Object.fromEntries(seen), want);
  assert.ok(!seen.has("t-other"), "another mission's task stays off this board");
});

test("a card carries minion, app, last progress (200 chars), last pane step and pane id", () => {
  const { events } = recorded();
  const board = projectKanban(events, "M1", { now: () => T0 + 2000 });
  const c = board.columns.in_progress[0];
  assert.equal(c.task_id, "t-running");
  assert.equal(c.minion, "m1");
  assert.equal(c.app, "Example app");
  assert.equal(c.progress.length, 200);
  assert.equal(c.last_step, "click Search");
  assert.equal(c.pane_id, "p-7");
  assert.equal(c.degraded, false);
  const blocked = board.columns.needs_you.find((x) => x.task_id === "t-blocked");
  assert.equal(blocked?.block_reason, "capability_gap");
  const approval = board.columns.needs_you.find((x) => x.task_id === "t-approval");
  assert.equal(approval?.msg_id, "msg-9");
  assert.deepEqual(board.minions, [{ minion: "m1", online: true, heartbeat_age_ms: 1000, current_task: "t-running" }]);
});

test("approval decided leaves Needs you; mission end makes a blocked task final", () => {
  const { events } = recorded();
  const k = new KanbanProjection({ now: () => T0 });
  k.rebuild(events);
  k.apply(ev("approval_decided", { request_id: "req-1", decision: "approve" }));
  assert.ok(k.board("M1").columns.in_progress.some((c) => c.task_id === "t-approval"));
  k.apply(ev("mission_state_change", { mission_id: "M1", from: "running", to: "failed" }));
  assert.ok(k.board("M1").columns.done.some((c) => c.task_id === "t-blocked"));
});

test("a minion that misses heartbeats degrades its running card and shows offline", () => {
  let now = T0 + 1000;
  const k = new KanbanProjection({ now: () => now, heartbeatTimeoutMs: 30_000 });
  k.rebuild([create("t1"), claim("t1"), progress("t1", "step 1", 1)]);
  assert.equal(k.board("M1").columns.in_progress[0].degraded, false);
  now = T0 + 60_000;
  const b = k.board("M1");
  assert.equal(b.columns.in_progress[0].degraded, true);
  assert.equal(b.minions[0].online, false);
  k.noteHeartbeat("m1", now);
  assert.equal(k.board("M1").columns.in_progress[0].degraded, false);
});

test("minion filter returns that minion's cards across missions", () => {
  const k = new KanbanProjection({ now: () => T0 });
  k.rebuild([
    create("a1"), create("b1", { mission_id: "M2" }), create("c1", { assignee: "minion:m2" }),
    create("d1", { assignee: "capability:web", mission_id: "M3" }), claim("d1", "m1"),
  ]);
  const ids = Object.values(k.minionBoard("m1").columns).flat().map((c) => c.task_id).sort();
  assert.deepEqual(ids, ["a1", "b1", "d1"]);
  // The side panel asks with the assignee form (?minion=minion:<id>, scenario 4): same cards.
  const prefixed = Object.values(k.minionBoard("minion:m1").columns).flat().map((c) => c.task_id).sort();
  assert.deepEqual(prefixed, ["a1", "b1", "d1"]);
});

test("columnOf maps the E31 states", () => {
  assert.equal(columnOf("todo"), "todo");
  assert.equal(columnOf("running", { openAction: true }), "needs_you");
  assert.equal(columnOf("blocked", { blockFinal: true }), "done");
});

// The projection keeps open missions and ended ones touched in the last 24 h; an older one is read back from the ledger when a page asks.
const DAY = 24 * 3600 * 1000;
test("M10: a trimmed ended mission leaves memory; its board and report history read the same after ensure", async () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const old = (s: number) => new Date(now - 3 * DAY + s * 1000).toISOString();
  const mk = (kind: string, payload: Record<string, unknown>, s: number): KanbanEvent => ({ seq: ++seq, event_id: `e${seq}`, kind, ts: old(s), payload });
  const report1 = { at: old(10), run: 1, headline: "first run" };
  const report2 = { at: old(20), run: 2, headline: "second run" };
  const oldEvents: KanbanEvent[] = [
    mk("task_assigned", { task_id: "o1", mission_id: "OLD", title: "do o1", assignee: "minion:m1" }, 1),
    mk("task_claimed", { task_id: "o1", claimed_by: "m1" }, 2),
    mk("task_result", { task_id: "o1", outcome: "done" }, 3),
    mk("mission_msg", { mission_id: "OLD", msg_id: "report:OLD", report: report1 }, 10),
    mk("mission_msg", { mission_id: "OLD", msg_id: "report:OLD:2", report: report2 }, 20),
    mk("mission_state_change", { mission_id: "OLD", from: "running", to: "done" }, 21),
  ];
  const liveEvents: KanbanEvent[] = [{ seq: ++seq, event_id: `e${seq}`, kind: "task_assigned", ts: new Date(now - 1000).toISOString(), payload: { task_id: "l1", mission_id: "LIVE", title: "live", assignee: "minion:m1" } }];
  let loads = 0;
  const k = new KanbanProjection({ now: () => now, isOpen: (m) => m === "LIVE", load: async (m) => (loads++, oldEvents.filter((e) => (e.payload as { mission_id?: string }).mission_id === m || (e.payload as { task_id?: string }).task_id === "o1")) });
  k.rebuild([...oldEvents, ...liveEvents]);
  const before = k.board("OLD");
  assert.equal(before.reports?.length, 2);
  assert.deepEqual(k.missions().sort(), ["LIVE", "OLD"]);

  assert.equal(k.trim(), 1);
  assert.deepEqual(k.missions(), ["LIVE"], "the old mission's tasks left memory");
  assert.equal(Object.values(k.board("OLD").columns).flat().length, 0);
  assert.equal(k.board("OLD").report, undefined, "its reports left memory too");

  await k.ensure("OLD");
  assert.equal(loads, 1);
  assert.deepEqual(k.board("OLD"), before, "board, last report and report history read the same again");
  assert.deepEqual(k.board("LIVE").columns.todo.length + k.board("LIVE").columns.assigned.length, 1);
});

test("M10: a mission with a new event after it left memory is rebuilt whole by ensure", async () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const old = (s: number) => new Date(now - 3 * DAY + s * 1000).toISOString();
  const first: KanbanEvent[] = [
    { seq: ++seq, event_id: `e${seq}`, kind: "task_assigned", ts: old(1), payload: { task_id: "a1", mission_id: "OLD2", title: "a1", assignee: "minion:m1" } },
    { seq: ++seq, event_id: `e${seq}`, kind: "task_result", ts: old(2), payload: { task_id: "a1", outcome: "done" } },
  ];
  const ledger = [...first];
  const k = new KanbanProjection({ now: () => now, isOpen: () => false, load: async () => [...ledger] });
  k.rebuild(first);
  k.trim();
  const again: KanbanEvent = { seq: ++seq, event_id: `e${seq}`, kind: "task_assigned", ts: new Date(now).toISOString(), payload: { task_id: "a2", mission_id: "OLD2", title: "a2", assignee: "minion:m1" } };
  ledger.push(again);
  k.apply(again);
  await k.ensure("OLD2");
  assert.deepEqual(Object.values(k.board("OLD2").columns).flat().map((c) => c.task_id).sort(), ["a1", "a2"]);
});

// Mission cards on the board: card number, gate marks from the report, open parents as waits_for.
const G1 = { id: "G1", says: "route shown on the page", check: "page", required: true };
const G2 = { id: "G2", says: "time shown", check: "page", required: true };
const cardTask = (task_id: string, card_no: number, parents?: string[], cards = 2) =>
  create(task_id, { body: JSON.stringify({ mission_id: "M1", card: { card_no, cards, gates: [G1, G2] } }), ...(parents ? { parents } : {}) });
const result = (task_id: string, outcome: string, marks?: Record<string, string>) =>
  ev("task_result", {
    task_id, run_id: `r-${task_id}`, outcome,
    ...(marks ? { report: { card_id: "x", status: "done", summary: "", result: {}, gates: Object.entries(marks).map(([id, met]) => ({ id, met, by: "runner", evidence: "" })) } } : {}),
  });
const fold = (events: KanbanEvent[]) => {
  const k = new KanbanProjection({ now: () => T0 });
  k.rebuild(events);
  return k;
};
const cardAt = (k: KanbanProjection, task_id: string) => {
  for (const column of COLUMNS) {
    const card = k.board("M1").columns[column].find((c) => c.task_id === task_id);
    if (card) return { column, card: card as typeof card & Record<string, unknown> };
  }
  throw new Error(`${task_id} is on no column`);
};
const unmarked = [{ id: "G1", says: G1.says }, { id: "G2", says: G2.says }];
const marked = [{ id: "G1", says: G1.says, met: "yes" }, { id: "G2", says: G2.says, met: "no" }];

test("mission cards: a claimed card shows its number and unmarked gates; the next card waits for it", () => {
  const k = fold([cardTask("c1", 1), cardTask("c2", 2, ["c1"]), claim("c1"), progress("c1", "looking")]);
  const c1 = cardAt(k, "c1");
  assert.equal(c1.column, "in_progress");
  assert.equal(c1.card.card_no, 1);
  assert.equal(c1.card.cards, 2);
  assert.deepEqual(c1.card.gates, unmarked);
  assert.ok(!("waits_for" in c1.card));
  const c2 = cardAt(k, "c2");
  assert.equal(c2.column, "todo");
  assert.equal(c2.card.card_no, 2);
  assert.deepEqual(c2.card.waits_for, [1]);
});

test("mission cards: the review report marks the gates; accepted and done keep the marks", () => {
  const k = fold([cardTask("c1", 1), claim("c1")]);
  k.apply(result("c1", "review", { G1: "yes", G2: "no" }));
  assert.equal(cardAt(k, "c1").column, "needs_you");
  assert.deepEqual(cardAt(k, "c1").card.gates, marked);
  k.apply(result("c1", "accepted"));
  assert.deepEqual(cardAt(k, "c1").card.gates, marked);
  k.apply(result("c1", "done"));
  assert.equal(cardAt(k, "c1").column, "done");
  assert.deepEqual(cardAt(k, "c1").card.gates, marked);
});

test("mission cards: a returned card keeps its marks until it is sent again", () => {
  const k = fold([cardTask("c1", 1), claim("c1"), result("c1", "review", { G1: "unsure" })]);
  const partly = [{ id: "G1", says: G1.says, met: "unsure" }, { id: "G2", says: G2.says }];
  assert.deepEqual(cardAt(k, "c1").card.gates, partly);
  k.apply(result("c1", "returned"));
  assert.deepEqual(cardAt(k, "c1").card.gates, partly);
  k.apply(ev("task_assigned", { op: "assign", task_id: "c1" }));
  assert.deepEqual(cardAt(k, "c1").card.gates, unmarked);
});

test("mission cards: once the parent is done the child stops waiting, and a claim assigns it", () => {
  const k = fold([cardTask("c1", 1), cardTask("c2", 2, ["c1"]), claim("c1"), result("c1", "review", { G1: "yes", G2: "no" })]);
  assert.deepEqual(cardAt(k, "c2").card.waits_for, [1]);
  k.apply(result("c1", "accepted"));
  k.apply(result("c1", "done"));
  assert.equal(cardAt(k, "c1").column, "done");
  const c2 = cardAt(k, "c2");
  assert.equal(c2.column, "todo");
  assert.equal(c2.card.card_no, 2);
  assert.ok(!("waits_for" in c2.card));
  k.apply(claim("c2"));
  assert.equal(cardAt(k, "c2").column, "assigned");
});

test("mission cards: waits_for lists every open parent in ascending card order", () => {
  const k = fold([cardTask("c1", 1, undefined, 3), cardTask("c2", 2, undefined, 3), cardTask("c3", 3, ["c2", "c1"], 3)]);
  assert.deepEqual(cardAt(k, "c3").card.waits_for, [1, 2]);
  k.apply(result("c2", "accepted"));
  assert.deepEqual(cardAt(k, "c3").card.waits_for, [1]);
});

test("mission cards: a task that is not a card gets none of the card keys", () => {
  const k = fold([cardTask("c1", 1), create("plain"), create("child", { parents: ["c1"] }), create("body", { body: JSON.stringify({ mission_id: "M1" }), parents: ["c1"] }), cardTask("c2", 2, ["c1"])]);
  assert.equal(cardAt(k, "c2").card.card_no, 2, "the card task next to them is one");
  for (const id of ["plain", "child", "body"]) {
    const { card } = cardAt(k, id);
    for (const key of ["card_no", "cards", "gates", "waits_for"]) assert.ok(!(key in card), `${id} has ${key}`);
  }
});
