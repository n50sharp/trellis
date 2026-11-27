// B2 (card t_e2ac88e6): skill usage counts and the curator (stale flag, exact-duplicate merge, front matter repair).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SkillStore, skillTools } from "./skills.ts";
import { runCurator, runCuratorIfDue } from "./curator.ts";
import { rmrf, tempHome } from "./testutil.ts";

const md = (name: string, d: string, body = `body of ${name}`) => `---\nname: ${name}\ndescription: ${d}\nversion: 1.0.0\n---\n${body}\n`;
function put(root: string, name: string, text: string): void {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, "SKILL.md"), text);
}
function mk(now: Date) {
  const home = tempHome();
  const shared = tempHome("trellis-shared-");
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const store = new SkillStore({ home, sharedDir: shared, now: () => now, append: async (e) => { events.push(...(e as never)); return []; } });
  return { home, shared, events, store, done: () => { rmrf(home); rmrf(shared); } };
}

test("skill_view counts uses and skills_list shows them", async () => {
  const t = mk(new Date("2026-11-27T10:00:00Z"));
  try {
    put(t.shared, "alpha", md("alpha", "first"));
    put(t.shared, "beta", md("beta", "second"));
    await t.store.view("alpha");
    await t.store.view("alpha");
    await t.store.view("alpha", "SKILL.md");
    await t.store.recordUse("beta"); // a /beta slash use
    const u = await t.store.usage();
    assert.equal(u["alpha"]!.count, 3);
    assert.equal(u["beta"]!.count, 1);
    assert.equal(u["alpha"]!.last_used, "2026-11-27T10:00:00.000Z");
    assert.ok(fs.existsSync(`${t.shared}.usage.json`), "json beside the skills folder");
    const list = skillTools(t.store).find((x) => x.name === "skills_list")!;
    const r = await list.run({} as never, {} as never);
    assert.match(r.text, /^alpha v1\.0\.0: first \[used 3x\]$/m);
    assert.match(r.text, /^beta v1\.0\.0: second \[used 1x\]$/m);
    await t.store.recordUse("nope"); // unknown: ignored, no throw
  } finally {
    t.done();
  }
});

test("curator flags stale, merges exact duplicates, fixes front matter, never deletes, audits", async () => {
  const now = new Date("2026-11-27T10:00:00Z");
  const t = mk(now);
  try {
    put(t.shared, "old-one", md("old-one", "unused"));
    put(t.shared, "fresh-one", md("fresh-one", "used lately"));
    put(t.shared, "pinned-old", md("pinned-old", "pinned").replace("version: 1.0.0", "pinned: true\nversion: 1.0.0"));
    put(t.shared, "dup-a", md("dup-a", "same", "the same steps"));
    put(t.shared, "dup-b", md("dup-b", "same too", "the same steps\n"));
    put(t.shared, "no-front", "# Deploy things\nsteps here\n");
    put(t.shared, "half-front", "---\ndescription: has no name\n---\nbody\n");
    // old SKILL.md files, 60 days ago
    const old = new Date("2026-09-20T00:00:00Z");
    for (const n of ["old-one", "pinned-old", "dup-a", "dup-b"]) fs.utimesSync(path.join(t.shared, n, "SKILL.md"), old, old);
    fs.writeFileSync(`${t.shared}.usage.json`, JSON.stringify({
      "fresh-one": { count: 4, last_used: "2026-11-20T00:00:00.000Z" },
      "dup-b": { count: 5, last_used: "2026-09-21T00:00:00.000Z" },
    }));

    const before = fs.readdirSync(t.shared).length;
    const rep = await runCurator(t.store, { now: () => now });
    const by = (k: string) => rep.actions.filter((a) => a.kind === k).map((a) => a.skill).sort();
    assert.deepEqual(by("merged"), ["dup-a"], "the less used duplicate is archived, the used one kept");
    assert.deepEqual(by("fixed"), ["half-front", "no-front"]);
    assert.ok(by("stale").includes("old-one"));
    assert.ok(!by("stale").includes("fresh-one"));
    assert.ok(!by("stale").includes("pinned-old"), "pinned never flagged");
    assert.ok(by("stale").includes("dup-b"), "the kept duplicate was last used more than 30 days ago");

    const names = (await t.store.list()).map((s) => s.name);
    assert.ok(names.includes("no-front") && names.includes("half-front"), "repaired skills load now");
    assert.ok(!names.includes("dup-a"));
    assert.ok(fs.existsSync(path.join(t.shared, ".archive")), "archived, not deleted");
    assert.ok(fs.readdirSync(path.join(t.shared, ".archive")).some((d) => d.startsWith("dup-a")));
    const oldTxt = fs.readFileSync(path.join(t.shared, "old-one", "SKILL.md"), "utf8");
    assert.match(oldTxt, /^---\nstale: true\nname: old-one/);
    assert.equal((await t.store.list()).find((s) => s.name === "old-one")!.frontmatter["stale"], true);
    assert.ok(fs.readdirSync(t.shared).length >= before, "nothing was deleted");
    assert.ok(t.events.filter((e) => e.kind === "skill_write").length >= 4, "every change is a skill_write event");

    // used again -> the flag clears
    await t.store.recordUse("old-one");
    const rep2 = await runCurator(t.store, { now: () => new Date(now.getTime() + 1000) });
    assert.deepEqual(rep2.actions.filter((a) => a.kind === "unstale").map((a) => a.skill), ["old-one"]);
    assert.doesNotMatch(fs.readFileSync(path.join(t.shared, "old-one", "SKILL.md"), "utf8"), /stale:/);
  } finally {
    t.done();
  }
});

test("runCuratorIfDue runs once a day", async () => {
  const now = new Date("2026-11-27T10:00:00Z");
  const t = mk(now);
  try {
    put(t.shared, "a", md("a", "x"));
    assert.ok(await runCuratorIfDue(t.store, { now: () => now }));
    assert.equal(await runCuratorIfDue(t.store, { now: () => new Date(now.getTime() + 3_600_000) }), null);
    assert.ok(await runCuratorIfDue(t.store, { now: () => new Date(now.getTime() + 25 * 3_600_000) }));
  } finally {
    t.done();
  }
});
