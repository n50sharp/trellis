// R140: near-copies of one learned skill (the same objective in other words) are found, and different skills are not. The pairs are the
// God's Eye View skills effibit01 listed on 2026-12-06 (GET /mission/api/learn/skills), with made-up steps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { better, meaningWords, nearCopy, nearCopyGroups, type Sk } from "./near_copy.ts";
import { deriveGoal } from "./goal.ts";
import type { DoneCheck, LearnedSkillData, LearnStep, SkillTest } from "./types.ts";

const ORIGIN = "http://127.0.0.1:42003";
const click = (name: string, role = "button"): LearnStep => ({ kind: "click", target: { role, name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 } });
let n = 0;
function sk(name: string, stepsIn?: LearnStep[], extra: Partial<LearnedSkillData> & { check?: DoneCheck; test?: SkillTest } = {}, origin = ORIGIN): Sk {
  const { check, ...rest } = extra;
  const steps = stepsIn ?? [click(`only ${name}`)]; // each its own steps unless a test says otherwise (equal steps are one skill: rule 6)
  const goal = deriveGoal(name, steps);
  const data: LearnedSkillData = { v: 1, app: { name: "God's Eye View", origin }, name, start_url: `${origin}/`, steps, goal: check ? { ...goal, check } : goal, ...rest };
  return { info: { id: `learned-${++n}`, title: `God's Eye View: ${name}`, name, app: data.app, steps: steps.length }, data };
}

test("R140: the near-copies effibit01 had are found (same objective in other words)", () => {
  const pairs: Array<[string, string, LearnStep[]?, LearnStep[]?]> = [
    ["Search and fly to a place", "Search for a place and fly to it"],
    ["Draw shapes and pins on the globe", "Draw shapes and pins on the map"],
    ["Change visual presets and map source", "Adjust visual presets and map source (VISUAL)"],
    ["Turn on live flight", "Enable a live data layer like Live Flights"],
    // only alike in some words: the same last step (the one that reaches the goal) makes them one
    ["Browse and toggle data layers", "Open the data layers panel and search or filter layers", [click("Layers"), click("Data layers")], [click("Layers"), click("Filter"), click("Data layers")]],
  ];
  for (const [a, b, sa, sb] of pairs) {
    assert.ok(nearCopy(sk(a, sa ?? [click("A")]), sk(b, sb ?? [click("B")])), `"${a}" and "${b}" are one skill`);
  }
  assert.deepEqual([...meaningWords("Turn on live flights")].sort(), ["enable", "flight", "live"]);
});

test("R140: different skills of the same app stay apart", () => {
  const apart: Array<[Sk, Sk, string]> = [
    [sk("Turn on live flights"), sk("Turn off live flights"), "opposite verbs"],
    [sk("Show the cloud layer"), sk("Hide the cloud layer"), "show / hide"],
    [sk("Enable a live data layer like Live Flights", [click("Layers"), click("Live Flights")]), sk("Enable a live data layer like Live Vessels", [click("Layers"), click("Live Vessels")]), "another layer: other last step"],
    [sk("Browse and toggle data layers", [click("Layers"), click("Toggle")]), sk("Open the data layers panel and search or filter layers", [click("Layers"), click("Filter"), click("Search")]), "only alike in words, other last step"],
    [sk("Show weather layer"), sk("Show vessels layer"), "two of three words"],
    [sk("Search and fly to a place"), sk("Search and fly to a place", [click("A")], {}, "http://other.test:1"), "another app"],
    [sk("Turn on live flight", [click("A")], { check: { kind: "text", text: "Flights on" } }), sk("Enable a live data layer like Live Flights", [click("B")], { check: { kind: "text", text: "Live layer list" } }), "different done-checks"],
  ];
  // the same steps are one skill, whatever the names say (the check-up's rule)
  assert.ok(nearCopy(sk("Show weather layer", [click("Weather")]), sk("Weather on", [click("Weather")])));
  for (const [a, b, why] of apart) assert.equal(nearCopy(a, b), false, `${a.data.name} / ${b.data.name}: ${why}`);
});

test("R140: in a group of near-copies the working one stays, then untested, then not working yet", () => {
  const untested = sk("Search and fly to a place");
  const working = sk("Search for a place and fly to it", [click("A")], { test: { status: "working", at: "2026-12-06T00:00:00Z" } });
  const broken = sk("Search a place and fly to it", [click("A")], { test: { status: "not_working", reason: "gone" } });
  const other = sk("Look around");
  const groups = nearCopyGroups([untested, broken, other, working]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.map((s) => s.data.name), ["Search for a place and fly to it", "Search and fly to a place", "Search a place and fly to it"]);
  assert.ok(better(untested, broken) < 0, "untested beats not working yet");
});
