// B1 (card t_824855c4): shared skills folder listed first and written by skill_manage; guidance in the index.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SkillStore } from "./skills.ts";
import { skillIndex, SKILLS_GUIDANCE } from "./loader.ts";
import { rmrf, tempHome } from "./testutil.ts";

const md = (name: string, d: string) => `---\nname: ${name}\ndescription: ${d}\n---\nbody of ${name}\n`;
function put(root: string, name: string, d: string): void {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, "SKILL.md"), md(name, d));
}

test("shared folder is listed first, create writes to it, patch works on both", async () => {
  const home = tempHome();
  const shared = tempHome("trellis-shared-");
  try {
    put(path.join(home, "skills"), "own-one", "mine");
    put(shared, "zz-shared", "shared one");
    const events: unknown[] = [];
    const store = new SkillStore({ home, sharedDir: shared, append: async (e) => { events.push(...e); return []; } });
    const list = await store.list();
    assert.deepEqual(list.map((s) => s.name), ["zz-shared", "own-one"]);
    const idx = skillIndex(list);
    assert.ok(idx.indexOf("zz-shared") < idx.indexOf("own-one"), "shared listed first in the index");

    const r = await store.manage({ action: "create", name: "made-now", content: md("made-now", "new") });
    assert.ok(r.path.startsWith(shared), r.path);
    assert.ok(fs.existsSync(path.join(shared, "made-now", "SKILL.md")));
    assert.ok(!fs.existsSync(path.join(home, "skills", "made-now")));
    await assert.rejects(store.manage({ action: "create", name: "own-one", content: md("own-one", "x") }), /already exists/);

    assert.match((await store.view("zz-shared")).text, /body of zz-shared/);
    const p = await store.manage({ action: "patch", name: "own-one", old_string: "body of own-one", new_string: "changed" });
    assert.ok(p.path.startsWith(path.join(home, "skills")));
    const q = await store.manage({ action: "patch", name: "zz-shared", old_string: "body of zz-shared", new_string: "changed" });
    assert.ok(q.path.startsWith(shared));
    assert.ok(fs.existsSync(path.join(shared, ".versions.json")), "version counter lives with the shared skill");
  } finally {
    rmrf(home);
    rmrf(shared);
  }
});

test("without a shared folder behaviour is unchanged (create goes to the agent's own folder)", async () => {
  const home = tempHome();
  try {
    const store = new SkillStore({ home, append: async () => [] });
    const r = await store.manage({ action: "create", name: "a-skill", content: md("a-skill", "d") });
    assert.ok(r.path.startsWith(path.join(home, "skills")));
  } finally {
    rmrf(home);
  }
});

test("the index block carries the skill, memory and notes rules", () => {
  const idx = skillIndex([{ name: "a", description: "d" }]);
  assert.ok(idx.includes(SKILLS_GUIDANCE));
  assert.match(idx, /skill_view/);
  assert.match(idx, /skill_manage/);
  assert.match(idx, /with memory/);
  assert.match(idx, /with notes/);
  assert.equal(skillIndex([]), "");
});
