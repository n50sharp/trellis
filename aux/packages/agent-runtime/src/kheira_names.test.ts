// R104b (Kheira v0.1.0): an agent without a Welcome name calls itself Kheira; its fallback prompt says Kheira.
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { DEFAULT_AGENT_NAME, applyNamePrefix, ensureRulesFile, loadRules, readAgentName } from "./default_rules.ts";

test("R104b: no Welcome name -> the agent is Kheira, and the default rules and reply prefix say so", () => {
  const d = mkdtempSync(join(tmpdir(), "kheira-"));
  try {
    ensureRulesFile(d);
    assert.equal(DEFAULT_AGENT_NAME, "Kheira");
    assert.equal(readAgentName(d), "Kheira");
    assert.match(loadRules(d), /Start every reply with your name: "Kheira: "/);
    assert.doesNotMatch(loadRules(d), /Trellis/);
    assert.equal(applyNamePrefix("Hi", " "), "Kheira: Hi");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("R104b: the fallback system prompt says Kheira; inside names (state folder, binary) stay", () => {
  const loop = fs.readFileSync(new URL("./loop.ts", import.meta.url), "utf8");
  assert.match(loop, /You are a helpful Kheira agent\./);
  const rules = fs.readFileSync(new URL("./default_rules.ts", import.meta.url), "utf8");
  assert.match(rules, /"Trellis", "aux", "state"/);
});
