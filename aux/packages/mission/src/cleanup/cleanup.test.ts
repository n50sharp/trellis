// R111 (Kheira v1.0.4): the leftovers finder, the automatic clearing of dead references, and the clean-up service rules.
// Real objects, no network: the sources and clearers are in-memory stand-ins for the node's stores.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createLocalLeftovers,
  createLeftoversService,
  startLeftoversSweeper,
  type CleanupRecord,
  type LeftoverClearers,
  type LeftoverSources,
  type MachineLeftovers,
} from "./index.ts";

interface World {
  panes: Set<string>;
  cards: Array<{ card_id: string; mission_id: string; mission_name?: string; finished: boolean; pane_id?: string }>;
  slots: Array<{ slot_id: string; pane_id: string }>;
  rows: Array<{ row_id: string; pane_id: string }>;
  sessions: Array<{ session_id: string; kind: "explore" | "watch"; pane_id?: string; started_ms: number; limit_ms: number }>;
  approvals: Array<{ request_id: string; ended: boolean }>;
  chats: Array<{ chat_id: string; working: boolean; running_turn: boolean }>;
  apps: Array<{ pane_id: string; mission_id: string; finished: boolean; opened_by: "mission" | "owner" | "attached"; label: string }>;
  closed: string[];
}

function world(): World {
  return { panes: new Set(), cards: [], slots: [], rows: [], sessions: [], approvals: [], chats: [], apps: [], closed: [] };
}

function sources(w: World, now = 1_000_000): LeftoverSources {
  return {
    machine: "ryzen",
    now: () => now,
    livePanes: () => w.panes,
    missionCards: () => w.cards,
    canvasSlots: () => w.slots,
    paneRows: () => w.rows,
    sessions: () => w.sessions,
    approvals: () => w.approvals,
    chats: () => w.chats,
    missionApps: () => w.apps.filter((a) => w.panes.has(a.pane_id)),
  };
}

function clearers(w: World): LeftoverClearers {
  return {
    card_pane: (it) => { const c = w.cards.find((x) => x.card_id === it.ref); if (c) delete c.pane_id; },
    canvas_slot: (it) => { w.slots = w.slots.filter((s) => s.slot_id !== it.ref); },
    minion_pane_row: (it) => { w.rows = w.rows.filter((r) => r.row_id !== it.ref); },
    explore_session: (it) => { w.sessions = w.sessions.filter((s) => s.session_id !== it.ref); },
    watch_session: (it) => { w.sessions = w.sessions.filter((s) => s.session_id !== it.ref); },
    approval: (it) => { w.approvals = w.approvals.filter((a) => a.request_id !== it.ref); },
    chat_working: (it) => { const c = w.chats.find((x) => x.chat_id === it.ref); if (c) c.working = false; },
    mission_app: (it) => { w.closed.push(it.ref); w.panes.delete(it.ref); },
  };
}

function local(w: World, records: CleanupRecord[] = [], now = 1_000_000) {
  return createLocalLeftovers({ sources: sources(w, now), clearers: clearers(w), record: (r) => records.push(r), now: () => now });
}

test("a done mission card whose pane is gone is found, cleared automatically, and the picker data no longer lists it", async () => {
  const w = world();
  w.cards.push({ card_id: "c1", mission_id: "m-01M8VC", mission_name: "testrun 13", finished: true, pane_id: "p-closed-long-ago" });
  w.cards.push({ card_id: "c2", mission_id: "m-live", finished: false, pane_id: "p-live" });
  w.panes.add("p-live");
  const records: CleanupRecord[] = [];
  const l = local(w, records);

  const found = await l.list();
  const dead = found.filter((i) => i.dead);
  assert.equal(dead.length, 1);
  assert.equal(dead[0]!.kind, "card_pane");
  assert.match(dead[0]!.text, /testrun 13/);

  const cleared = await l.sweep();
  assert.equal(cleared.length, 1);
  // The picker is built from the cards' pane ids: the dead entry is gone, the live one stays.
  assert.deepEqual(w.cards.map((c) => c.pane_id), [undefined, "p-live"]);
  assert.deepEqual(await l.list(), []);
  // Recorded once, as Kheira itself, with a time.
  assert.equal(records.length, 1);
  assert.equal(records[0]!.by, "kheira");
  assert.equal(records[0]!.auto, true);
  assert.ok(Date.parse(records[0]!.at) > 0);
  // A second sweep finds nothing and records nothing more.
  assert.deepEqual(await l.sweep(), []);
  assert.equal(records.length, 1);
});

