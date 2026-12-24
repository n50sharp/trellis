// validateSkill, the front-matter migration (toSpecForm,
// SkillStore.migrateFormat) and the metadata.version bump. MEMEVAL m5_spec_ok over the starter skills.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KHEIRA_KEYS, SpecFormError, liftMetadata, specOk, toSpecForm, validateSkill } from "./spec.ts";
import { learnedTestStatus, loadSkills, parseSkillText } from "./loader.ts";
import { SkillStore, bumpVersionText } from "./skills.ts";
import { parseYaml, splitFrontmatter } from "./yaml.ts";
import { FIXTURES, TESTDATA, fakeLedger, fixedNow, rmrf, tempHome } from "./testutil.ts";

const FORMAT = path.join(TESTDATA, "format");
const read = (p: string) => fs.readFileSync(p, "utf8");
const md = (name: string, fm: string, body = "\n# Body\n") => `---\nname: ${name}\ndescription: Does a thing.\n${fm}---\n${body}`;
const errors = (ps: ReturnType<typeof validateSkill>) => ps.filter((p) => p.level === "error").map((p) => p.field);

test("validateSkill flags a name that differs from the folder and a description over 1024 characters", () => {
  const good = md("deploy-check", "metadata:\n  version: 1.0.0\n");
  assert.deepEqual(validateSkill({ text: good, folder: "deploy-check" }), []);
  assert.equal(specOk(validateSkill({ text: good, folder: "deploy-check" })), true);

  const other = validateSkill({ text: good, folder: "deploy-checks" });
  assert.deepEqual(errors(other), ["name"]);
  assert.match(other[0]!.message, /folder/);
  assert.equal(specOk(other), false);

  const long = `---\nname: long-one\ndescription: "${"x".repeat(1025)}"\n---\n\nbody\n`;
  const p = validateSkill({ text: long, path: "/skills/long-one" });
  assert.deepEqual(errors(p), ["description"]);
  assert.match(p[0]!.message, /1024/);
  // exactly 1024 is fine
  assert.deepEqual(validateSkill({ text: long.replace("x".repeat(1025), "x".repeat(1024)), folder: "long-one" }), []);
});

test("validateSkill: name rules, old top-level Kheira keys, deep references, and a long SKILL.md as a warning only", () => {
  assert.deepEqual(errors(validateSkill({ text: md("Bad_Name", ""), folder: "Bad_Name" })), ["name"]);
  assert.deepEqual(errors(validateSkill({ text: md("a".repeat(65), ""), folder: "a".repeat(65) })), ["name"]);
  assert.deepEqual(errors(validateSkill({ text: md("-lead", ""), folder: "-lead" })), ["name"]);
  assert.deepEqual(errors(validateSkill({ text: md("two--dash", ""), folder: "two--dash" })), ["name"]);
  assert.deepEqual(errors(validateSkill({ text: "---\nname: x\ndescription: \"\"\n---\nb\n", folder: "x" })), ["description"]);
  assert.deepEqual(errors(validateSkill({ text: "no front matter\n", folder: "x" })), ["frontmatter"]);

  const old = validateSkill({ text: read(path.join(FORMAT, "old-learned", "SKILL.md")), folder: "old-learned" });
  assert.deepEqual(errors(old).sort(), ["app_kind", "app_name", "app_origins", "learned", "read_ops", "spoken_name", "version"]);
  assert.match(old[0]!.message, /metadata/);
  assert.deepEqual(validateSkill({ text: read(path.join(FORMAT, "new-learned", "SKILL.md")), folder: "new-learned" }), []);

  // an unknown key that is not Kheira's (a Hermes `author`) is a warning, not an error
  const authored = validateSkill({ text: md("authored", "author: Someone\n"), folder: "authored" });
  assert.deepEqual(authored.map((p) => [p.level, p.field]), [["warning", "author"]]);
  assert.equal(specOk(authored), true);

  const deep = validateSkill({ text: md("deep", "", "\nSee [the guide](references/api/v2/guide.md) and [ok](references/guide.md).\n"), folder: "deep" });
  assert.deepEqual(errors(deep), ["references"]);
  assert.match(deep[0]!.message, /references\/api\/v2\/guide\.md/);

  const lines = Array.from({ length: 520 }, (_, i) => `line ${i}`).join("\n");
  const big = validateSkill({ text: md("big", "", `\n${lines}\n`), folder: "big" });
  assert.deepEqual(big.map((p) => [p.level, p.field]), [["warning", "lines"]]);
  assert.equal(specOk(big), true);
});

test("validateSkill: a name Windows keeps for itself is an error", () => {
  for (const name of ["con", "aux", "com1"]) {
    const problems = validateSkill({ text: md(name, ""), folder: name });
    assert.deepEqual(problems, [{ level: "error", field: "name", message: `"${name}" cannot be used as a name: Windows keeps it for itself. Choose another.` }]);
    assert.equal(specOk(problems), false);
  }
  assert.deepEqual(validateSkill({ text: md("console", ""), folder: "console" }), []);
});

