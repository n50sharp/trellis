import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RULES_TEXT, applyNamePrefix, ensureRulesFile, loadRules, readAgentName } from "./default_rules.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));

test("default text has exactly the four rules", () => {
  const nums = DEFAULT_RULES_TEXT.split("\n").filter((l) => /^\d\. /.test(l));
  assert.equal(nums.length, 4);
  assert.match(DEFAULT_RULES_TEXT, /Least attention, most value/);
  assert.match(DEFAULT_RULES_TEXT, /Evidence before answers/);
  assert.match(DEFAULT_RULES_TEXT, /Never say an action is done unless a step in this turn ran and the fresh screen shows the result\./);
  assert.match(DEFAULT_RULES_TEXT, /Plain replies/);
  assert.match(DEFAULT_RULES_TEXT, /Nothing needed from you\./);
});

test("no Welcome name: Trellis", () => {
  const d = tmp();
  assert.equal(readAgentName(d), "Trellis");
  assert.match(loadRules(d), /Start every reply with your name: "Trellis: "/);
});

test("Welcome name fills the placeholder; a later name change updates it without touching rules.md", () => {
  const d = tmp();
  ensureRulesFile(d);
  fs.writeFileSync(path.join(d, "welcome.json"), JSON.stringify({ name: "Ada" }));
  assert.match(loadRules(d), /"Ada: "/);
  assert.match(fs.readFileSync(path.join(d, "rules.md"), "utf8"), /\{\{name\}\}/);
  fs.writeFileSync(path.join(d, "welcome.json"), JSON.stringify({ name: "Bea" }));
  assert.match(loadRules(d), /"Bea: "/);
});

test("rules.md is created once; owner edits win; empty file = no rules", () => {
  const d = tmp();
  const f = ensureRulesFile(d);
  assert.equal(fs.readFileSync(f, "utf8"), DEFAULT_RULES_TEXT);
  fs.writeFileSync(f, "Be brief, {{name}}.");
  ensureRulesFile(d);
  assert.equal(loadRules(d), "Be brief, Trellis.");
  fs.writeFileSync(f, "");
  ensureRulesFile(d);
  assert.equal(loadRules(d), "");
});

test("name prefix once, never on JSON", () => {
  assert.equal(applyNamePrefix("Done.", "Ada"), "Ada: Done.");
  assert.equal(applyNamePrefix("Ada: Done.", "Ada"), "Ada: Done.");
  assert.equal(applyNamePrefix(applyNamePrefix("Done.", "Ada"), "Ada"), "Ada: Done.");
  assert.equal(applyNamePrefix('{"say":"x"}', "Ada"), '{"say":"x"}');
  assert.equal(applyNamePrefix("", "Ada"), "");
  assert.equal(applyNamePrefix("Hi", " "), "Trellis: Hi");
});

test("R47: strips leading owner address and repeated agent prefix; rule 4 forbids addressing owner", () => {
  assert.match(DEFAULT_RULES_TEXT, /never address the owner by name at the start/i);
  assert.equal(applyNamePrefix("ngom: hi", "Overlord"), "Overlord: hi");
  assert.equal(applyNamePrefix("Cheng, done", "Overlord"), "Overlord: done");
  assert.equal(applyNamePrefix("Overlord: ngom: I can't do that", "Overlord"), "Overlord: I can't do that");
  assert.equal(applyNamePrefix("Overlord: Overlord: x", "Overlord"), "Overlord: x");
  assert.equal(applyNamePrefix("overlord: cheng, ok", "Overlord"), "Overlord: ok");
  assert.equal(applyNamePrefix("alice: check this", "Overlord", "human:alice@example.ts.net"), "Overlord: check this");
  assert.equal(applyNamePrefix("Cheng is away", "Overlord"), "Overlord: Cheng is away");
  assert.equal(applyNamePrefix("Normal reply.", "Overlord"), "Overlord: Normal reply.");
});
