import { test } from "node:test";
import assert from "node:assert/strict";
import { Registry, crossToolsetMentions } from "@trellis/tools";
import * as pkg from "./index.ts";
import { rmrf, tempHome } from "./testutil.ts";

test("package exports the library surface T033 and T034 use", () => {
  assert.equal(pkg.PACKAGE, "@trellis/skills");
  for (const name of ["loadSkills", "skillIndex", "skillsListRows", "SkillStore", "skillTools", "slashSkill", "Notes", "scanText", "createAgentFiles", "parseYaml"]) {
    assert.equal(typeof (pkg as any)[name], "function", name);
  }
});

test("createAgentFiles: four tools that register cleanly", async () => {
  const home = tempHome();
  try {
    const f = pkg.createAgentFiles({ home, append: async () => {}, budgets: { memory_chars: 100 } });
    assert.deepEqual(f.tools.map((t) => t.name), ["skills_list", "skill_view", "skill_manage", "notes"]);
    const reg = new Registry();
    for (const t of f.tools) reg.register(t);
    assert.deepEqual(crossToolsetMentions(f.tools), []);
    assert.equal(f.notes.limit("memory"), 100);
    assert.equal(f.skills.dir.startsWith(home), true);
    assert.deepEqual(await f.skills.list(), []);
  } finally {
    rmrf(home);
  }
});
