import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SKILLS_GUIDANCE, isCandidateSkill, loadSkills, offeredToAgents, parseSkillText, skillIndex, skillsListRows } from "./loader.ts";
import { keepCandidate, recordCreated, usageFile } from "./usage.ts";
import { splitFrontmatter } from "./yaml.ts";
import { FIXTURES, TESTDATA, homeWithFixtures, rmrf, snapshotTree, tempHome } from "./testutil.ts";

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

test("R75-3: write_file may write ops/ (a learned op lands in the app-driver skill); the op is re-checked when the skill loads", async () => {
  const { SkillStore, skillTools } = await import("./skills.ts");
  const { Registry } = await import("../../tools/src/registry.ts");
  const { fakeLedger, fixedNow } = await import("./testutil.ts");
  const { SKILL_SUBDIRS } = await import("./loader.ts");
  const { loadAppOps, serializeAppOp, validateAppOp } = await import("./ops.ts");
  assert.ok((SKILL_SUBDIRS as readonly string[]).includes("ops"));
  const home = tempHome();
  try {
    const store = new SkillStore({ home, append: fakeLedger().append, now: fixedNow });
    const reg = new Registry();
    for (const t of skillTools(store)) reg.register(t);
    let n = 0;
    const call = async (args: unknown) => {
      const r = await reg.runTool("skill_manage", args, { agentId: "a", sessionId: "s", workspace: path.join(home, "ws"), toolCallId: `tc-${++n}` });
      return { text: r.content.map((c: any) => c.text).join(""), isError: r.isError === true };
    };
    const skill = "---\nname: app-driver-shop-example-test\ndescription: Driver skill for shop.example.test\napp_origins:\n  - https://shop.example.test\nread_ops: []\n---\n\n# app-driver-shop-example-test\n";
    assert.equal((await call({ action: "create", name: "app-driver-shop-example-test", content: skill })).isError, false);
    const op = { kind: "http", name: "search-items", description: "Search items (search text)", readOnly: true, auth: "pane-profile", params: { q: { type: "string" } }, request: { method: "GET", url: "/api/search", query: { q: "{{q}}" } }, checks: [] };
    const own = { isOwnOrigin: (o: string) => o === "https://shop.example.test" };
    const checked = validateAppOp(op, own);
    assert.equal(checked.ok, true);
    const text = serializeAppOp((checked as { op: Parameters<typeof serializeAppOp>[0] }).op);
    const w = await call({ action: "write_file", name: "app-driver-shop-example-test", file_path: "ops/search-items.json", content: text });
    assert.equal(w.isError, false, w.text);
    const dir = path.join(home, "skills", "app-driver-shop-example-test");
    assert.ok(fs.existsSync(path.join(dir, "ops", "search-items.json")));
    assert.deepEqual(loadAppOps(dir, own).ops.map((o) => o.name), ["search-items"]);
    // a folder that is not on the list is still refused
    assert.equal((await call({ action: "write_file", name: "app-driver-shop-example-test", file_path: "other/x.json", content: "{}" })).isError, true);
  } finally {
    rmrf(home);
  }
});

// v1.1.0 C3 (docs/78-v110-design.md 1 M5 "Format"): the reader takes both the old top-level Kheira keys and metadata.* (metadata wins).
test("an old top-level learned: true skill and a new metadata.learned skill both count as learned", async () => {
  const home = tempHome();
  try {
    const dir = path.join(home, "skills");
    fs.cpSync(path.join(TESTDATA, "format"), dir, { recursive: true });
    const before = snapshotTree(dir);
    const { skills, invalid } = await loadSkills(dir);
    assert.deepEqual(invalid, []);
    assert.deepEqual(snapshotTree(dir), before, "loading wrote nothing");
    const old = skills.find((s) => s.name === "old-learned")!;
    const neu = skills.find((s) => s.name === "new-learned")!;
    for (const s of [old, neu]) {
      assert.equal(s.frontmatter["learned"], true, `${s.name} is learned`);
      assert.equal(s.learnedStatus, "working", `${s.name} test status read`);
      assert.equal(offeredToAgents(s), true);
      assert.equal(s.frontmatter["app_kind"], "web");
      assert.deepEqual(s.frontmatter["app_origins"], ["http://maps.test:8080"]);
    }
    assert.equal(old.version, "0.1.3");
    assert.equal(neu.version, "0.1.0", "metadata.version is the skill version");
    assert.deepEqual(neu.frontmatter["read_ops"], ["list_layers", "zoom"]);
    assert.equal(neu.frontmatter["spoken_name"], "show rain");
    assert.deepEqual((neu.frontmatter["metadata"] as any).read_ops, ["list_layers", "zoom"], "metadata itself is kept as written");

    // an untested new-form learned skill is not offered (R141), exactly like the old form
    const untested = parseSkillText("---\nname: n\ndescription: d\nmetadata:\n  learned: true\n---\n\nbody\n");
    assert.equal(untested.frontmatter["learned"], true);
    assert.equal(offeredToAgents({ frontmatter: untested.frontmatter, learnedStatus: "untested" }), false);
    assert.equal(skillIndex([{ name: "n", description: "d", frontmatter: untested.frontmatter, learnedStatus: "untested" }]), "");
  } finally {
    rmrf(home);
  }
});

