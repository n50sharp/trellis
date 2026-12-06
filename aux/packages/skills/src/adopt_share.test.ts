// R134 SHARE-2 (docs/design/2026-12-06-r134-use-source-code.md 1.4, 1.7): what the adopter needs to install shared
// skills. Failure cases follow Hermes tests/tools/test_skills_sync.py (TestUpdateBackupRecovery) and
// test_skills_hub_lock_file.py.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSkillAdopter, type SkillAdopterDeps } from "./adopt.ts";
import { fakeLedger, rmrf, snapshotTree, tempHome } from "./testutil.ts";

const md = (name: string, body: string, version = "1"): string => `---\nname: ${name}\ndescription: A shared skill\n${version ? `version: ${version}\n` : ""}---\n${body}\n`;
const item = (name: string, body: string, extra: { path: string; content: string }[] = [], version = "1") => ({ name, files: [{ path: "SKILL.md", content: md(name, body, version) }, ...extra] });

function setup(t: TestContext, o: Partial<SkillAdopterDeps> = {}) {
  const home = tempHome();
  t.after(() => rmrf(home));
  const dir = path.join(home, "skills");
  fs.mkdirSync(dir);
  const ledger = fakeLedger();
  const make = (more: Partial<SkillAdopterDeps> = {}) => createSkillAdopter({ skills: dir, runGate: async () => ({ ok: true }), append: ledger.append, ...o, ...more });
  const read = (rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
  const exists = (rel: string): boolean => fs.existsSync(path.join(dir, rel));
  const put = (rel: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  return { home, dir, ledger, make, read, exists, put };
}

test("replace installs the same or a lower version when the content differs, and only then", async (t) => {
  const { make, read, ledger } = setup(t, { replace: true });
  const adopt = make();
  await adopt(item("shared", "first", [], "2"));
  assert.deepEqual((await adopt(item("shared", "second", [], "2"))).adopted, ["shared"]);
  assert.deepEqual((await adopt(item("shared", "third", [], "1"))).adopted, ["shared"]);
  assert.match(read("shared/SKILL.md"), /third/);
  const n = ledger.events.length;
  const same = await adopt(item("shared", "third", [], "1"));
  assert.deepEqual(same.adopted, []);
  assert.equal(same.skipped.length, 1);
  assert.equal(ledger.events.length, n);
});

test("mirror makes the named folders match the package; other files stay", async (t) => {
  const { make, exists, put } = setup(t, { replace: true, mirror: ["ops"] });
  const adopt = make();
  await adopt(item("driver", "v1", [{ path: "ops/list.json", content: "{}" }, { path: "ops/status.json", content: "{}" }]));
  put("driver/references/steps-v1.json", "{}");
  put("driver/notes.md", "mine");
  assert.deepEqual((await adopt(item("driver", "v2", [{ path: "ops/list.json", content: "{}" }], "2"))).adopted, ["driver"]);
  assert.deepEqual([exists("driver/ops/list.json"), exists("driver/ops/status.json"), exists("driver/references/steps-v1.json"), exists("driver/notes.md")], [true, false, true, true]);
});

test("actor names who wrote in the ledger", async (t) => {
  const { make, ledger } = setup(t, { actor: "fleet:share" });
  await make()(item("shared", "body"));
  const ev = ledger.events[0] as unknown as { actor: string; payload: Record<string, unknown> };
  assert.deepEqual([ev.actor, ev.payload["actor"]], ["fleet:share", "fleet:share"]);
});

test("absolute and .. file paths are refused and nothing is written", async (t) => {
  const { home, make, ledger } = setup(t, { replace: true });
  const outside = path.join(home, "outside.txt");
  for (const bad of [outside, "../outside.txt", "references/../../../outside.txt", "..\\outside.txt"]) {
    const res = await make()(item("escape", "body", [{ path: bad, content: "x" }]));
    assert.deepEqual(res.adopted, [], bad);
    assert.equal(res.skipped.length, 1, bad);
  }
  assert.deepEqual(snapshotTree(home), {});
  assert.equal(ledger.events.length, 0);
});

test("concurrent installs on one skills folder all survive", async (t) => {
  const { make, read, exists } = setup(t);
  const names = Array.from({ length: 20 }, (_, i) => `skill-${i}`);
  const two = [make(), make()];
  // no frontmatter version: every install rewrites the one shared counter file
  const done = await Promise.all(names.map((n, i) => two[i % 2]!(item(n, "body", [], ""))));
  assert.deepEqual(done.flatMap((r) => r.adopted).sort(), [...names].sort());
  assert.deepEqual(Object.keys(JSON.parse(read(".versions.json"))).sort(), [...names].sort());
  assert.ok(names.every((n) => exists(`${n}/SKILL.md`)));
});

test("a write that fails midway restores the previous folder, even with a stale backup around", async (t) => {
  const { dir, make, read, exists, put } = setup(t, { replace: true, mirror: ["ops"] });
  const adopt = make();
  await adopt(item("shared", "original", [{ path: "ops/list.json", content: "{}" }]));
  put(".adopt-bak/shared/SKILL.md", md("shared", "stale backup"));
  const before = snapshotTree(path.join(dir, "shared"));
  // "references/a" is written as a file, so "references/a/b.json" cannot be
  const broken = [{ path: "references/a", content: "file" }, { path: "references/a/b.json", content: "{}" }];
  const attempt = (name: string) =>
    adopt(item(name, "half", broken, "2")).then(
      (r) => assert.deepEqual(r.adopted, []),
      () => {},
    );
  await attempt("shared");
  assert.deepEqual(snapshotTree(path.join(dir, "shared")), before);
  assert.ok(!exists(".adopt-bak/shared"));

  await attempt("fresh");
  assert.ok(!exists("fresh"), "a new skill leaves nothing half written");

  assert.deepEqual((await adopt(item("shared", "next", [], "3"))).adopted, ["shared"]);
  assert.match(read("shared/SKILL.md"), /next/);
});

test("a backup left by a crash is restored before the next install of that name", async (t) => {
  const { make, read, exists, put } = setup(t);
  put(".adopt-bak/shared/SKILL.md", md("shared", "survivor", "2"));
  put(".adopt-bak/shared/notes.md", "mine");
  const res = await make()(item("shared", "other", [], "2"));
  assert.deepEqual(res.adopted, [], "the restored copy already has this version");
  assert.match(read("shared/SKILL.md"), /survivor/);
  assert.equal(read("shared/notes.md"), "mine");
  assert.ok(!exists(".adopt-bak/shared"));
});
