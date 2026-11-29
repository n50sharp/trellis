// R51: the live view of a minion's pane polls only while visible, one request at a time, and says plainly when the machine is offline.
import assert from "node:assert/strict";
import { test } from "node:test";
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
