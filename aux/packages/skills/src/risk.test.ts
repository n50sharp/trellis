import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyChange } from "./risk.ts";

test("classifyChange tiers", () => {
  assert.equal(classifyChange({ paths: ["memory/items/a.md"] }).tier, "T0");
  assert.equal(classifyChange({ paths: ["skills/x/SKILL.md"] }).tier, "T1");
  assert.equal(classifyChange({ paths: ["prompts/p.md"] }).tier, "T1");
  assert.equal(classifyChange({ paths: ["config/mission.json"] }).tier, "T1");
  assert.equal(classifyChange({ paths: ["aux/packages/x/src/a.ts"] }).tier, "T2");
  for (const p of ["core/internal/a.go", "policy/a.cedar", "schema/v1/a.json", "packaging/a.wxs"]) {
    assert.equal(classifyChange({ paths: [p] }).tier, "T3");
  }
});

test("mixed takes highest; unknown and empty are unclassified", () => {
  assert.equal(classifyChange({ paths: ["skills/a.md", "aux/b.ts", "core/c.go"] }).tier, "T3");
  assert.equal(classifyChange({ paths: ["skills/a.md", "README.md"] }).tier, "unclassified");
  assert.equal(classifyChange({ paths: [] }).tier, "unclassified");
});
