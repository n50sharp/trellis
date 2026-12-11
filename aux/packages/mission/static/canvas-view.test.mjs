// R51: the live view of a minion's pane polls only while visible, one request at a time, and says plainly when the machine is offline.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SOURCE_PLAN,
  SOURCE_TASKS,
  buildCanvasSourceGroups,
  formatCanvasNowLine,
  paneKindBadge,
  parseCanvasSourceKey,
  sourceKeyTerminal,
} from "./canvas-slots.mjs";
import { createShotView, shotProblem } from "./canvas-view.mjs";

function rig(over = {}) {
  const img = { hidden: true, src: "", removeAttribute(n) { if (n === "src") this.src = ""; } };
  const note = { hidden: true, textContent: "" };
  const timers = [];
  const calls = [];
  let seen = true;
  const gate = { release: null };
  const view = createShotView({
    img, note, ms: 1500,
    every: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.length),
    stopEvery: (id) => { timers[id - 1].live = false; },
    visible: () => seen,
    nameOf: () => "effibit01",
    fetchFrame: over.fetchFrame ?? (async (n, p) => { calls.push([n, p]); return `data:image/jpeg;base64,${calls.length}`; }),
    ...over.opts,
  });
  return { view, img, note, timers, calls, setVisible: (v) => { seen = v; }, gate };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test("start asks at once and every 1.5 s, and shows the picture", async () => {
  const r = rig();
  r.view.start("n1", "p1");
  await tick();
  assert.deepEqual(r.calls, [["n1", "p1"]]);
  assert.equal(r.img.src, "data:image/jpeg;base64,1");
  assert.equal(r.img.hidden, false);
  assert.equal(r.timers[0].ms, 1500);
  await r.timers[0].fn();
  await tick();
  assert.equal(r.calls.length, 2);
});

test("it stops polling while hidden and asks again when shown; stop clears the timer and the picture", async () => {
  const r = rig();
  r.view.start("n1", "p1");
  await tick();
  r.setVisible(false);
  r.view.visibilityChanged();
  assert.equal(r.view.polling, false, "no timer while hidden");
  await r.timers[0].fn(); // a tick that raced the hide asks nothing
  await tick();
  assert.equal(r.calls.length, 1);
  r.setVisible(true);
  r.view.visibilityChanged();
  await tick();
  assert.equal(r.calls.length, 2);
  assert.equal(r.view.polling, true);
  r.view.stop();
  assert.equal(r.view.polling, false);
  assert.equal(r.img.hidden, true);
  assert.equal(r.img.src, "");
});

test("one request in flight: a slow answer is not asked again", async () => {
  let release;
  const slow = new Promise((res) => { release = res; });
  const r = rig({ fetchFrame: async () => { r.calls.push(1); await slow; return "data:image/jpeg;base64,x"; } });
  r.view.start("n1", "p1");
  await tick();
  await r.timers[0].fn();
  await r.timers[0].fn();
  assert.equal(r.calls.length, 1);
  release();
  await tick();
  await r.timers[0].fn();
  await tick();
  assert.equal(r.calls.length, 2);
});

test("a machine that is offline is said so in plain words and the last picture stays", async () => {
  let fail = false;
  const r = rig({ fetchFrame: async () => { if (fail) throw Object.assign(new Error("x"), { code: "E_OFFLINE" }); return "data:image/jpeg;base64,ok"; } });
  r.view.start("n1", "p1");
  await tick();
  fail = true;
  await r.timers[0].fn();
  await tick();
  assert.equal(r.note.hidden, false);
  assert.equal(r.note.textContent, "effibit01 is offline. This view comes back when it does.");
  assert.equal(r.img.src, "data:image/jpeg;base64,ok");
  fail = false;
  await r.timers[0].fn();
  await tick();
  assert.equal(r.note.hidden, true, "back online: the note goes away");
});

test("a machine already known offline is not asked", async () => {
  const r = rig({ opts: { isOffline: () => true } });
  r.view.start("n1", "p1");
  await tick();
  assert.equal(r.calls.length, 0);
  assert.match(r.note.textContent, /is offline/);
});

