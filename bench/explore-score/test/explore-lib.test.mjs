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

// D108h: how a saved skill reaches the app (the app's own tool, a kept read, the screen)
import { skillVia, viaCounts } from "../explore-lib.mjs";

test("skillVia: a tool way wins over a kept read, which wins over the screen", () => {
  assert.equal(skillVia({ tool: { via: "mcp", endpoint: "/m", steps: [{ tool: "t", args: {}, kind: "read" }] }, read_ops: ["x"] }), "tool");
  assert.equal(skillVia({ read_ops: ["x"] }), "read");
  assert.equal(skillVia({ tool: { via: "mcp", endpoint: "/m", steps: [] } }), "screen");
  assert.equal(skillVia(undefined), "screen");
});

test("viaCounts counts the three ways and names the tool-backed skills; the score line carries them", () => {
  const v = viaCounts([{ name: "A", via: "tool" }, { name: "B", via: "tool" }, { name: "C", via: "read" }, { name: "D", via: "screen" }, { name: "E" }]);
  assert.deepEqual([v.tool, v.read, v.screen], [2, 1, 2]);
  assert.deepEqual(v.toolSkills, ["A", "B"]);
  assert.equal(exploreScoreLine({ covers: 3, working: 2, via: v }), "EXPLORE_SCORE covers=3 working=2 via_tool=2 via_read=1 via_screen=2 read_ops=0");
  assert.equal(exploreScoreLine({ covers: 3, working: 2 }), "EXPLORE_SCORE covers=3 working=2");
});

test("scorerSkill carries the way", () => {
  const s = scorerSkill({ info: { id: "i", name: "n", app: {} }, data: { tool: { via: "mcp", endpoint: "/m", steps: [{ tool: "t", args: {}, kind: "read" }] } } });
  assert.equal(s.via, "tool");
});

import { keptReadProposer, withReads } from "../explore-lib.mjs";

test("kept read operations are one driver skill, not one read each, and a skill saved through a read is not a screen skill", () => {
  const skills = withReads([{ name: "List orders", via: "screen" }, { name: "b", via: "screen", goal: { objective: "Get stock" } }, { name: "c", via: "tool" }, { name: "d", via: "screen" }], [{ via: "read", skillName: "List orders" }, { via: "read", skillName: "Get stock" }, { via: "screen", skillName: "d" }]);
  const v = viaCounts(skills, [{ name: "list-orders", title: "List the orders" }, { name: "get-stock", title: "Get the stock" }, { name: "get-prices" }]);
  assert.deepEqual([v.tool, v.read, v.screen, v.keptReads], [1, 3, 1, 3]);
  assert.deepEqual(v.readSkills, ["List orders", "b", "driver skill (3 read operations)"]);
});

test("with no kept read operation there is no driver skill to count", () => {
  const v = viaCounts([{ name: "a", via: "read" }, { name: "b", via: "tool" }], []);
  assert.deepEqual([v.tool, v.read, v.screen, v.keptReads], [1, 1, 0, 0]);
  assert.deepEqual(v.readSkills, ["a"]);
});

test("the score line counts skills and gives the kept read operations on their own", () => {
  const via = viaCounts([{ name: "A", via: "tool" }, { name: "B", via: "screen" }], [{ name: "x" }, { name: "y" }, { name: "z" }, { name: "w" }]);
  assert.equal(exploreScoreLine({ covers: 15, working: 10, via }), "EXPLORE_SCORE covers=15 working=10 via_tool=1 via_read=1 via_screen=1 read_ops=4");
});

test("keptReadProposer writes the driver skill's files and refuses a path that leaves its folder", async () => {
  const d = mkdtempSync(join(tmpdir(), "ops-"));
  try {
    const p = keptReadProposer(d);
    assert.equal((await p({ name: "app-x", files: [{ path: "SKILL.md", content: "s" }, { path: "ops/a.json", content: "{}" }] })).ok, true);
    assert.equal(readFileSync(join(d, "app-x", "ops", "a.json"), "utf8"), "{}");
    assert.equal((await p({ name: "app-x", files: [{ path: "../../out", content: "no" }] })).ok, false);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// D108h: the bench gives the learn service the app's tools too (test runs), and keeps the two phases' calls apart
import * as lib from "../explore-lib.mjs";

function benchTools() {
  const ports = [];
  const seen = [];
  const makeClient = () => ({
    origin: "http://x",
    async call(way, step) {
      seen.push([way, step]);
      return step.tool === "broken" ? { ok: false, error: "the app answered 500" } : { ok: true, data: { n: 1 } };
    },
  });
  const wired = lib.wireBenchTools({ setTools: (p) => ports.push(p) }, makeClient);
  return { wired, ports, seen };
}

const way = { via: "mcp", endpoint: "/mcp" };
const step = (tool) => ({ tool, args: {}, kind: "read" });

test("wireBenchTools gives the service one tools port that never approves a change", () => {
  const { wired, ports } = benchTools();
  assert.equal(ports.length, 1);
  assert.equal(ports[0].approve, undefined);
  assert.deepEqual(wired.log, { explore: [], test: [] });
});

test("wireBenchTools: the port's client forwards each call and logs whether it was answered", async () => {
  const { wired, ports, seen } = benchTools();
  const c = ports[0].client("http://x", "pane-1");
  assert.deepEqual(await c.call(way, step("good")), { ok: true, data: { n: 1 } });
  assert.deepEqual(await c.call(way, step("broken")), { ok: false, error: "the app answered 500" });
  assert.deepEqual(seen, [[way, step("good")], [way, step("broken")]]);
  assert.deepEqual(wired.log.explore, ["good: answered", "broken: the app answered 500"]);
  assert.deepEqual(wired.log.test, []);
});

test("wireBenchTools: calls before testing() are logged as explore, calls after it as test", async () => {
  const { wired, ports } = benchTools();
  const exploring = wired.client();
  assert.deepEqual(await exploring.call(way, step("look")), { ok: true, data: { n: 1 } });
  wired.testing();
  await ports[0].client("http://x", "pane-1").call(way, step("run"));
  await exploring.call(way, step("broken"));
  assert.deepEqual(wired.log.explore, ["look: answered"]);
  assert.deepEqual(wired.log.test, ["run: answered", "broken: the app answered 500"]);
});