test("a running mission's card is left alone even when its pane is not in the live list", async () => {
  const w = world();
  w.cards.push({ card_id: "c1", mission_id: "m-run", finished: false, pane_id: "p-opening" });
  assert.deepEqual(await local(w).list(), []);
});

test("canvas slots, minion pane rows, sessions, approvals and chats that point at nothing are all found and cleared", async () => {
  const w = world();
  w.panes.add("p-ok");
  w.slots.push({ slot_id: "s-gone", pane_id: "p-x" }, { slot_id: "s-ok", pane_id: "p-ok" });
  w.rows.push({ row_id: "r-gone", pane_id: "p-y" }, { row_id: "r-ok", pane_id: "p-ok" });
  // exploring session: no live pane; watch session: live pane but past its limit; third one is healthy.
  w.sessions.push(
    { session_id: "e-nopane", kind: "explore", pane_id: "p-z", started_ms: 999_000, limit_ms: 600_000 },
    { session_id: "w-late", kind: "watch", pane_id: "p-ok", started_ms: 100_000, limit_ms: 600_000 },
    { session_id: "e-ok", kind: "explore", pane_id: "p-ok", started_ms: 999_000, limit_ms: 600_000 },
  );
  w.approvals.push({ request_id: "a-ended", ended: true }, { request_id: "a-open", ended: false });
  w.chats.push({ chat_id: "ch-stuck", working: true, running_turn: false }, { chat_id: "ch-busy", working: true, running_turn: true });

  const l = local(w);
  const kinds = (await l.list()).map((i) => `${i.kind}:${i.ref}`).sort();
  assert.deepEqual(kinds, [
    "approval:a-ended",
    "canvas_slot:s-gone",
    "chat_working:ch-stuck",
    "explore_session:e-nopane",
    "minion_pane_row:r-gone",
    "watch_session:w-late",
  ]);
  assert.equal((await l.sweep()).length, 6);
  assert.deepEqual(w.slots.map((s) => s.slot_id), ["s-ok"]);
  assert.deepEqual(w.rows.map((r) => r.row_id), ["r-ok"]);
  assert.deepEqual(w.sessions.map((s) => s.session_id), ["e-ok"]);
  assert.deepEqual(w.approvals.map((a) => a.request_id), ["a-open"]);
  assert.equal(w.chats.find((c) => c.chat_id === "ch-stuck")!.working, false);
  assert.equal(w.chats.find((c) => c.chat_id === "ch-busy")!.working, true);
});

test("live apps opened by a finished mission are listed but never closed by the automatic sweep (R68)", async () => {
  const w = world();
  w.panes.add("p-app");
  w.apps.push({ pane_id: "p-app", mission_id: "m-done", finished: true, opened_by: "mission", label: "God's Eye View" });
  w.apps.push({ pane_id: "p-run", mission_id: "m-run", finished: false, opened_by: "mission", label: "Other" });
  w.panes.add("p-run");
  const records: CleanupRecord[] = [];
  const l = local(w, records);
  const items = await l.list();
  assert.deepEqual(items.map((i) => [i.kind, i.ref, i.dead]), [["mission_app", "p-app", false]]);
  assert.deepEqual(await l.sweep(), []);
  assert.deepEqual(w.closed, []);
  assert.equal(records.length, 0);
});

