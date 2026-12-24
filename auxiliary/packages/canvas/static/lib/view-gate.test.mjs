import assert from "node:assert/strict";
import { test } from "node:test";
import { createViewGate, isViewable } from "./view-gate.mjs";

test("D66: a hidden tab or a 0x0 frame is not viewable", () => {
  assert.equal(isViewable({ innerWidth: 800, innerHeight: 600 }, { visibilityState: "visible" }), true);
  assert.equal(isViewable({ innerWidth: 800, innerHeight: 600 }, { visibilityState: "hidden" }), false);
  assert.equal(isViewable({ innerWidth: 0, innerHeight: 0 }, { visibilityState: "visible" }), false);
  assert.equal(isViewable({}, {}), true);
});

test("D66: the gate pauses once when hidden and resumes once when seen again", () => {
  const win = { innerWidth: 800, innerHeight: 600 };
  const doc = { visibilityState: "visible" };
  const log = [];
  const gate = createViewGate(win, doc, { pause: () => log.push("pause"), resume: () => log.push("resume") });
  gate.check();
  assert.deepEqual(log, []);
  win.innerWidth = 0;
  win.innerHeight = 0;
  gate.check();
  gate.check();
  assert.deepEqual(log, ["pause"]);
  assert.equal(gate.isPaused(), true);
  win.innerWidth = 800;
  win.innerHeight = 600;
  gate.check();
  gate.check();
  assert.deepEqual(log, ["pause", "resume"]);
});
