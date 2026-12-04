// D102: the check-up's starter skill text agrees with the tool it explains.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { appLearnTools } from "./app_learn.ts";
import { CHECKUP_SKILL_NAME, CHECKUP_SKILL_TEXT } from "./skill_checkup.ts";

test("D102: the starter skill has the starter shape and keeps the check-up's promises", () => {
  assert.match(CHECKUP_SKILL_TEXT, /^---\nname: check-my-skills\ndescription: .+\nversion: 1\n---\n# Check my skills/);
  assert.equal(CHECKUP_SKILL_NAME, "check-my-skills");
  const tool = appLearnTools(() => undefined)[0]!.description;
  for (const phrase of ["check my skills", "tidy my skills", "never deletes"]) {
    assert.match(tool, new RegExp(phrase, "i"));
    if (phrase !== "never deletes") assert.match(CHECKUP_SKILL_TEXT, new RegExp(phrase, "i"));
  }
  assert.match(CHECKUP_SKILL_TEXT, /action: "checkup"/);
  assert.match(CHECKUP_SKILL_TEXT, /Never delete a skill yourself/);
  assert.ok(!/pane_snapshot|steps_version|origin/i.test(CHECKUP_SKILL_TEXT), "plain words only");
});

test("D102: the starter list ships the check-up skill, and its file is the text the tool's words are tested against", () => {
  const starter = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../skills/starter");
  const names = fs.readdirSync(starter, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(starter, e.name, "SKILL.md"))).map((e) => e.name);
  assert.ok(names.includes(CHECKUP_SKILL_NAME), `starter skills: ${names.join(", ")}`);
  assert.equal(fs.readFileSync(path.join(starter, CHECKUP_SKILL_NAME, "SKILL.md"), "utf8"), CHECKUP_SKILL_TEXT, "the shipped file is a copy of CHECKUP_SKILL_TEXT");
});
