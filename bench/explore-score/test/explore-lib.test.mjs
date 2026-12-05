import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, browserCandidates, findBrowser, fileSkillStore, scorerSkill, exploreScoreLine } from "../explore-lib.mjs";

test("parseArgs defaults and values", () => {
  const o = parseArgs(["--url", "http://x/", "--out", "/o"]);
  assert.equal(o.minutes, 15);
  assert.equal(o.testMs, 30000);
  assert.equal(o.url, "http://x/");
  assert.equal(o.out, "/o");
  assert.equal(parseArgs(["--url", "u", "--out", "o", "--minutes", "5"]).minutes, 5);
});

test("parseArgs errors", () => {
  assert.throws(() => parseArgs(["--out", "o"]), /--url/);
  assert.throws(() => parseArgs(["--url", "u"]), /--out/);
  assert.throws(() => parseArgs(["--url", "u", "--out", "o", "--minutes", "abc"]), /minutes/);
  assert.throws(() => parseArgs(["--url", "u", "--out", "o", "--minutes", "0"]), /minutes/);
  assert.throws(() => parseArgs(["--url", "u", "--out", "o", "--bogus"]), /unknown/);
});

test("browserCandidates puts CHROME first", () => {
  const c = browserCandidates({ CHROME: "/my/chrome" }, "/nonexistent-home");
  assert.equal(c[0], "/my/chrome");
});

test("findBrowser", () => {
  assert.equal(findBrowser("/given", (p) => p === "/given", {}, "/nohome"), "/given");
  assert.equal(findBrowser("/missing", () => false, { CHROME: "/c" }, "/nohome"), undefined);
  assert.equal(findBrowser(undefined, (p) => p === "/usr/bin/chromium", {}, "/nohome"), "/usr/bin/chromium");
  assert.equal(findBrowser(undefined, () => false, {}, "/nohome"), undefined);
});

test("fileSkillStore create/list/patch/archive", async () => {
  const d = mkdtempSync(join(tmpdir(), "store-"));
  try {
    const s = fileSkillStore(join(d, "skills"), () => "T");
    await s.create("a", "hello world");
    assert.equal(readFileSync(join(d, "skills/a/SKILL.md"), "utf8"), "hello world");
    assert.deepEqual(await s.list(), [{ id: "a", text: "hello world", updated_at: "T" }]);
    await s.patch("a", "world", "there");
    assert.equal(readFileSync(join(d, "skills/a/SKILL.md"), "utf8"), "hello there");
    await assert.rejects(s.patch("a", "absent", "x"));
    await assert.rejects(s.patch("nope", "a", "b"));
    await s.archive("a");
    assert.deepEqual(await s.list(), []);
    assert.ok(existsSync(join(d, "skills")));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("scorerSkill shape", () => {
  const s = scorerSkill({ info: { id: "i", name: "n", title: "t", steps: 3, app: { name: "A", origin: "o" } }, data: undefined });
  assert.deepEqual(s.test, { status: "untested" });
  assert.deepEqual(s.app, { name: "A", origin: "o" });
  assert.deepEqual(s.read_ops, []);
  assert.equal(s.id, "i");
  assert.equal(s.goal, undefined);
  const w = scorerSkill({ info: { id: "i", name: "n" }, data: { test: { status: "working" }, goal: { text: "g", objective: "o", check: {} } } });
  assert.equal(w.test.status, "working");
  assert.equal(w.goal.objective, "o");
  assert.deepEqual(w.app, { name: "", origin: "" });
});

test("exploreScoreLine", () => {
  assert.equal(exploreScoreLine({ covers: 15, working: 1 }), "EXPLORE_SCORE covers=15 working=1");
});
