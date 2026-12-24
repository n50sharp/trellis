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

// ---- v1.4.0 cu9: a native window's view runs faster while Kheira acts on it and shows what it did ----
// (design docs/v1.4.0/cu0-computer-use-design.md section 3 "Agent overlay"; rate cap from cu1-diagnose.md E7)
import { ACT_SHOWN_MS, ACTING_MS, FAST_LARGE_MS, FAST_SMALL_MS, actLine, makeShotOverlay, ringPlace } from "./canvas-view.mjs";

const fakeEl = () => ({ hidden: true, textContent: "", style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } });

function actRig(frame) {
  let t = 5_000_000;
  let seen = true;
  const timers = [];
  const calls = [];
  const img = { hidden: true, src: "", clientWidth: 800, clientHeight: 450, naturalWidth: 960, naturalHeight: 720, offsetLeft: 0, offsetTop: 0, removeAttribute(n) { if (n === "src") this.src = ""; } };
  const note = { hidden: true, textContent: "" };
  const overlay = { ring: fakeEl(), label: fakeEl(), badge: fakeEl() };
  const view = createShotView({
    img, note, overlay, now: () => t, visible: () => seen,
    every: (fn, ms) => (timers.push({ fn, ms, live: true }), timers.length),
    stopEvery: (id) => { timers[id - 1].live = false; },
    fetchFrame: async () => { calls.push(t); return frame(t); },
  });
  const live = () => timers.filter((x) => x.live).map((x) => x.ms);
  const fire = async () => { const x = timers.filter((y) => y.live).at(-1); await x.fn(); await tick(); };
  return { view, img, note, overlay, timers, calls, live, fire, advance: (ms) => { t += ms; }, setVisible: (v) => { seen = v; } };
}
const PIC = "data:image/jpeg;base64,AAAA";
const actAt = (iso, age, extra = {}) => ({ image: PIC, act: { verb: "click", label: 'click on Button "Save" at 410,310', at: iso, age_ms: age, x: 0.5, y: 0.25, win_w: 800, win_h: 600, app: "Notepad", ...extra } });

test("cu9: 2 s while idle; 4 a second while Kheira acts on a small window, 2 a second on a large or unknown one; back to 2 s when the act is old", async () => {
  let answer = { image: PIC };
  const r = actRig(() => answer);
  r.view.start("n1", "desktop:200");
  await tick();
  assert.deepEqual(r.live(), [2000], "no act: the idle 2 s poll");
  assert.equal(ACTING_MS, 5000);
  assert.equal(FAST_SMALL_MS, 250);
  assert.equal(FAST_LARGE_MS, 500);

  answer = actAt("2026-12-20T10:00:00.000Z", 100); // 800 x 600 = 0.48 M pixels
  await r.fire();
  assert.deepEqual(r.live(), [250], "acting on a small window: 4 a second");

  answer = actAt("2026-12-20T10:00:00.000Z", 300, { win_w: 2560, win_h: 1440 }); // 3.7 M pixels (cu1: Excel, Earth)
  await r.fire();
  assert.deepEqual(r.live(), [500], "a large window: 2 a second");

  const { win_w, win_h, ...noSize } = actAt("2026-12-20T10:00:00.000Z", 400).act;
  answer = { image: PIC, act: noSize };
  await r.fire();
  assert.deepEqual(r.live(), [500], "window size unknown: the safe 2 a second");

  r.advance(5000);
  answer = actAt("2026-12-20T10:00:00.000Z", 5400);
  await r.fire();
  assert.deepEqual(r.live(), [2000], "the act is older than a few seconds: back to 2 s");
});

test("cu9: the fast rate needs the slot on screen; hidden asks nothing; never two requests in flight while fast", async () => {
  let release;
  let slow = false;
  const r = actRig(() => (slow ? new Promise((res) => { release = () => res(actAt("2026-12-20T10:00:01.000Z", 50)); }) : actAt("2026-12-20T10:00:00.000Z", 50)));
  r.view.start("n1", "desktop:200");
  await tick();
  assert.deepEqual(r.live(), [250]);
  slow = true;
  await r.fire();
  await r.fire();
  await r.fire();
  assert.equal(r.calls.length, 2, "a slow picture is not asked again: the next tick is dropped, not queued");
  release();
  await tick();
  r.setVisible(false);
  r.view.visibilityChanged();
  assert.deepEqual(r.live(), [], "not on screen: no timer at all, even while acting");
  r.setVisible(true);
  r.view.visibilityChanged();
  await tick();
  assert.deepEqual(r.live(), [250]);
});

