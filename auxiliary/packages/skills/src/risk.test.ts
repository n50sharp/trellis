import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyChange } from "./risk.ts";

test("classifyChange tiers", () => {
  assert.equal(classifyChange({ paths: ["memory/items/a.md"] }).tier, "T0");
  assert.equal(classifyChange({ paths: ["skills/x/SKILL.md"] }).tier, "T1");
  assert.equal(classifyChange({ paths: ["prompts/p.md"] }).tier, "T1");
  assert.equal(classifyChange({ paths: ["config/mission.json"] }).tier, "T1");
  assert.equal(classifyChange({ paths: ["auxiliary/packages/x/src/a.ts"] }).tier, "T2");
  assert.equal(classifyChange({ paths: ["aux/packages/x/src/a.ts"] }).tier, "T2", "the old folder name, from a machine before v1.5.0");
  for (const p of ["core/internal/a.go", "policy/a.cedar", "schema/v1/a.json", "packaging/a.wxs"]) {
    assert.equal(classifyChange({ paths: [p] }).tier, "T3");
  }
});

test("mixed takes highest; unknown and empty are unclassified", () => {
  assert.equal(classifyChange({ paths: ["skills/a.md", "aux/b.ts", "core/c.go"] }).tier, "T3");
  assert.equal(classifyChange({ paths: ["skills/a.md", "README.md"] }).tier, "unclassified");
  assert.equal(classifyChange({ paths: [] }).tier, "unclassified");
});

test("classifyChange: a skill's own SKILL.md and ops/<op>.json are T1 (R75-3)", () => {
  const files = ["SKILL.md", "ops/get-flight-status.json", "ops/a.b-c_1.json"];
  assert.equal(classifyChange({ paths: files, kind: "skill" }).tier, "T1");
  // only for a skill candidate, only these two shapes, never a way out of the skill folder
  assert.equal(classifyChange({ paths: ["SKILL.md"] }).tier, "unclassified");
  assert.equal(classifyChange({ paths: ["SKILL.md"], kind: "prompt" }).tier, "unclassified");
  for (const bad of ["ops/x.txt", "ops/../x.json", "ops/a/b.json", "../SKILL.md", "other/SKILL.md", "ops/.json"]) {
    assert.equal(classifyChange({ paths: ["SKILL.md", bad], kind: "skill" }).tier, "unclassified", bad);
  }
  // a higher tier still wins
  assert.equal(classifyChange({ paths: ["SKILL.md", "core/x.go"], kind: "skill" }).tier, "T3");
});
