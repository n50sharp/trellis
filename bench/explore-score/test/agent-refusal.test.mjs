import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "sk-test-SECRET-1234567890";
const run = (cmd, args, extra = {}) => {
  const home = mkdtempSync(join(tmpdir(), "agentref-"));
  try {
    const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", timeout: 60000, env: { PATH: process.env.PATH, HOME: home, ...extra } });
    return { ...r, all: `${r.stdout}${r.stderr}` };
  } finally { rmSync(home, { recursive: true, force: true }); }
};
const common = ["--url", "http://127.0.0.1:1/", "--out", join(tmpdir(), "agentref-out")];

test("run-explore --agent without a key refuses before any browser", () => {
  const r = run(process.execPath, ["run-explore.mjs", ...common, "--agent"]);
  assert.notEqual(r.status, 0);
  assert.match(r.all, /^EXPLORE_SCORE failed: .*model key/m);
});

test("run-explore --agent with a key fails on the browser and never prints the key", () => {
  const r = run(process.execPath, ["run-explore.mjs", ...common, "--agent", "--connect", "http://127.0.0.1:1"], { EXPLORE_AGENT_KEY: SECRET });
  assert.notEqual(r.status, 0);
  assert.ok(!r.all.includes(SECRET));
});

test("run-on-ryzen --agent --dry-run without a key exits 2", () => {
  const r = run("bash", ["run-on-ryzen.sh", "--agent", "--dry-run"]);
  assert.equal(r.status, 2);
  assert.match(r.all, /EXPLORE_SCORE failed: .*model key/);
});

test("run-on-ryzen --agent --dry-run with a key prints the plan", () => {
  const r = run("bash", ["run-on-ryzen.sh", "--agent", "--dry-run"], { EXPLORE_AGENT_KEY: SECRET });
  assert.equal(r.status, 0);
  assert.match(r.all, /agent.*400000|400000.*agent/i);
  assert.match(r.all, /^EXPLORE_SCORE plan only \(dry run\)$/m);
  assert.ok(!r.all.includes(SECRET));
  assert.ok(!r.all.includes("effibit" + "01"));
  const c = run("bash", ["run-on-ryzen.sh", "--agent", "--token-cap", "5000", "--dry-run"], { EXPLORE_AGENT_KEY: SECRET });
  assert.equal(c.status, 0);
  assert.match(c.all, /5000/);
});
