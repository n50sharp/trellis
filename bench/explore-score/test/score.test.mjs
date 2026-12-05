import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreSkills, tokens, looksLikeAddress } from "../score-lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const fixture = join(here, "fixtures/doc67-skills.json");
const key = JSON.parse(readFileSync(join(root, "answer-key.json"), "utf8"));
const skills = JSON.parse(readFileSync(fixture, "utf8")).skills;
const r = scoreSkills(skills, key);

test("fixture totals", () => {
  assert.equal(r.covers, 15);
  assert.equal(r.of, 44);
  assert.equal(r.working, 1);
  assert.equal(r.duplicates, 8);
  assert.equal(r.duplicateExtras, 9);
  assert.equal(r.misfiled, 3);
  assert.equal(r.skills, 24);
});

test("covered abilities are exactly the expected ones", () => {
  const covered = r.abilities.filter((a) => a.covered).map((a) => a.id).sort();
  const want = "C1,C6,C8,C15,C28,C29,C31,C33,C34,C36,C37,C38,C39,C40,C44".split(",").sort();
  assert.deepEqual(covered, want);
});

test("duplicate groups and unmatched skill", () => {
  assert.deepEqual(r.duplicateGroups.map((g) => g.ability).sort(), ["C1", "C6", "C29", "C34", "C36", "C37", "C38", "C44"].sort());
  const c6 = r.duplicateGroups.find((g) => g.ability === "C6");
  assert.equal(c6.skills.length, 3);
  assert.deepEqual(r.unmatched, ["Look around"]);
});

test("misfiled are the three filed under the address", () => {
  const m = r.placements.filter((p) => p.misfiled);
  assert.equal(m.length, 3);
  for (const p of m) assert.equal(p.filedUnder, "127.0.0.1:42003");
});

test("each placement has at most one primary ability", () => {
  for (const p of r.placements) assert.ok(p.ability === null || typeof p.ability === "string", p.skill);
});

test("empty list and misfiled rules", () => {
  const e = scoreSkills([], key);
  assert.equal(e.covers, 0);
  assert.equal(e.misfiled, 0);
  const a = scoreSkills([{ name: "Go to a place", app: { name: "127.0.0.1:42003" }, steps: 2 }], key);
  assert.equal(a.misfiled, 1);
  const b = scoreSkills([{ name: "Go to a place", app: { name: "God's Eye View" }, steps: 2 }], key);
  assert.equal(b.misfiled, 0);
});

test("looksLikeAddress", () => {
  for (const x of ["127.0.0.1:42003", "http://localhost:3000/", "localhost"]) assert.equal(looksLikeAddress(x), true, x);
  assert.equal(looksLikeAddress("God's Eye View"), false);
});

test("tokens stems", () => {
  assert.deepEqual(tokens("Live Flights and stories"), ["live", "flight", "and", "story"]);
});

const run = (...args) => spawnSync(process.execPath, ["score.mjs", ...args], { cwd: root, encoding: "utf8" });

test("CLI prints line then JSON", () => {
  const p = run("test/fixtures/doc67-skills.json");
  assert.equal(p.status, 0, p.stderr);
  const i = p.stdout.indexOf("\n");
  assert.equal(p.stdout.slice(0, i), "covers 15 of 44, 1 working, 8 duplicates, 3 misfiled");
  assert.equal(JSON.parse(p.stdout.slice(i + 1)).covers, 15);
});

test("CLI --json writes the file", () => {
  const d = mkdtempSync(join(tmpdir(), "score-"));
  try {
    const out = join(d, "out.json");
    const p = run("test/fixtures/doc67-skills.json", "--json", out);
    assert.equal(p.status, 0, p.stderr);
    assert.ok(existsSync(out));
    assert.equal(JSON.parse(readFileSync(out, "utf8")).covers, 15);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("CLI without file exits non-zero", () => {
  assert.notEqual(run().status, 0);
});