test("cu9: a ring at the act's point and a one-line label for 2 s, a badge while acting; drawn in our canvas, nothing on the owner's screen", async () => {
  let answer = actAt("2026-12-20T10:00:00.000Z", 100);
  const r = actRig(() => answer);
  r.view.start("n1", "desktop:200");
  await tick();
  const { ring, label, badge } = r.overlay;
  assert.equal(ring.hidden, false);
  // 960 x 720 picture letterboxed in an 800 x 450 box: shown 600 x 450 from x=100; the point (0.5, 0.25) is at 400, 112.5
  assert.equal(ring.style.left, "386px");
  assert.equal(ring.style.top, "98.5px");
  assert.equal(label.hidden, false);
  assert.equal(label.textContent, "Kheira clicked Save");
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, "Kheira is using Notepad");
  assert.equal(ACT_SHOWN_MS, 2000);

  r.advance(2100);
  answer = actAt("2026-12-20T10:00:00.000Z", 2200);
  await r.fire();
  assert.equal(ring.hidden, true, "the ring goes after 2 s");
  assert.equal(label.hidden, true, "and so does the label");
  assert.equal(badge.hidden, false, "the badge stays while Kheira is still acting");

  answer = actAt("2026-12-20T10:00:02.300Z", 80, { label: 'invoke on Button "Add New Tab"', verb: "invoke", x: undefined, y: undefined, box: { x: 0.5, y: 0.1, w: 0.1, h: 0.1 } });
  await r.fire();
  assert.equal(ring.hidden, false, "a new act shows again");
  assert.equal(label.textContent, "Kheira clicked Add New Tab");
  assert.equal(ring.style.left, "416px", "an element act: the ring sits on the centre of its box (100 + 0.55 x 600 - 14)");

  r.advance(6000);
  answer = { image: PIC };
  await r.fire();
  assert.equal(badge.hidden, true, "no recent act: no badge");
  assert.equal(ring.hidden, true);

  answer = actAt("2026-12-20T10:00:09.000Z", 10);
  await r.fire();
  r.view.stop();
  assert.equal(ring.hidden, true, "stop hides the overlay");
  assert.equal(label.hidden, true);
  assert.equal(badge.hidden, true);
});

test("cu9: a web pane's plain picture (a data URL) shows no overlay; the old offline and closed words stay", async () => {
  let fail = null;
  const r = actRig(() => { if (fail) throw Object.assign(new Error("x"), { code: fail }); return PIC; });
  r.view.start("n1", "x-1");
  await tick();
  assert.equal(r.img.src, PIC);
  assert.equal(r.overlay.badge.hidden, true);
  assert.equal(r.overlay.ring.hidden, true);
  assert.deepEqual(r.live(), [2000]);
  fail = "E_NOT_FOUND";
  await r.fire();
  assert.equal(r.note.textContent, "That app has been closed on the machine.");
});

test("cu9: actLine says the driver's act in one plain line, never a code or a point", () => {
  assert.equal(actLine({ label: 'click on Button "Save" at 410,310' }), "Kheira clicked Save");
  assert.equal(actLine({ label: 'invoke on Button "Add New Tab"' }), "Kheira clicked Add New Tab");
  assert.equal(actLine({ label: 'double click on ListItem "report.xlsx" at 5,6' }), "Kheira double-clicked report.xlsx");
  assert.equal(actLine({ label: 'right click on an unnamed spot at 1,2' }), "Kheira right-clicked an unnamed spot");
  assert.equal(actLine({ label: 'type 5 characters into Edit "Text editor" at 10,20' }), "Kheira typed 5 characters into Text editor");
  assert.equal(actLine({ label: "press the key ctrl+s" }), "Kheira pressed the key ctrl+s");
  assert.equal(actLine({ label: 'scroll on Pane "Sheet" at 3,4' }), "Kheira scrolled in Sheet");
  assert.equal(actLine({ label: 'setvalue on Edit "Search"' }), "Kheira filled in Search");
  assert.equal(actLine({ label: "frobnicate" }), "Kheira: frobnicate");
  assert.ok(actLine({ label: `click on Button "${"x".repeat(200)}"` }).length <= 80);
  assert.equal(actLine({}), "");
});

test("cu9: ringPlace maps a share of the window onto the letterboxed picture", () => {
  // a wide picture in the 16:9 box: bars above and below
  assert.deepEqual(ringPlace({ boxW: 800, boxH: 450, picW: 1000, picH: 400, x: 0, y: 0 }), { left: -14, top: (450 - 320) / 2 - 14, size: 28 });
  assert.deepEqual(ringPlace({ boxW: 800, boxH: 450, picW: 1000, picH: 400, box: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } }), { left: 600 - 14, top: 65 + 240 - 14, size: 28 });
  assert.equal(ringPlace({ boxW: 0, boxH: 450, picW: 1000, picH: 400, x: 0.5, y: 0.5 }), null, "not laid out yet: no ring");
  assert.equal(ringPlace({ boxW: 800, boxH: 450, picW: 1000, picH: 400 }), null, "no point and no box: no ring");
});

test("cu9: makeShotOverlay adds a ring, a label and a badge beside the picture that never take a click", () => {
  const made = [];
  const parent = { kids: [], appendChild(n) { this.kids.push(n); } };
  const doc = { createElement: (tag) => { const e = { tag, ...fakeEl(), className: "" }; made.push(e); return e; } };
  const img = { parentNode: parent };
  const o = makeShotOverlay(doc, img);
  assert.deepEqual(Object.keys(o).sort(), ["badge", "label", "ring"]);
  assert.equal(parent.kids.length, 3);
  for (const e of made) {
    assert.equal(e.style.pointerEvents, "none", "read-only: the canvas forwards no input to a native window");
    assert.equal(e.hidden, true);
  }
  assert.equal(makeShotOverlay(doc, {}), null, "no place to put it: no overlay");
  // the page tests' small DOM has no style on its elements: the overlay is still made, never a throw that stops the page
  const bare = makeShotOverlay({ createElement: () => ({ hidden: false, setAttribute() {} }) }, { parentNode: parent });
  assert.equal(bare.ring.hidden, true);
});