test("toSpecForm moves Kheira keys under metadata; the body bytes and the Test run line stay; a second run changes nothing", () => {
  const text = read(path.join(FORMAT, "old-learned", "SKILL.md"));
  const out = toSpecForm(text);
  assert.deepEqual(out.moved, ["version", "learned", "app_name", "spoken_name", "app_origins", "app_kind", "read_ops"]);
  const a = splitFrontmatter(text)!;
  const b = splitFrontmatter(out.text)!;
  assert.equal(b.body, a.body, "body byte-identical");
  assert.equal(learnedTestStatus(b.body), "working");
  const fm = parseYaml(b.yaml);
  assert.deepEqual(Object.keys(fm), ["name", "description", "metadata"]);
  assert.deepEqual(fm["metadata"], {
    version: "0.1.3",
    learned: true,
    app_name: "Maps",
    spoken_name: "show clouds",
    app_origins: ["http://maps.test:8080"],
    app_kind: "web",
    read_ops: ["list_layers"],
  });
  // the reader sees the same skill before and after
  assert.deepEqual(parseSkillText(out.text).frontmatter["read_ops"], parseSkillText(text).frontmatter["read_ops"]);
  assert.deepEqual(validateSkill({ text: out.text, folder: "old-learned" }), []);
  const again = toSpecForm(out.text);
  assert.equal(again.text, out.text);
  assert.deepEqual(again.moved, []);
});

test("a Hermes skill with nested metadata: toSpecForm keeps metadata.hermes and adds Kheira keys beside it", () => {
  const text = read(path.join(FIXTURES, "caveman", "SKILL.md"));
  const before = parseYaml(splitFrontmatter(text)!.yaml);
  const out = toSpecForm(text);
  assert.deepEqual(out.moved, ["version", "platforms"]);
  const fm = parseYaml(splitFrontmatter(out.text)!.yaml);
  const meta = fm["metadata"] as Record<string, unknown>;
  assert.deepEqual(meta["hermes"], (before["metadata"] as Record<string, unknown>)["hermes"], "Hermes metadata unchanged");
  assert.equal(meta["version"], "1.0.0");
  assert.deepEqual(meta["platforms"], ["linux", "macos", "windows"]);
  assert.equal(fm["author"], "Julius Brussee (ported)", "other keys stay where they are");
  assert.equal(splitFrontmatter(out.text)!.body, splitFrontmatter(text)!.body);
  assert.deepEqual(liftMetadata(fm), { ...liftMetadata(before), metadata: meta });
});

test("toSpecForm: metadata wins over a duplicate top-level key; block scalars and lists move intact; inline metadata is refused", () => {
  const dup = md("dup", "pinned: false\nmetadata:\n  pinned: true\n");
  const d = toSpecForm(dup);
  assert.deepEqual(d.moved, ["pinned"]);
  assert.deepEqual(parseYaml(splitFrontmatter(d.text)!.yaml)["metadata"], { pinned: true });
  assert.equal(liftMetadata(parseYaml(splitFrontmatter(dup)!.yaml))["pinned"], true, "reader: metadata wins");

  const block = md("blk", "app_origins:\n- \"http://a.test\"\n- \"http://b.test\"\nspoken_name: >\n  show the\n  cloud layer\n# a comment\nlicense: MIT\n");
  const bo = toSpecForm(block);
  const fm = parseYaml(splitFrontmatter(bo.text)!.yaml);
  assert.deepEqual(fm["metadata"], { app_origins: ["http://a.test", "http://b.test"], spoken_name: "show the cloud layer\n" });
  assert.equal(fm["license"], "MIT");

  assert.throws(() => toSpecForm(md("flow", "version: 1.0.0\nmetadata: {hermes: {tags: [a]}}\n")), SpecFormError);
  assert.throws(() => toSpecForm("no front matter"), SpecFormError);
  for (const k of ["learned", "pinned", "version", "explore_method", "spoken_name", "read_ops", "platforms", "app_origins"]) assert.ok(KHEIRA_KEYS.includes(k), k);
  assert.ok(!KHEIRA_KEYS.includes("stale"), "stale leaves the file in card C5, not here");
});

