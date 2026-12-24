import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_RULES_TEXT, applyNamePrefix, ensureRulesFile, loadRules, readAgentName, resolveRulesStateDir, withBuiltInRules } from "./default_rules.ts";

// The owner's default rules (rules.md): the current text, and the upgrade of every text shipped before it.
const RULE_5 = `5. Use learned skills: before you work a page or app step, check the learned skills of that app (the skill list or skill tool you have) and use a working skill that fits the step. If none fits, do the step yourself. Always say in the chat which skill you used, or that none fit.`;

const NEW_DEFAULT = `Rules for every reply:
1. Least attention, most value: do the work and check it.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. Technical detail only when the owner asks for it.
${RULE_5}
`;

// The four texts older builds wrote to rules.md, as literals (they must not move with DEFAULT_RULES_TEXT)
const R31_OLD_DEFAULT = `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "{{name}}: ".
`;
const RYZEN_OLD_DEFAULT = `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "{{name}}: ".
`;
const FOUR_OLD_DEFAULT = `Rules for every reply:
1. Least attention, most value: do the work, check it, and report only the result.
2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. Never say an action is done unless a step in this turn ran and the fresh screen shows the result.
3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or "Nothing needed from you." Technical detail only when the owner asks for it.
4. Start every reply with your name: "{{name}}: " (once only; never address the owner by name at the start).
`;
const FIVE_OLD_DEFAULT = `${FOUR_OLD_DEFAULT}${RULE_5}\n`;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));

test("default text is exactly the current rules: no name rule, no fixed closing line, the number 5 kept", () => {
  assert.equal(DEFAULT_RULES_TEXT, NEW_DEFAULT);
  const nums = DEFAULT_RULES_TEXT.split("\n").filter((l) => /^\d\. /.test(l)).map((l) => l[0]);
  assert.deepEqual(nums, ["1", "2", "3", "5"]);
  assert.doesNotMatch(DEFAULT_RULES_TEXT, /Nothing needed from you|Start every reply with your name|\{\{name\}\}|report only the result/);
});

test("R160: rule 5 makes every agent check the app's learned skills before a page or app step, use a working one that fits, and say which", () => {
  const five = DEFAULT_RULES_TEXT.split("\n").find((l) => l.startsWith("5. "))!;
  assert.match(five, /^5\. Use learned skills: before you work a page or app step, check the learned skills of that app/);
  assert.match(five, /use a working skill that fits the step/);
  assert.match(five, /If none fits, do the step yourself/);
  assert.match(five, /Always say in the chat which skill you used, or that none fit\./);
  assert.match(loadRules(tmp()), /5\. Use learned skills/);
});

test("R160: a rules.md that still holds exactly the old four rules gets rule 5; an edited one is never touched", () => {
  const d = tmp();
  const f = path.join(d, "rules.md");
  fs.writeFileSync(f, FOUR_OLD_DEFAULT);
  assert.match(loadRules(d), /5\. Use learned skills/, "read as the current default at once");
  ensureRulesFile(d);
  assert.equal(fs.readFileSync(f, "utf8"), NEW_DEFAULT, "and the file is upgraded");
  // the owner's edit of the four rules (a word changed) stays as it is
  fs.writeFileSync(f, FOUR_OLD_DEFAULT.replace("Least attention", "Least noise"));
  ensureRulesFile(d);
  assert.match(loadRules(d), /^Rules for every reply:\n1\. Least noise/, "the owner text stays first");
  assert.match(loadRules(d), /Use learned skills/, "R169: the built-in rule 5 is still added after it");
  assert.doesNotMatch(fs.readFileSync(f, "utf8"), /Use learned skills/, "and the file is not touched");
  assert.match(fs.readFileSync(f, "utf8"), /Least noise/);
});

test("no Welcome name: Kheira", () => {
  const d = tmp();
  assert.equal(readAgentName(d), "Kheira");
  fs.writeFileSync(path.join(d, "rules.md"), 'Start every reply with your name: "{{name}}: ".');
  assert.match(loadRules(d), /Start every reply with your name: "Kheira: "/);
});

