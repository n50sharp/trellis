// D110a: --runs, the exact tried count, the file-backed explore skill port and the run lines.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, exploreScoreLine, fileExplorePort, pressesOnCovered, wrapSweep, knownFromSkills } from "../explore-lib.mjs";

const base = ["--url", "http://x/", "--out", "/o"];

test("parseArgs --runs", () => {
  assert.equal(parseArgs(base).runs, 1);
  assert.equal(parseArgs([...base, "--runs", "2"]).runs, 2);
  assert.throws(() => parseArgs([...base, "--runs", "0"]), /runs/);
  assert.throws(() => parseArgs([...base, "--runs", "x"]), /runs/);
  assert.throws(() => parseArgs([...base, "--runs", "9"]), /runs/);
});

test("exploreScoreLine carries tried, run, pressesOnCovered, continued", () => {
  assert.equal(exploreScoreLine({ covers: 3, working: 2, tried: 7 }), "EXPLORE_SCORE covers=3 working=2 tried=7");
  assert.equal(exploreScoreLine({ covers: 3, working: 2 }), "EXPLORE_SCORE covers=3 working=2");
  assert.equal(
    exploreScoreLine({ covers: 5, working: 4, tried: 2, run: 2, pressesOnCovered: 0, continued: "Continued from last time: 1 new skill" }),
    "EXPLORE_SCORE covers=5 working=4 run=2 tried=2 pressesOnCovered=0 continued=Continued_from_last_time:_1_new_skill",
  );
});

test("pressesOnCovered sums presses of skipped covered items only", () => {
  const trail = [
    { name: "a", kind: "ability", outcome: "covered", skipped: "covered", presses: 0 },
    { name: "b", kind: "ability", outcome: "covered", skipped: "covered", presses: 2 },
    { name: "c", kind: "ability", outcome: "covered", presses: 5 },
    { name: "d", kind: "ability", outcome: "failed", skipped: "gave_up", presses: 9 },
  ];
  assert.equal(pressesOnCovered(trail), 2);
  assert.equal(pressesOnCovered([]), 0);
});

test("wrapSweep sums the exact tried and untried of each sweep result", async () => {
  const seen = [];
  const sweep = async (id, ms, pass) => {
    seen.push(pass);
    return { saved: [], tried: pass === 2 ? 4 : 3, untried: 1 };
  };
  const port = { sweep, other: 1 };
  const { port: wrapped, totals } = wrapSweep(port);
  assert.equal(wrapped.other, 1);
  await wrapped.sweep("s", 10, 1);
  await wrapped.sweep("s", 10, 2);
  assert.deepEqual(totals, { tried: 7, untried: 2 });
  assert.deepEqual(seen, [1, 2]);
  const none = wrapSweep({});
  assert.equal(none.port.sweep, undefined);
});

test("fileExplorePort read/create/patch/writeFile with a version bump", async () => {
  const d = mkdtempSync(join(tmpdir(), "xp-"));
  try {
    const p = fileExplorePort(d);
    assert.equal(await p.read("explore-app"), undefined);
    await p.create("explore-app", "---\nname: explore-app\nversion: 1.0.0\n---\nbody one\n");
    assert.match(await p.read("explore-app"), /body one/);
    await p.patch("explore-app", "body one", "body two");
    const t = await p.read("explore-app");
    assert.match(t, /body two/);
    assert.match(t, /version: 1\.0\.1/);
    await assert.rejects(p.patch("explore-app", "nope", "x"), /not found|no such|not in/i);
    await p.writeFile("explore-app", "references/journal.json", "{}");
    assert.equal(await p.read("explore-app", "references/journal.json"), "{}");
    assert.equal(readFileSync(join(d, "explore-app", "references", "journal.json"), "utf8"), "{}");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("knownFromSkills maps item keys to the test status", () => {
  const m = knownFromSkills([{ name: "Open the Menu", status: "working" }, { name: "Zoom", status: "not_working" }, { name: "Other" }], (n) => n.toLowerCase().replace(/\s+/g, " "));
  assert.equal(m.get("open the menu"), "working");
  assert.equal(m.get("zoom"), "not_working");
  assert.equal(m.get("other"), "untested");
});
