import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RULES_TEXT, applyNamePrefix, ensureRulesFile, loadRules, readAgentName, withBuiltInRules } from "./default_rules.ts";

// R169: the default texts older builds wrote (Ryzen held the first one: rule 4 without "(once only; ...)")
const RYZEN_OLD_DEFAULT = DEFAULT_RULES_TEXT.split("\n").filter((l) => !l.startsWith("5. ")).join("\n").replace(' (once only; never address the owner by name at the start)', "");
const R31_OLD_DEFAULT = RYZEN_OLD_DEFAULT.replace(" Never say an action is done unless a step in this turn ran and the fresh screen shows the result.", "");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));

// R161/R160: the default text now has FIVE rules (the fifth: use learned skills), so the old "exactly the four rules" check was changed on purpose.
test("default text has exactly the five rules", () => {
  const nums = DEFAULT_RULES_TEXT.split("\n").filter((l) => /^\d\. /.test(l));
  assert.equal(nums.length, 5);
  assert.match(DEFAULT_RULES_TEXT, /Least attention, most value/);
  assert.match(DEFAULT_RULES_TEXT, /Evidence before answers/);
  assert.match(DEFAULT_RULES_TEXT, /Never say an action is done unless a step in this turn ran and the fresh screen shows the result\./);
  assert.match(DEFAULT_RULES_TEXT, /Plain replies/);
  assert.match(DEFAULT_RULES_TEXT, /Nothing needed from you\./);
});

test("R160: rule 5 makes every agent check the app's learned skills before a page or app step, use a working one that fits, and say which", () => {
  const five = DEFAULT_RULES_TEXT.split("\n").find((l) => l.startsWith("5. "))!;
  assert.match(five, /^5\. Use learned skills: before you work a page or app step, check the learned skills of that app/);
  assert.match(five, /use a working skill that fits the step/);
  assert.match(five, /If none fits, do the step yourself/);
  assert.match(five, /Always say in the chat which skill you used, or that none fit\./);
  assert.match(loadRules(tmp()), /5\. Use learned skills/);
});

test("R160: a rules.md that still holds exactly the old four rules gets the fifth; an edited one is never touched", () => {
  const d = tmp();
  const f = path.join(d, "rules.md");
  const four = DEFAULT_RULES_TEXT.split("\n").filter((l) => !l.startsWith("5. ")).join("\n");
  fs.writeFileSync(f, four);
  assert.doesNotMatch(four, /Use learned skills/);
  assert.match(loadRules(d), /5\. Use learned skills/, "read as the current default at once");
  ensureRulesFile(d);
  assert.equal(fs.readFileSync(f, "utf8"), DEFAULT_RULES_TEXT, "and the file is upgraded");
  // the owner's edit of the four rules (a word changed) stays as it is
  fs.writeFileSync(f, four.replace("Least attention", "Least noise"));
  ensureRulesFile(d);
  assert.match(loadRules(d), /^Rules for every reply:\n1\. Least noise/, "the owner text stays first");
  assert.match(loadRules(d), /Use learned skills/, "R169: the built-in rule 5 is still added after it");
  assert.doesNotMatch(fs.readFileSync(f, "utf8"), /Use learned skills/, "and the file is not touched");
  assert.match(fs.readFileSync(f, "utf8"), /Least noise/);
});

test("no Welcome name: Kheira", () => {
  const d = tmp();
  assert.equal(readAgentName(d), "Kheira");
  assert.match(loadRules(d), /Start every reply with your name: "Kheira: "/);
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
  assert.match(loadRules(d), /^Be brief, Kheira\.\n/);
  assert.ok(!loadRules(d).includes("Least attention"));
  fs.writeFileSync(f, "");
  ensureRulesFile(d);
  assert.equal(fs.readFileSync(f, "utf8"), "", "an empty file stays empty");
  assert.ok(!loadRules(d).includes("Least attention") && loadRules(d).startsWith("5. Use learned skills"), "R169: only the built-in rules are left");
});

test("name prefix once, never on JSON", () => {
  assert.equal(applyNamePrefix("Done.", "Ada"), "Ada: Done.");
  assert.equal(applyNamePrefix("Ada: Done.", "Ada"), "Ada: Done.");
  assert.equal(applyNamePrefix(applyNamePrefix("Done.", "Ada"), "Ada"), "Ada: Done.");
  assert.equal(applyNamePrefix('{"say":"x"}', "Ada"), '{"say":"x"}');
  assert.equal(applyNamePrefix("", "Ada"), "");
  assert.equal(applyNamePrefix("Hi", " "), "Kheira: Hi");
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

test("R169: any older default rules.md (Ryzen's text, the R31 text, CRLF) is upgraded to the current rules, edited ones keep the owner text", () => {
  assert.ok(!RYZEN_OLD_DEFAULT.includes("once only") && !R31_OLD_DEFAULT.includes("Never say an action is done"));
  for (const old of [RYZEN_OLD_DEFAULT, R31_OLD_DEFAULT, RYZEN_OLD_DEFAULT.replace(/\n/g, "\r\n")]) {
    const d = tmp();
    const f = path.join(d, "rules.md");
    fs.writeFileSync(f, old);
    ensureRulesFile(d);
    assert.equal(fs.readFileSync(f, "utf8"), DEFAULT_RULES_TEXT);
    assert.match(loadRules(d), /5\. Use learned skills/);
  }
  const d = tmp();
  fs.writeFileSync(path.join(d, "rules.md"), RYZEN_OLD_DEFAULT.replace("Least attention", "Least noise"));
  ensureRulesFile(d);
  assert.match(fs.readFileSync(path.join(d, "rules.md"), "utf8"), /Least noise/);
  assert.doesNotMatch(fs.readFileSync(path.join(d, "rules.md"), "utf8"), /Use learned skills/);
});

test("R169: an old default is read as the current rules at once, before the node rewrites the file", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, "rules.md"), RYZEN_OLD_DEFAULT);
  assert.match(loadRules(d), /5\. Use learned skills/);
  assert.match(loadRules(d), /\(once only; never address the owner by name at the start\)/);
});

test("R169: an edited, emptied or missing rules.md still gets the built-in Never fabricate and rule 5; no duplicate", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, "rules.md"), "Owner rule for {{name}}.");
  const edited = loadRules(d);
  assert.match(edited, /^Owner rule for Kheira\./);
  assert.match(edited, /Never fabricate \(built in, always on\): never say a step, action, search or mission is done, found, tracked, confirmed or working unless a tool result or the fresh page in this turn shows it\./);
  assert.match(edited, /answer only from that mission's own record and live lines/);
  assert.match(edited, /Use learned skills/);
  assert.ok(!edited.includes("Least attention"));
  fs.writeFileSync(path.join(d, "rules.md"), "");
  assert.match(loadRules(d), /Never fabricate/);
  assert.match(loadRules(tmp()), /Never fabricate/);
  // the owner copied the block into rules.md: it renders once
  fs.writeFileSync(path.join(d, "rules.md"), `Own.\n${loadRules(tmp())}`);
  const copied = loadRules(d);
  assert.equal(copied.split("Never fabricate").length - 1, 1);
  assert.equal(copied.split("Use learned skills").length - 1, 1);
  assert.equal(withBuiltInRules(withBuiltInRules("x")), withBuiltInRules("x"));
});