test("a switch to another pane ignores the late answer of the old one", async () => {
  const waits = [];
  const r = rig({ fetchFrame: (n, p) => new Promise((res) => waits.push(() => res(`data:image/jpeg;base64,${p}`))) });
  r.view.start("n1", "old");
  r.view.start("n1", "new");
  waits[0]();
  await tick();
  assert.equal(r.img.src, "", "the old picture is dropped");
  waits[1]();
  await tick();
  assert.equal(r.img.src, "data:image/jpeg;base64,new");
});

test("plain words, no codes", () => {
  for (const c of ["E_OFFLINE", "E_NOT_FOUND", "E_UNAVAILABLE", "E_INTERNAL"]) assert.doesNotMatch(shotProblem({ code: c }, "A"), /E_|error|pane/i);
});

// ---- R198-D: unified canvas source picker helpers & "now" line ----

test("R198-D: parseCanvasSourceKey parses empty, tasks, plan, terminal, and pane keys", () => {
  assert.equal(SOURCE_TASKS, "src:tasks");
  assert.equal(SOURCE_PLAN, "src:plan");
  assert.equal(sourceKeyTerminal("n-ryzen"), "src:terminal:n-ryzen");
  assert.deepEqual(parseCanvasSourceKey(""), { kind: "none" });
  assert.deepEqual(parseCanvasSourceKey(SOURCE_TASKS), { kind: "tasks" });
  assert.deepEqual(parseCanvasSourceKey(SOURCE_PLAN), { kind: "plan" });
  assert.deepEqual(parseCanvasSourceKey("src:terminal:n-ryzen"), { kind: "terminal", nodeId: "n-ryzen" });
  assert.deepEqual(parseCanvasSourceKey("n-eff\0p1"), { kind: "pane", nodeId: "n-eff", paneId: "p1", key: "n-eff\0p1" });
});

test("R198-D: paneKindBadge returns tab for browser_ext, native app for desktop panes, and empty otherwise", () => {
  assert.equal(paneKindBadge({ pane_id: "x-1", source: "browser_ext" }), "tab");
  assert.equal(paneKindBadge({ pane_id: "desktop:notepad" }), "native app");
  assert.equal(paneKindBadge({ pane_id: "p2", desktop_app: "notepad" }), "native app");
  assert.equal(paneKindBadge({ pane_id: "p1", source: "mission_task" }), "");
  assert.equal(paneKindBadge(null), "");
});