test("metadata wins over the same top-level key; pinned and version read from metadata", async () => {
  const p = parseSkillText("---\nname: w\ndescription: d\nversion: 1.0.0\npinned: false\nmetadata:\n  version: 2.0.0\n  pinned: true\n  hermes:\n    version: 9.9.9\n---\nb\n");
  assert.equal(p.frontmatter["version"], "2.0.0");
  assert.equal(p.frontmatter["pinned"], true);
  const home = tempHome();
  try {
    const sk = path.join(home, "skills", "w");
    fs.mkdirSync(sk, { recursive: true });
    fs.writeFileSync(path.join(sk, "SKILL.md"), "---\nname: w\ndescription: d\nversion: 1.0.0\nmetadata:\n  version: 2.0.0\n  pinned: true\n---\nb\n");
    const [s] = (await loadSkills(path.join(home, "skills"))).skills;
    assert.equal(s!.version, "2.0.0");
    assert.equal(s!.pinned, true);
  } finally {
    rmrf(home);
  }
});

test("M11b: candidate workflow skills stay offered, show (new) in skillIndex (byte-stable), and drop (new) once kept", async () => {
  const home = tempHome();
  try {
    const dir = path.join(home, "skills");
    fs.mkdirSync(path.join(dir, "march-report"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "march-report", "SKILL.md"),
      "---\nname: march-report\ndescription: Convert and send the March report.\n---\nsteps\n",
    );
    fs.mkdirSync(path.join(dir, "plain-skill"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "plain-skill", "SKILL.md"),
      "---\nname: plain-skill\ndescription: Regular active skill.\n---\nsteps\n",
    );
    const t0 = new Date("2026-12-11T04:00:00Z");
    await recordCreated(usageFile(dir), "march-report", "workflow", t0);

    // 1. Candidate via .usage.json state: "candidate"
    const loaded1 = (await loadSkills(dir)).skills;
    const cand = loaded1.find((s) => s.name === "march-report")!;
    const plain = loaded1.find((s) => s.name === "plain-skill")!;
    assert.equal(isCandidateSkill(cand), true);
    assert.equal(isCandidateSkill(plain), false);
    assert.equal(offeredToAgents(cand), true);

    const idx1 = skillIndex(loaded1);
    const idx2 = skillIndex((await loadSkills(dir)).skills);
    assert.equal(idx1, idx2, "skillIndex is byte-stable");
    assert.equal(skillIndex([plain, cand]), idx1, "skillIndex is byte-stable regardless of input order");
    assert.match(idx1, /- march-report \(new\): Convert and send the March report\./);
    assert.match(idx1, /- plain-skill: Regular active skill\./);

    // 2. Candidate via frontmatter.metadata.candidate === true or { candidate: true }
    const fmParsed = parseSkillText("---\nname: fm-cand\ndescription: Frontmatter candidate.\nmetadata:\n  candidate: true\n---\nbody\n");
    assert.equal(isCandidateSkill({ frontmatter: fmParsed.frontmatter }), true);
    assert.equal(offeredToAgents({ frontmatter: fmParsed.frontmatter }), true);
    assert.match(
      skillIndex([{ name: "fm-cand", description: "Frontmatter candidate.", frontmatter: fmParsed.frontmatter }]),
      /- fm-cand \(new\): Frontmatter candidate\./,
    );

    assert.equal(isCandidateSkill({ candidate: true }), true);
    assert.equal(isCandidateSkill({ candidate: false }), false);
    assert.equal(isCandidateSkill({}), false);
    assert.equal(offeredToAgents({ candidate: true }), true);
    assert.match(
      skillIndex([{ name: "inline-cand", description: "Inline candidate.", candidate: true }]),
      /- inline-cand \(new\): Inline candidate\./,
    );

    // 3. Once kept via keepCandidate, loadSkills no longer marks it candidate and skillIndex drops (new)
    const t1 = new Date("2026-12-11T05:00:00Z");
    assert.equal(await keepCandidate(usageFile(dir), "march-report", t1), true);
    const loadedAfter = (await loadSkills(dir)).skills;
    const kept = loadedAfter.find((s) => s.name === "march-report")!;
    assert.equal(isCandidateSkill(kept), false);
    const idxAfter = skillIndex(loadedAfter);
    assert.doesNotMatch(idxAfter, /\(new\)/);
    assert.match(idxAfter, /- march-report: Convert and send the March report\./);
  } finally {
    rmrf(home);
  }
});