test("clean: dead references need no approval; a live app is skipped without the owner's yes and closed with it, recorded with who and when", async () => {
  const w = world();
  w.panes.add("p-app");
  w.apps.push({ pane_id: "p-app", mission_id: "m-done", finished: true, opened_by: "mission", label: "God's Eye View" });
  w.slots.push({ slot_id: "s-gone", pane_id: "p-x" });
  const records: CleanupRecord[] = [];
  const l = local(w, records);
  const ids = (await l.list()).map((i) => i.id);
  assert.equal(ids.length, 2);

  const first = await l.clean({ ids, by: "human:cheng", approved: false });
  assert.equal(first.cleared.length, 1);
  assert.equal(first.cleared[0]!.kind, "canvas_slot");
  assert.equal(first.skipped.length, 1);
  assert.match(first.skipped[0]!.reason, /yes/);
  assert.deepEqual(w.closed, []);

  const second = await l.clean({ ids: first.skipped.map((s) => s.id), by: "human:cheng", approved: true });
  assert.equal(second.cleared.length, 1);
  assert.deepEqual(w.closed, ["p-app"]);
  assert.deepEqual(records.map((r) => [r.kind, r.by, r.auto]), [["canvas_slot", "human:cheng", false], ["mission_app", "human:cheng", false]]);
});

test("an app the owner opened or a tab he attached is never closed unless he names it (even with approval)", async () => {
  const w = world();
  w.panes.add("p-own");
  w.panes.add("x-tab");
  w.apps.push({ pane_id: "p-own", mission_id: "", finished: true, opened_by: "owner", label: "Notes" });
  w.apps.push({ pane_id: "x-tab", mission_id: "", finished: true, opened_by: "attached", label: "Attached tab" });
  const l = local(w);
  const items = await l.list();
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.opened_by !== "mission"));
  const ids = items.map((i) => i.id);

  const r1 = await l.clean({ ids, by: "human:cheng", approved: true });
  assert.equal(r1.cleared.length, 0);
  assert.equal(r1.skipped.length, 2);
  assert.ok(r1.skipped.every((s) => /named/.test(s.reason)));
  assert.deepEqual(w.closed, []);

  // Named: only the named one goes.
  const own = items.find((i) => i.ref === "p-own")!;
  const r2 = await l.clean({ ids, by: "human:cheng", approved: true, named: [own.id] });
  assert.deepEqual(r2.cleared.map((c) => c.id), [own.id]);
  assert.deepEqual(w.closed, ["p-own"]);
  // And the automatic sweep never touches either.
  assert.deepEqual(await l.sweep(), []);
});

test("clean: an id that is no longer a leftover is skipped, not closed (stale ids cannot hit something live)", async () => {
  const w = world();
  w.panes.add("p-app");
  const l = local(w);
  const r = await l.clean({ ids: ["ryzen:mission_app:p-app"], by: "x", approved: true });
  assert.equal(r.cleared.length, 0);
  assert.match(r.skipped[0]!.reason, /not a leftover/);
  assert.deepEqual(w.closed, []);
});

test("overlord: lists every machine grouped by machine and sends each clean to its own machine; a machine that fails is reported, not fatal", async () => {
  const w = world();
  w.slots.push({ slot_id: "s-gone", pane_id: "p-x" });
  const cleanCalls: Array<{ machine: string; ids: string[]; approved: boolean }> = [];
  const remote: MachineLeftovers = {
    machine: "effibit01",
    list: async () => [{ id: "effibit01:minion_pane_row:r9", kind: "minion_pane_row", machine: "effibit01", dead: true, opened_by: "mission", text: "A closed page still listed", ref: "r9" }],
    clean: async (req) => { cleanCalls.push({ machine: "effibit01", ids: req.ids, approved: req.approved === true }); return { cleared: req.ids.map((id) => ({ id, machine: "effibit01", kind: "minion_pane_row", text: "x" })), skipped: [] }; },
  };
  const down: MachineLeftovers = { machine: "laptop", list: async () => { throw new Error("offline"); }, clean: async () => { throw new Error("offline"); } };
  const records: CleanupRecord[] = [];
  const svc = createLeftoversService({ local: local(w, records), remotes: () => [remote, down], record: (r) => records.push(r) });

  const report = await svc.list();
  assert.deepEqual(report.machines.map((m) => [m.machine, m.ok, m.items.length]), [["ryzen", true, 1], ["effibit01", true, 1], ["laptop", false, 0]]);
  assert.match(report.machines[2]!.error ?? "", /offline/);

  const res = await svc.clean({ ids: ["ryzen:canvas_slot:s-gone", "effibit01:minion_pane_row:r9"], by: "human:cheng", approved: false });
  assert.equal(res.cleared.length, 2);
  assert.deepEqual(cleanCalls, [{ machine: "effibit01", ids: ["effibit01:minion_pane_row:r9"], approved: false }]);
  assert.equal(w.slots.length, 0);
  // Both are on the overlord's history with who asked.
  assert.deepEqual(svc.history().map((r) => r.machine).sort(), ["effibit01", "ryzen"]);
});

