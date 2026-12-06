import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const sh = (cmd, args) => spawnSync(cmd, args, { cwd: root, encoding: "utf8" });
const NAME = "effibit" + "01";

test("node --check", () => {
  for (const f of ["run-explore.mjs", "explore-lib.mjs"]) {
    const p = sh(process.execPath, ["--check", f]);
    assert.equal(p.status, 0, `${f}: ${p.stderr}`);
  }
});

test("bash -n", () => {
  for (const f of ["run-on-ryzen.sh", "remote-run.sh"]) {
    const p = sh("bash", ["-n", f]);
    assert.equal(p.status, 0, `${f}: ${p.stderr}`);
  }
});

test("run-on-ryzen.sh --dry-run prints a plan", () => {
  const p = sh("bash", ["run-on-ryzen.sh", "--dry-run"]);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /plan/);
  assert.ok(!(p.stdout + p.stderr).includes(NAME));
});

test("run-on-ryzen.sh --runs: dry-run names the runs, a bad number is refused, remote-run passes it on", () => {
  const p = sh("bash", ["run-on-ryzen.sh", "--dry-run", "--runs", "2"]);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /2 runs back to back/);
  const bad = sh("bash", ["run-on-ryzen.sh", "--dry-run", "--runs", "9"]);
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /--runs must be/);
  assert.match(readFileSync(join(root, "run-on-ryzen.sh"), "utf8"), /explore-run-\$SHA\.sh \$SHA \$MIN --runs \$RUNS/);
  assert.match(readFileSync(join(root, "remote-run.sh"), "utf8"), /--runs "\$RUNS"/);
});

test("run-on-ryzen.sh content", () => {
  const t = readFileSync(join(root, "run-on-ryzen.sh"), "utf8");
  assert.ok(t.includes("ryzen-tests-live.log"));
  assert.ok(t.includes("EXPLORE_SCORE covers="));
});

function* files(d) {
  for (const n of readdirSync(d)) {
    if (n === "node_modules") continue;
    const p = join(d, n);
    if (statSync(p).isDirectory()) yield* files(p);
    else yield p;
  }
}

test("no bench file other than this test names the other machine", () => {
  for (const f of files(root)) {
    if (basename(f) === "scripts.test.mjs" || f.includes("/test/fixtures/")) continue; // fixture is recorded data (one test reason names the host); reported separately
    assert.ok(!readFileSync(f, "utf8").includes(NAME), `${f} names it`);
  }
});

test("remote-run.sh uses a fixed port", () => {
  assert.match(readFileSync(join(root, "remote-run.sh"), "utf8"), /^PORT=42003/m);
});
