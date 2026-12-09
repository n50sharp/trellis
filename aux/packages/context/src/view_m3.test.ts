// C6 (M3a) point 3: recall lines show since and sure. docs/78-v110-design.md section 1 M3 "Confidence shown to the agent".
import { test } from "node:test";
import assert from "node:assert/strict";
import { ContextCompiler } from "./view.ts";

test("retrievalBlock: '[n] (memory <ref>, since <date>, sure <x>) text'; sure = confidence, else importance", () => {
  const c = new ContextCompiler({ budget: 10_000 });
  const block = c.retrievalBlock([
    { id: "it-1", source: "memory", text: "MTU is 1420", valid_from: "2026-11-30T10:00:00.000Z", confidence: 0.8, importance: 0.3 },
    { id: "it-2", source: "memory", text: "port 51820", valid_from: "2026-11-29T08:00:00.000Z", importance: 0.75 },
    { id: "cap-3", source: "past episode", text: "Day summary", valid_from: "2026-11-28T08:50:00.000Z" },
    { id: "it-4", source: "memory", text: "no dates" },
    { id: "it-5", source: "memory", text: "bad date", valid_from: "not a date", confidence: 1 },
  ]);
  const lines = block.split("\n");
  assert.equal(lines[1], "[1] (memory it-1, since 2026-11-30, sure 0.8) MTU is 1420");
  assert.equal(lines[2], "[2] (memory it-2, since 2026-11-29, sure 0.75) port 51820");
  assert.equal(lines[3], "[3] (past episode cap-3, since 2026-11-28) Day summary");
  assert.equal(lines[4], "[4] (memory it-4) no dates");
  assert.equal(lines[5], "[5] (memory it-5, sure 1) bad date");
});