test("the sweeper clears on start and then every 10 minutes, and stops when asked", async () => {
  const w = world();
  w.slots.push({ slot_id: "s1", pane_id: "p-x" });
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const l = local(w);
  const sw = startLeftoversSweeper({
    sweep: () => l.sweep(),
    setInterval: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearInterval: (t) => { (t as { cleared: boolean }).cleared = true; },
  });
  await sw.firstRun;
  assert.equal(w.slots.length, 0);
  assert.equal(timers.length, 1);
  assert.equal(timers[0]!.ms, 10 * 60_000);
  w.rows.push({ row_id: "r1", pane_id: "p-y" });
  timers[0]!.fn();
  await sw.lastRun();
  assert.equal(w.rows.length, 0);
  sw.stop();
  assert.equal(timers[0]!.cleared, true);
});

test("a sweep that throws is swallowed (the timer keeps going) and reported through onError", async () => {
  const errors: string[] = [];
  const sw = startLeftoversSweeper({
    sweep: async () => { throw new Error("store busy"); },
    onError: (e) => errors.push(String((e as Error).message)),
    setInterval: () => ({}),
    clearInterval: () => {},
  });
  await sw.firstRun;
  assert.deepEqual(errors, ["store busy"]);
  sw.stop();
});

test("R111b: a canvas slot or pane row is found when its pane is gone (pane_live false), never when pane_live is null, not when true", async () => {
  const w = world();
  w.panes.add("p-here");
  const src = sources(w);
  src.canvasSlots = () => [
    { slot_id: "m1/main", pane_id: "p-gone", pane_live: false, label: "The main canvas of m1" },
    { slot_id: "m1/second", pane_id: "p-other", pane_live: null },
    { slot_id: "m2/main", pane_id: "p-here", pane_live: true },
    { slot_id: "m3/main", pane_id: "p-here" },
    { slot_id: "m4/main", pane_id: "p-gone" },
  ];
  src.paneRows = () => [
    { row_id: "m1\0n\0p-gone", pane_id: "p-gone", pane_live: false },
    { row_id: "m1\0n\0p-unknown", pane_id: "p-gone", pane_live: null },
    { row_id: "m1\0n\0p-ok", pane_id: "p-gone", pane_live: true },
  ];
  const l = createLocalLeftovers({ sources: src, clearers: clearers(w), now: () => 1_000_000 });
  const found = await l.list();
  const slots = found.filter((i) => i.kind === "canvas_slot").map((i) => i.ref).sort();
  assert.deepEqual(slots, ["m1/main", "m4/main"], "pane_live:false and a missing flag on a gone local pane are found; null and true are not");
  assert.ok(found.filter((i) => i.kind === "canvas_slot").every((i) => i.dead));
  assert.match(found.find((i) => i.ref === "m1/main")!.text, /main canvas of m1/);
  assert.deepEqual(found.filter((i) => i.kind === "minion_pane_row").map((i) => i.ref), ["m1\0n\0p-gone"]);
});
