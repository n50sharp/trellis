// R111 rework: the node binding (createNodeCleanup) over a node's real stores: pane list, kanban cards, bus handlers, sweeper.
import assert from "node:assert/strict";
import test from "node:test";
import { KanbanProjection } from "../kanban/project.ts";
import { cleanupBusHandlers, createNodeCleanup, type NodePane } from "./node.ts";

function setup(over: { panes?: NodePane[]; running?: string[]; cards?: Array<{ task_id: string; mission_id: string; pane_id?: string }> } = {}) {
  const panes = over.panes ?? [];
  const running = new Set(over.running ?? []);
  const cards = over.cards ?? [];
  const closed: string[] = [];
  const clearedCards: string[] = [];
  const records: Array<{ by: string; kind: string; auto: boolean }> = [];
  const timers: Array<() => void> = [];
  const node = createNodeCleanup({
    machine: "ovl",
    panes: () => panes,
    closePane: async (id) => {
      closed.push(id);
      const at = panes.findIndex((p) => p.pane_id === id);
      if (at >= 0) panes.splice(at, 1);
    },
    missionRunning: (id) => (id ? running.has(id) : running.size > 0),
    cards: () => cards,
    clearCardPane: (taskId) => {
      clearedCards.push(taskId);
      const c = cards.find((x) => x.task_id === taskId);
      if (c) delete c.pane_id;
    },
    record: (r) => void records.push(r),
    setInterval: (fn) => (timers.push(fn), timers.length),
    clearInterval: () => {},
  });
  return { node, panes, closed, clearedCards, records, timers };
}

test("a done mission card whose pane is gone is found, cleared on start, recorded once, and does not come back", async () => {
  const s = setup({ cards: [{ task_id: "t1", mission_id: "m-done", pane_id: "p-gone" }] });
  const before = await s.node.local.list();
  assert.deepEqual(before.map((i) => [i.kind, i.dead]), [["card_pane", true]]);
  await s.node.firstSweep;
  assert.deepEqual(s.clearedCards, ["t1"]);
  assert.deepEqual(await s.node.local.list(), []);
  await s.node.local.sweep();
  assert.equal(s.records.length, 1, "recorded once");
  assert.deepEqual(s.records[0], { ...s.records[0]!, by: "kheira", kind: "card_pane", auto: true });
});

test("a card of a running mission with a gone pane is left alone; a card whose pane still exists is left alone", async () => {
  const s = setup({
    running: ["m-run"],
    panes: [{ pane_id: "p-live", source: "mission_task", mission_id: "m-run" }],
    cards: [{ task_id: "t1", mission_id: "m-run", pane_id: "p-gone" }, { task_id: "t2", mission_id: "m-done", pane_id: "p-live" }],
  });
  assert.deepEqual((await s.node.local.list()).filter((i) => i.kind === "card_pane"), []);
});

test("the sweeper runs on start and again each time its timer fires", async () => {
  const s = setup();
  await s.node.firstSweep;
  s.node.local.list = async () => [];
  const cards = [{ task_id: "t9", mission_id: "m-done", pane_id: "p-x" }];
  const s2 = setup({ cards });
  await s2.node.firstSweep;
  assert.equal(s2.clearedCards.length, 1);
  cards.push({ task_id: "t10", mission_id: "m-done", pane_id: "p-y" });
  s2.timers[0]!();
  await s2.node.sweeper.lastRun();
  assert.deepEqual(s2.clearedCards, ["t9", "t10"]);
});

test("a live app of a finished mission is listed, never closed by the sweep, and closed only after the owner's yes", async () => {
  const s = setup({ panes: [{ pane_id: "p-app", source: "mission_task", mission_id: "m-done", title: "Shop" }] });
  await s.node.firstSweep;
  assert.deepEqual(s.closed, []);
  const items = await s.node.local.list();
  assert.equal(items.length, 1);
  assert.equal(items[0]!.dead, false);
  assert.equal(items[0]!.opened_by, "mission");
  const no = await s.node.local.clean({ ids: [items[0]!.id], by: "human:owner" });
  assert.equal(no.cleared.length, 0);
  assert.deepEqual(s.closed, []);
  const yes = await s.node.local.clean({ ids: [items[0]!.id], by: "human:owner", approved: true });
  assert.equal(yes.cleared.length, 1);
  assert.deepEqual(s.closed, ["p-app"]);
});