test("Welcome name fills the placeholder of an owner's rules.md; a later name change updates it without touching rules.md", () => {
  const d = tmp();
  const f = path.join(d, "rules.md");
  const own = 'My rule: sign as "{{name}}: ".\n';
  fs.writeFileSync(f, own);
  ensureRulesFile(d);
  fs.writeFileSync(path.join(d, "welcome.json"), JSON.stringify({ name: "Ada" }));
  assert.match(loadRules(d), /"Ada: "/);
  assert.equal(fs.readFileSync(f, "utf8"), own);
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

test("R47: strips leading owner address and repeated agent prefix", () => {
  assert.equal(applyNamePrefix("ngom: hi", "Overlord"), "Overlord: hi");
  assert.equal(applyNamePrefix("Cheng, done", "Overlord"), "Overlord: done");
  assert.equal(applyNamePrefix("Overlord: ngom: I can't do that", "Overlord"), "Overlord: I can't do that");
  assert.equal(applyNamePrefix("Overlord: Overlord: x", "Overlord"), "Overlord: x");
  assert.equal(applyNamePrefix("overlord: cheng, ok", "Overlord"), "Overlord: ok");
  assert.equal(applyNamePrefix("alice: check this", "Overlord", "human:alice@example.ts.net"), "Overlord: check this");
  assert.equal(applyNamePrefix("Cheng is away", "Overlord"), "Overlord: Cheng is away");
  assert.equal(applyNamePrefix("Normal reply.", "Overlord"), "Overlord: Normal reply.");
});

for (const [label, lf] of [
  ["R31 text (rule 2 without its last sentence)", R31_OLD_DEFAULT],
  ["Ryzen's text (rule 4 without once only)", RYZEN_OLD_DEFAULT],
  ["four rules (rule 4 once only)", FOUR_OLD_DEFAULT],
  ["four rules plus rule 5", FIVE_OLD_DEFAULT],
] as const) {
  for (const [eol, old] of [["LF", lf], ["CRLF", lf.replace(/\n/g, "\r\n")]] as const) {
    test(`R169: an unedited ${label}, ${eol}, is read as the current rules at once`, () => {
      const d = tmp();
      fs.writeFileSync(path.join(d, "rules.md"), old);
      const read = loadRules(d);
      assert.ok(read.startsWith(NEW_DEFAULT), read.slice(0, 400));
      assert.equal(read, loadRules(tmp()), "the same as a missing rules.md");
    });
    test(`R169: an unedited ${label}, ${eol}, is upgraded on disk to the current rules`, () => {
      const d = tmp();
      const f = path.join(d, "rules.md");
      fs.writeFileSync(f, old);
      ensureRulesFile(d);
      assert.equal(fs.readFileSync(f, "utf8"), NEW_DEFAULT);
    });
  }
}

test("R169: an owner-edited copy of the last shipped default is never touched", () => {
  for (const edited of [FIVE_OLD_DEFAULT.replace("Least attention", "Least noise"), FIVE_OLD_DEFAULT.replace("Least attention", "Least noise").replace(/\n/g, "\r\n")]) {
    const d = tmp();
    const f = path.join(d, "rules.md");
    fs.writeFileSync(f, edited);
    ensureRulesFile(d);
    assert.match(loadRules(d), /^Rules for every reply:\r?\n1\. Least noise/);
    assert.deepEqual(fs.readFileSync(f), Buffer.from(edited, "utf8"));
  }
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

// md0-b (docs/v1.3.2/md0-own-model.md): asked which model it is, the agent answers from the "You are running on" line
// (md0-a, session_store.ts withModelLine) and never opens a page or runs a tool for it.
test("md0-b: the answer-from-the-model-line rule is built in, once, and sits beside the model line in a session prompt", () => {
  const RULE = /if you are asked which model you are on, answer from the "You are running on" line[^\n]*never open a page or run a tool to find it out/i;
  for (const text of ["x", "", "Owner rule for {{name}}.", DEFAULT_RULES_TEXT]) {
    assert.match(withBuiltInRules(text), RULE);
    assert.equal(withBuiltInRules(text).split("Your own model").length - 1, 1);
  }
  // an owner who copied the built-in block into rules.md still gets it once
  assert.equal(withBuiltInRules(withBuiltInRules("x")).split("Your own model").length - 1, 1);
  const d = tmp();
  fs.writeFileSync(path.join(d, "rules.md"), "Owner rule.");
  assert.match(loadRules(d), RULE);
  // a prompt built with the model line (as session_store withModelLine does) carries both the rule and the line
  const prompt = `${withBuiltInRules("Own.")}\n\nYou are running on claude-test.`;
  assert.match(prompt, RULE);
  assert.match(prompt, /You are running on claude-test\.$/);
});

test("ax6: linux default state folder: the new one, or the old one while the new one holds no file", () => {
  const now = "/var/lib/trellis/auxiliary/state";
  const old = "/var/lib/trellis/aux/state";
  const cases: [what: string, there: string[], filled: string[], want: string][] = [
    ["nothing on disk", [], [], now],
    ["only the old one", [old], [old], old],
    ["the new one is empty", [now, old], [old], old],
    ["the new one holds a file", [now, old], [now, old], now],
  ];
  for (const [what, there, filled, want] of cases) {
    const disk = { exists: (p: string) => there.includes(p), holdsFile: (d: string) => filled.includes(d) };
    assert.equal(resolveRulesStateDir(undefined, { env: {}, platform: "linux", ...disk }), want, what);
  }
  const full = { exists: () => true, holdsFile: () => true };
  const mine = { platform: "linux" as const, env: { TRELLIS_AUX_STATE: "/from/env" }, ...full };
  assert.equal(resolveRulesStateDir("/from/arg", mine), "/from/arg", "the argument wins");
  assert.equal(resolveRulesStateDir(undefined, mine), "/from/env", "then the variable");
});

test("ax6: win32 default state folder, on a real disk: the new one, or the old one while the new one holds no file", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ax6-"));
  try {
    const now = path.join(tmp, "Trellis", "auxstate");
    const old = path.join(tmp, "Trellis", "aux", "state");
    const got = () => resolveRulesStateDir(undefined, { env: { ProgramData: tmp }, platform: "win32" });
    assert.equal(got(), now, "nothing on disk");
    fs.mkdirSync(old, { recursive: true });
    assert.equal(got(), old, "only the old one");
    fs.mkdirSync(path.join(now, "sub"), { recursive: true });
    assert.equal(got(), old, "the new one has only an empty folder in it");
    fs.writeFileSync(path.join(now, "sub", "x"), "x");
    assert.equal(got(), now, "the new one has a file in a folder");
    const none = { exists: () => false, holdsFile: () => false };
    assert.equal(resolveRulesStateDir(undefined, { env: {}, platform: "win32", ...none }), path.join("C:\\ProgramData", "Trellis", "auxstate"), "no ProgramData variable");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