test("bumpVersionText bumps metadata.version when there is no top-level version", () => {
  const t = md("v", "metadata:\n  hermes:\n    version: 9.9.9\n  version: \"0.1.4\" # kept\n");
  const b = bumpVersionText(t)!;
  assert.equal(b.version, "0.1.5");
  assert.equal((parseYaml(splitFrontmatter(b.text)!.yaml)["metadata"] as any).version, "0.1.5");
  assert.equal((parseYaml(splitFrontmatter(b.text)!.yaml)["metadata"] as any).hermes.version, "9.9.9", "a deeper version is not touched");
  assert.match(b.text, /^ {2}version: "0\.1\.5" # kept$/m);
  // the old top-level form still bumps as before
  assert.equal(bumpVersionText(md("v", "version: 1.2.3\n"))!.version, "1.2.4");
  assert.equal(bumpVersionText(md("v", "metadata:\n  hermes:\n    version: 1.0.0\n")), null);
});

test("SkillStore.migrateFormat: backup first, one skill_write event, body and R141 status kept, then nothing to do", async () => {
  const home = tempHome();
  try {
    const dir = path.join(home, "skills");
    fs.cpSync(FORMAT, dir, { recursive: true });
    const ledger = fakeLedger();
    const store = new SkillStore({ home, append: ledger.append, now: fixedNow });
    const p = path.join(dir, "old-learned", "SKILL.md");
    const before = read(p);
    const pre = (await loadSkills(dir)).skills.find((s) => s.name === "old-learned")!;
    assert.equal(pre.learnedStatus, "working");

    const r = (await store.migrateFormat("old-learned"))!;
    assert.ok(r, "migrated");
    assert.equal(r.op, "patch");
    assert.equal(r.version, "0.1.3", "the version does not change");
    assert.equal(ledger.events.length, 1);
    assert.equal(ledger.events[0]!.kind, "skill_write");
    assert.deepEqual(Object.keys(ledger.events[0]!.payload as object).sort(), ["diff_ref", "op", "skill", "version"]);
    assert.ok(r.backup && fs.existsSync(path.join(r.backup, "SKILL.md")), "backup made");
    assert.equal(read(path.join(r.backup!, "SKILL.md")), before, "the backup holds the old file");

    const after = read(p);
    assert.equal(splitFrontmatter(after)!.body, splitFrontmatter(before)!.body);
    const post = (await loadSkills(dir)).skills.find((s) => s.name === "old-learned")!;
    assert.equal(post.learnedStatus, "working", "R141 status kept");
    assert.equal(post.version, "0.1.3");
    assert.deepEqual(post.frontmatter["app_origins"], pre.frontmatter["app_origins"]);

    assert.equal(await store.migrateFormat("old-learned"), null, "already in the new form");
    assert.equal(await store.migrateFormat("new-learned"), null);
    assert.equal(ledger.events.length, 1, "no event when nothing changes");
  } finally {
    rmrf(home);
  }
});

test("MEMEVAL m5_spec_ok over the starter skills, before and after the migration", async () => {
  const starter = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../skills/starter");
  if (!fs.existsSync(starter)) return void console.log("MEMEVAL m5_spec_ok=skipped (no skills/starter)");
  const home = tempHome();
  try {
    const dir = path.join(home, "skills");
    fs.cpSync(starter, dir, { recursive: true });
    const names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, "SKILL.md"))).map((e) => e.name);
    const okCount = () => names.filter((n) => specOk(validateSkill({ text: read(path.join(dir, n, "SKILL.md")), folder: n }))).length;
    const before = okCount();
    const ledger = fakeLedger();
    const store = new SkillStore({ home, append: ledger.append, now: fixedNow });
    const bodies = new Map(names.map((n) => [n, splitFrontmatter(read(path.join(dir, n, "SKILL.md")))!.body]));
    for (const n of names) await store.migrateFormat(n);
    const after = okCount();
    console.log(`MEMEVAL m5_spec_ok=${before}/${after} starter_total=${names.length}`);
    assert.equal(after, names.length, "every starter skill passes validateSkill after the migration");
    for (const n of names) assert.equal(splitFrontmatter(read(path.join(dir, n, "SKILL.md")))!.body, bodies.get(n), `${n} body kept`);
  } finally {
    rmrf(home);
  }
});

test("create with specForm writes the Agent Skills form; a later patch bumps metadata.version", async () => {
  const home = tempHome();
  try {
    const ledger = fakeLedger();
    const store = new SkillStore({ home, append: ledger.append, now: fixedNow, specForm: true });
    const content = "---\nname: deploy-check\ndescription: Checklist before a deploy.\nversion: 0.1.0\npinned: true\n---\n\n# Deploy check\n\n1. Run the tests.\n";
    const c = await store.manage({ action: "create", name: "deploy-check", content });
    assert.equal(c.version, "0.1.0");
    const p = path.join(home, "skills", "deploy-check", "SKILL.md");
    const text = read(p);
    assert.deepEqual(validateSkill({ text, folder: "deploy-check" }), []);
    assert.equal(splitFrontmatter(text)!.body, splitFrontmatter(content)!.body);
    const [s] = (await loadSkills(path.join(home, "skills"))).skills;
    assert.equal(s!.pinned, true);
    const pr = await store.manage({ action: "patch", name: "deploy-check", old_string: "1. Run the tests.", new_string: "1. Run all the tests." });
    assert.equal(pr.version, "0.1.1");
    assert.match(read(p), /^ {2}version: 0\.1\.1$/m);
  } finally {
    rmrf(home);
  }
});