test("an app of a still-running mission is not a leftover", async () => {
  const s = setup({ running: ["m-run"], panes: [{ pane_id: "p-app", source: "mission_task", mission_id: "m-run" }] });
  assert.deepEqual(await s.node.local.list(), []);
});

test("an app the owner opened and an attached tab close only when named (and approved)", async () => {
  const s = setup({
    panes: [
      { pane_id: "p-own", source: "owner_open_app", opened_by: "owner", title: "Mine" },
      { pane_id: "x-tab", source: "browser_ext", title: "Tab" },
    ],
  });
  const items = await s.node.local.list();
  assert.deepEqual(items.map((i) => i.opened_by).sort(), ["attached", "owner"]);
  const ids = items.map((i) => i.id);
  const unnamed = await s.node.local.clean({ ids, by: "agent:chat", approved: true });
  assert.equal(unnamed.cleared.length, 0);
  assert.deepEqual(s.closed, []);
  const own = items.find((i) => i.opened_by === "owner")!;
  const named = await s.node.local.clean({ ids: [own.id], named: [own.id], by: "agent:chat", approved: true });
  assert.equal(named.cleared.length, 1);
  assert.deepEqual(s.closed, ["p-own"]);
});

test("bus handlers cleanup.list and cleanup.clean answer through the service and record who asked", async () => {
  const s = setup({ panes: [{ pane_id: "p-app", source: "mission_task", mission_id: "m-done" }] });
  const h = cleanupBusHandlers(s.node.service);
  const rep = (await h["cleanup.list"]!("chat", {})) as { machines: Array<{ items: Array<{ id: string }> }> };
  const id = rep.machines[0]!.items[0]!.id;
  const bad = await h["cleanup.clean"]!("chat", { ids: [] }).catch((e: Error) => e);
  assert.ok(bad instanceof Error);
  const res = (await h["cleanup.clean"]!("chat", { ids: [id], approved: true })) as { cleared: unknown[] };
  assert.equal(res.cleared.length, 1);
  assert.equal(s.records.at(-1)?.by, "agent:chat");
});

test("KanbanProjection: clearing a card's window id hides it from the board and from paneRefs, and a restored list keeps it hidden", () => {
  const evs = [
    { seq: 1, kind: "task_assigned", payload: { task_id: "t1", mission_id: "m1", title: "steps", assignee: "minion:a" } },
    { seq: 2, kind: "pane_action", payload: { pane_id: "p-1", task_id: "t1", mission_id: "m1", summary: "click" } },
  ];
  const proj = new KanbanProjection();
  for (const e of evs) proj.apply(e as never);
  assert.deepEqual(proj.paneRefs().map((r) => [r.task_id, r.pane_id]), [["t1", "p-1"]]);
  assert.equal(proj.board("m1").columns.todo.concat(proj.board("m1").columns.assigned)[0]?.pane_id ?? proj.board("m1").columns.in_progress[0]?.pane_id, "p-1");
  assert.equal(proj.clearPaneRef("t1"), true);
  assert.deepEqual(proj.paneRefs(), []);
  assert.equal(proj.clearPaneRef("t1"), false);
  const saved = proj.clearedPaneRefs();
  const again = new KanbanProjection();
  again.restoreClearedPanes(saved);
  for (const e of evs) again.apply(e as never);
  assert.deepEqual(again.paneRefs(), []);
  // a new window for the same card shows again
  again.apply({ seq: 3, kind: "pane_action", payload: { pane_id: "p-2", task_id: "t1", mission_id: "m1", summary: "click" } } as never);
  assert.deepEqual(again.paneRefs().map((r) => r.pane_id), ["p-2"]);
});