test("R198-D: buildCanvasSourceGroups groups every pane and tab by machine, adds Terminal and This mission, and keeps unknown-node panes visible", () => {
  const machines = [
    { node_id: "n-ryzen", name: "ryzen", role: "overlord", online: true },
    { node_id: "n-eff", name: "effibit01", role: "minion", online: true },
    { node_id: "n-off", name: "box-off", role: "minion", online: false },
  ];
  const panes = [
    { pane_id: "p1", node_id: "n-ryzen", title: "Overlord Console", source: "owner_open_app" },
    { pane_id: "x-1", node_id: "n-eff", title: "Inbox", source: "browser_ext" },
    { pane_id: "desktop:notepad", node_id: "n-eff", title: "Notepad", desktop_app: "notepad" },
    { pane_id: "p-orphan", node_id: "n-ghost", node_name: "ghost-box", title: "Orphan App" },
  ];

  const withPlan = buildCanvasSourceGroups({
    machines,
    panes,
    includePlan: true,
    taskCount: 4,
    planBadge: "3 steps",
  });

  const overlordGroup = withPlan.find((g) => g.label === "Overlord (ryzen)");
  assert.ok(overlordGroup, "overlord group named 'Overlord (<name>)'");
  assert.ok(overlordGroup.items.some((it) => it.key === "n-ryzen\0p1"));
  assert.deepEqual(
    overlordGroup.items.find((it) => it.key === "src:terminal:n-ryzen"),
    { key: "src:terminal:n-ryzen", kind: "terminal", nodeId: "n-ryzen", label: "Terminal", badge: "live commands" },
  );

  const effGroup = withPlan.find((g) => g.label === "effibit01");
  assert.ok(effGroup, "online minion group");
  assert.equal(effGroup.items.find((it) => it.key === "n-eff\0x-1")?.badge, "tab");
  assert.equal(effGroup.items.find((it) => it.key === "n-eff\0desktop:notepad")?.badge, "native app");
  assert.equal(effGroup.items.find((it) => it.key === "src:terminal:n-eff")?.badge, "live commands");

  const offGroup = withPlan.find((g) => g.label === "box-off (offline)");
  assert.ok(offGroup, "offline minion marked '(offline)'");
  assert.equal(offGroup.items.find((it) => it.key === "src:terminal:n-off")?.badge, "offline");

  const orphanItem = withPlan.flatMap((g) => g.items).find((it) => it.key === "n-ghost\0p-orphan");
  assert.ok(orphanItem, "panes whose node_id isn't in machines stay visible");

  const missionGroup = withPlan.find((g) => g.label === "This mission");
  assert.ok(missionGroup, "'This mission' group included");
  assert.deepEqual(
    missionGroup.items.find((it) => it.key === SOURCE_TASKS),
    { key: SOURCE_TASKS, kind: "tasks", label: "Assigned tasks", badge: "4" },
  );
  assert.deepEqual(
    missionGroup.items.find((it) => it.key === SOURCE_PLAN),
    { key: SOURCE_PLAN, kind: "plan", label: "Plan", badge: "3 steps" },
  );

  const noPlan = buildCanvasSourceGroups({
    machines: machines.slice(1, 2),
    panes: panes.filter((p) => p.node_id === "n-eff"),
    includePlan: false,
    taskCount: 2,
  });
  const noPlanMission = noPlan.find((g) => g.label === "This mission");
  assert.ok(noPlanMission?.items.some((it) => it.key === SOURCE_TASKS));
  assert.equal(noPlanMission?.items.some((it) => it.key === SOURCE_PLAN), false);
});

test("R198-D: formatCanvasNowLine formats stopped, waiting, running, and idle states in plain words without raw IDs", () => {
  const machines = [
    { node_id: "n-ryzen", name: "ryzen", role: "overlord", online: true },
    { node_id: "n-eff", name: "effibit01", role: "minion", online: true },
  ];

  const stopped = formatCanvasNowLine({ stopped: true, machines });
  assert.match(stopped, /stopped/i);
  assert.doesNotMatch(stopped, /n-ryzen|n-eff/);

  const waiting = formatCanvasNowLine({
    stopped: false,
    machines,
    board: {
      columns: {
        needs_you: [{ task_id: "t-123", title: "Approve wire", minion: "n-eff" }],
        in_progress: [],
      },
    },
  });
  assert.match(waiting, /waiting|needs you/i);
  assert.match(waiting, /Approve wire/);
  assert.match(waiting, /effibit01/);
  assert.doesNotMatch(waiting, /t-123|n-eff/);

  const runningBoard = formatCanvasNowLine({
    stopped: false,
    machines,
    board: {
      columns: {
        needs_you: [],
        in_progress: [{ task_id: "t-456", title: "Fetch invoices", minion: "n-eff" }],
      },
    },
  });
  assert.match(runningBoard, /Fetch invoices/);
  assert.match(runningBoard, /effibit01/);
  assert.doesNotMatch(runningBoard, /t-456|n-eff/);

  const runningMinion = formatCanvasNowLine({
    stopped: false,
    tasks: [{ task_id: "t-789", title: "Scan inbox", state: "running" }],
    machineName: "effibit01",
  });
  assert.match(runningMinion, /Scan inbox/);
  assert.doesNotMatch(runningMinion, /t-789/);

  const idle = formatCanvasNowLine({
    stopped: false,
    machines,
    board: { columns: { needs_you: [], in_progress: [] } },
  });
  assert.ok(idle.length > 0);
  assert.match(idle, /idle|ready|online|no active/i);
  assert.doesNotMatch(idle, /n-ryzen|n-eff/);
});
