import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SKILLS_GUIDANCE, loadSkills, parseSkillText, skillIndex, skillsListRows } from "./loader.ts";
import { splitFrontmatter } from "./yaml.ts";
import { FIXTURES, homeWithFixtures, rmrf, snapshotTree, tempHome } from "./testutil.ts";

test("the two Hermes fixtures load unchanged, with their metadata", async () => {
  const home = homeWithFixtures();
  try {
    const dir = path.join(home, "skills");
    const before = snapshotTree(dir);
    assert.deepEqual(before, snapshotTree(FIXTURES), "fixture copy is byte-identical");
    const { skills, invalid } = await loadSkills(dir);
    assert.deepEqual(invalid, []);
    assert.deepEqual(skills.map((s) => s.name), ["caveman", "worktree-audit"]);
    const wa = skills.find((s) => s.name === "worktree-audit")!;
    assert.equal(wa.description, "Use when worktrees pile up. Read-only prune audit.");
    assert.equal(wa.version, "0.1.0");
    assert.equal(wa.pinned, false);
    assert.equal(wa.path, path.join(dir, "worktree-audit"));
    assert.deepEqual(wa.files, ["SKILL.md", "scripts/worktree-audit.sh"]);
    assert.equal(wa.frontmatter["license"], "MIT", "unknown keys are kept");
    assert.deepEqual((wa.frontmatter["metadata"] as any).hermes.tags, ["git", "worktree", "cleanup", "factory"]);
    const cm = skills.find((s) => s.name === "caveman")!;
    assert.equal(cm.version, "1.0.0");
    assert.deepEqual(cm.frontmatter["platforms"], ["linux", "macos", "windows"]);
    assert.equal((cm.frontmatter["metadata"] as any).hermes.source, "https://github.com/JuliusBrussee/caveman");
    // load/save round trip with no writes: parse -> head + body reproduces every byte; loading wrote nothing
    for (const s of skills) {
      const text = fs.readFileSync(path.join(s.path, "SKILL.md"), "utf8");
      const split = splitFrontmatter(text)!;
      assert.equal(split.head + split.body, text);
      const p = parseSkillText(text);
      assert.equal(p.head + p.body, text);
    }
    await loadSkills(dir);
    await skillsListRows(dir);
    assert.deepEqual(snapshotTree(dir), before, "loading never writes");
  } finally {
    rmrf(home);
  }
});

test("skill index has only name and description, sorted, byte-stable", async () => {
  const home = homeWithFixtures();
  try {
    const dir = path.join(home, "skills");
    const a = skillIndex((await loadSkills(dir)).skills);
    const b = skillIndex((await loadSkills(dir)).skills);
    assert.equal(a, b);
    assert.equal(
      a,
      "<skills>\nSkills you can load by name before a task they fit (only name and description shown here):\n" +
        "- caveman: Ultra-compressed reply mode to cut output tokens on request.\n" +
        "- worktree-audit: Use when worktrees pile up. Read-only prune audit.\n" +
        SKILLS_GUIDANCE + "\n</skills>",
    );
    assert.doesNotMatch(a, /0\.1\.0|MIT|Respond terse/, "no version, metadata or body in the index");
    // order does not depend on input order, and folded descriptions become one line
    const shuffled = skillIndex([{ name: "b", description: "two\nlines  here" }, { name: "a", description: "x" }]);
    assert.equal(shuffled, skillIndex([{ name: "a", description: "x" }, { name: "b", description: "two lines here" }]));
    assert.match(shuffled, /- a: x\n- b: two lines here\n/);
    assert.equal(skillIndex([]), "");
  } finally {
    rmrf(home);
  }
});

test("invalid skills are reported, not fatal; .archive and .backup are ignored; categories are followed", async () => {
  const home = homeWithFixtures();
  try {
    const dir = path.join(home, "skills");
    const w = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    };
    w("no-front/SKILL.md", "# just markdown\n");
    w("no-desc/SKILL.md", "---\nname: no-desc\n---\nbody\n");
    w("bad-yaml/SKILL.md", "---\nname: 'oops\n---\n");
    w("dup/SKILL.md", "---\nname: caveman\ndescription: second\n---\n");
    w(".archive/old-20260101T000000000Z/SKILL.md", "---\nname: old\ndescription: archived\n---\n");
    w(".backup/20260101T000000000Z/caveman/SKILL.md", "---\nname: caveman\ndescription: backup copy\n---\n");
    w("productivity/inner/SKILL.md", "---\nname: inner\ndescription: in a category\n---\nbody\n");
    w("not-a-skill/readme.txt", "x");
    const { skills, invalid } = await loadSkills(dir);
    assert.deepEqual(skills.map((s) => s.name), ["caveman", "inner", "worktree-audit"]);
    const reasons = Object.fromEntries(invalid.map((i) => [path.basename(i.path), i.reason]));
    assert.deepEqual(Object.keys(reasons).sort(), ["bad-yaml", "dup", "no-desc", "no-front"]);
    assert.match(reasons["no-front"]!, /no YAML frontmatter/);
    assert.match(reasons["no-desc"]!, /description/);
    assert.match(reasons["bad-yaml"]!, /unterminated/);
    assert.match(reasons["dup"]!, /duplicate/);
    const rows = await skillsListRows(dir);
    assert.deepEqual(rows.map((r) => `${r.name}:${r.state}`), ["caveman:active", "inner:active", "worktree-audit:active", "old:archived"]);
  } finally {
    rmrf(home);
  }
});

test("pinned from frontmatter or the .pinned list; enabled filters; missing dir is empty", async () => {
  const home = homeWithFixtures();
  try {
    const dir = path.join(home, "skills");
    fs.writeFileSync(path.join(dir, ".pinned"), "# pinned skills\ncaveman\n");
    fs.mkdirSync(path.join(dir, "fm-pin"));
    fs.writeFileSync(path.join(dir, "fm-pin", "SKILL.md"), "---\nname: fm-pin\ndescription: d\npinned: true\n---\n");
    fs.writeFileSync(path.join(dir, ".versions.json"), JSON.stringify({ "fm-pin": 4 }));
    const { skills } = await loadSkills(dir);
    const by = Object.fromEntries(skills.map((s) => [s.name, s]));
    assert.equal(by["caveman"]!.pinned, true);
    assert.equal(by["fm-pin"]!.pinned, true);
    assert.equal(by["fm-pin"]!.version, "4", "counter version when frontmatter has none");
    assert.equal(by["worktree-audit"]!.pinned, false);
    assert.deepEqual((await loadSkills(dir, ["worktree-audit"])).skills.map((s) => s.name), ["worktree-audit"]);
    assert.equal((await loadSkills(dir, [])).skills.length, 3, "empty enabled list = all");
    const empty = tempHome();
    try {
      assert.deepEqual(await loadSkills(path.join(empty, "skills")), { skills: [], invalid: [] });
    } finally {
      rmrf(empty);
    }
  } finally {
    rmrf(home);
  }
});
