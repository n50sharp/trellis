import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = join(here, "..");
const repo = join(here, "../../..");
const sh = (args, o = {}) => spawnSync("bash", [join(bench, "run-on-ryzen.sh"), ...args], { cwd: repo, encoding: "utf8", timeout: 60_000, ...o });
const text = (f) => readFileSync(join(bench, f), "utf8");

test("run-on-ryzen.sh --dry-run: exit 0, plan lines, every case, last two lines, no network", () => {
  // a bogus ssh/scp/git remote: if the script touched the network it would show up as a failure or output
  const p = sh(["--dry-run"]);
  assert.equal(p.status, 0, p.stderr);
  const lines = p.stdout.trim().split("\n");
  assert.ok(lines.filter((l) => l.startsWith("plan:")).length >= 3);
  for (let i = 1; i <= 13; i++) assert.ok(lines.some((l) => l.startsWith(`SC${i}  `)), `SC${i} listed`);
  assert.equal(lines.at(-2), "SOURCE_SCORE plan only (dry run)");
  assert.equal(lines.at(-1), "SOURCE_TOKENS used=0 measured=false");
  assert.doesNotMatch(p.stdout, /Permission denied|Could not resolve|ssh:/);
});

test("run-on-ryzen.sh --dry-run runs even with ssh and scp replaced by failing stubs (so it never calls them)", () => {
  const p = sh(["--dry-run", "--only", "SC4"], { env: { ...process.env, PATH: `/nonexistent-bin-for-test:${process.env.PATH}` } });
  assert.equal(p.status, 0, p.stderr);
  assert.ok(p.stdout.split("\n").some((l) => l.startsWith("SC4  ")));
  assert.ok(!p.stdout.split("\n").some((l) => l.startsWith("SC1  ")));
  // the dry-run branch exits before the lines that start the lock, ssh and scp
  const src = text("run-on-ryzen.sh");
  const dryExit = src.indexOf("  exit 0\nfi");
  assert.ok(dryExit > 0);
  for (const word of ["ssh -o", "scp -q", "flock"]) assert.ok(src.indexOf(word) > dryExit, `${word} comes after the dry-run exit`);
});

test("an unknown argument exits 2 with SOURCE_SCORE failed and a SOURCE_TOKENS line", () => {
  const p = sh(["--bogus"]);
  assert.equal(p.status, 2);
  const lines = p.stdout.trim().split("\n");
  assert.match(lines.at(-2), /^SOURCE_SCORE failed: unknown argument --bogus/);
  assert.equal(lines.at(-1), "SOURCE_TOKENS used=0 measured=false");
});

test("odd characters in --only exit 2 the same way", () => {
  const p = sh(["--dry-run", "--only", "SC1;rm"]);
  assert.equal(p.status, 2);
  assert.match(p.stdout, /^SOURCE_SCORE failed: /m);
  assert.match(p.stdout.trim().split("\n").at(-1), /^SOURCE_TOKENS used=0 measured=false$/);
});

test("run-on-ryzen.sh uses the explore score's lock file and writes a heartbeat to .sf/stderr.log", () => {
  const mine = text("run-on-ryzen.sh");
  const theirs = readFileSync(join(bench, "../explore-score/run-on-ryzen.sh"), "utf8");
  assert.ok(mine.includes("exec 9>/tmp/explore-score-ryzen.lock"));
  assert.ok(theirs.includes("/tmp/explore-score-ryzen.lock"), "same lock as the explore score");
  assert.match(mine, /\.sf\/stderr\.log/);
  assert.match(mine, /heartbeat/);
  assert.match(mine, /while sleep 120/);
});

test("remote-run.sh contains no ssh and never names trellis-overlord or Kheira's own install paths", () => {
  const src = text("remote-run.sh");
  assert.doesNotMatch(src, /\bssh\b/);
  assert.doesNotMatch(src, /trellis-overlord/);
  assert.doesNotMatch(src, /\.trellis\b/);
  assert.doesNotMatch(src, /\/opt\/trellis|\/usr\/lib\/trellis|\/usr\/local\/lib\/trellis/);
  assert.match(src, /kheira-ci\/source\/\$SHA/, "everything lives under ~/kheira-ci/source/<sha>");
  assert.match(src, /^#!\/bin\/bash/);
});
