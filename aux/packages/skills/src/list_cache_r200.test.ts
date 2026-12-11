// R200 F2 (docs/ux/v112/r200-chat-speed.md section 3, card F2): SkillStore.list() reads the skills from disk once and keeps them
// until the skills folder or a SKILL.md changes (the agent asks for the list on every turn).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { SkillStore } from "./skills.ts";
import { fakeLedger, rmrf, tempHome } from "./testutil.ts";

delete process.env.TRELLIS_SHARED_SKILLS_DIR;

function writeSkill(home: string, name: string, description: string): void {
  const dir = path.join(home, "skills", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\nversion: 0.1.0\n---\n\n# ${name}\n\nBody.\n`);
}

/** Counts the SKILL.md files read from disk while `fn` runs. */
function countSkillReads(t: { mock: { method: (o: object, m: string, impl: (...a: any[]) => any) => unknown } }): { n: number } {
  const counter = { n: 0 };
  const real = fsp.readFile.bind(fsp);
  t.mock.method(fsp, "readFile", (p: unknown, ...rest: unknown[]) => {
    if (String(p).endsWith("SKILL.md")) counter.n += 1;
    return (real as (...a: unknown[]) => unknown)(p, ...rest);
  });
  return counter;
}

test("R200 F2: skills.list reads the SKILL.md files once until one changes", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  writeSkill(home, "alpha", "First skill");
  writeSkill(home, "beta", "Second skill");
  const store = new SkillStore({ home, append: fakeLedger().append, racyWindowMs: 0 });
  const reads = countSkillReads(t as never);

  const a = await store.list();
  assert.deepEqual(a.map((s) => s.name), ["alpha", "beta"]);
  const first = reads.n;
  assert.equal(first, 2, "the first list reads both SKILL.md files");

  const b = await store.list();
  assert.deepEqual(b.map((s) => s.name), ["alpha", "beta"]);
  assert.equal(reads.n, first, "a second list with nothing changed reads no SKILL.md");

  writeSkill(home, "beta", "Second skill, now longer and changed");
  const c = await store.list();
  assert.equal(c.find((s) => s.name === "beta")?.description, "Second skill, now longer and changed");
  assert.ok(reads.n > first, "a changed SKILL.md is read again");
});

test("R200 F2: a new skill folder and a removed one are seen at the next list", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  writeSkill(home, "alpha", "First skill");
  const store = new SkillStore({ home, append: fakeLedger().append, racyWindowMs: 0 });
  assert.deepEqual((await store.list()).map((s) => s.name), ["alpha"]);
  writeSkill(home, "gamma", "Third skill");
  assert.deepEqual((await store.list()).map((s) => s.name), ["alpha", "gamma"]);
  fs.rmSync(path.join(home, "skills", "alpha"), { recursive: true, force: true });
  assert.deepEqual((await store.list()).map((s) => s.name), ["gamma"]);
});

test("R200 F2: a same-size rewrite in the same clock tick is still seen (racy window, as Hermes utils/files.py)", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  writeSkill(home, "alpha", "Description AAAA");
  const store = new SkillStore({ home, append: fakeLedger().append });
  assert.equal((await store.list())[0]?.description, "Description AAAA");
  const file = path.join(home, "skills", "alpha", "SKILL.md");
  const st = fs.statSync(file);
  writeSkill(home, "alpha", "Description BBBB"); // same size
  fs.utimesSync(file, st.atime, st.mtime); // and the same mtime
  assert.equal((await store.list())[0]?.description, "Description BBBB");
});

test("R200 F2: a skill written through the store is listed at once", async (t) => {
  const home = tempHome();
  t.after(() => rmrf(home));
  writeSkill(home, "alpha", "First skill");
  const store = new SkillStore({ home, append: fakeLedger().append, racyWindowMs: 0 });
  assert.equal((await store.list()).length, 1);
  await store.manage({ action: "create", name: "delta", content: "---\nname: delta\ndescription: Made here\n---\n\n# delta\n" });
  assert.deepEqual((await store.list()).map((s) => s.name), ["alpha", "delta"]);
});
