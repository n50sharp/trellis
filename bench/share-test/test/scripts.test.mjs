import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { createFixtureApp } from "../fixture-app.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { cwd: root, encoding: "utf8", ...o });

test("node --check and bash -n", () => {
  for (const f of ["run.mjs", "cases.mjs", "fixtures.mjs", "share-lib.mjs", "fixture-app.mjs"]) assert.equal(sh(process.execPath, ["--check", f]).status, 0, f);
  assert.equal(sh("bash", ["-n", "run.sh"]).status, 0);
});

test("the accept command: run.sh --dry-run lists SH1-SH11 and ends with the SHARE_TEST line", () => {
  const p = sh("bash", ["run.sh", "--dry-run"]);
  assert.equal(p.status, 0, p.stderr);
  const lines = p.stdout.trim().split("\n");
  assert.equal(lines.at(-1), "SHARE_TEST pass=0/11 (dry run: nothing was called)");
  for (let i = 1; i <= 11; i++) assert.ok(lines.some((l) => l.startsWith(`SH${i}  `)), `SH${i} listed`);
  assert.ok(lines.some((l) => /POST \/mission\/api\/learn\/skills\/<id>\/replay/.test(l)));
  assert.ok(lines.some((l) => /DELETE \/mission\/api\/learn\/skills\/<id>\?scope=<scope>/.test(l)));
  assert.ok(lines.some((l) => /share-test\/inject/.test(l)));
});

test("--only picks cases; a wrong argument ends with a SHARE_TEST line and exit 2", () => {
  const one = sh("bash", ["run.sh", "--dry-run", "--only", "SH7"]).stdout;
  assert.match(one, /^SH7 /m); assert.doesNotMatch(one, /^SH1 /m); assert.match(one.trim().split("\n").at(-1), /pass=0\/1/);
  const bad = sh("bash", ["run.sh", "--dry-run", "--nope"]);
  assert.equal(bad.status, 2); assert.match(bad.stdout.trim().split("\n").at(-1), /^SHARE_TEST pass=0\/0 failed: unknown argument --nope/);
  const nocase = sh("bash", ["run.sh", "--dry-run", "--only", "SH12"]);
  assert.equal(nocase.status, 2);
});

test("the bench never imports Kheira's code and Kheira's code never names the bench", () => {
  for (const f of readdirSync(root).filter((n) => [".mjs", ".sh"].includes(extname(n)))) {
    assert.doesNotMatch(readFileSync(join(root, f), "utf8"), /from\s+["'][^"']*\/aux\/|require\(["'][^"']*\/aux\//, `${f} imports product code`);
  }
  const needle = "share" + "-test/";
  const walk = (d) => readdirSync(d).flatMap((n) => (n === "node_modules" || n === "dist" ? [] : statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const bad = walk(join(root, "../../aux")).filter((f) => /\.(ts|mjs|json)$/.test(f) && readFileSync(f, "utf8").includes(needle));
  assert.deepEqual(bad, []);
});

test("no real key in the bench files", () => {
  for (const f of readdirSync(root).filter((n) => statSync(join(root, n)).isFile())) {
    assert.doesNotMatch(readFileSync(join(root, f), "utf8"), /sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY/, f);
  }
});

test("the fixture app: a read, a change, and nothing else", async () => {
  const { server } = createFixtureApp();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const call = (method, path, body) => new Promise((res, rej) => { const q = http.request({ port, host: "127.0.0.1", path, method }, (x) => { let s = ""; x.on("data", (c) => (s += c)); x.on("end", () => res({ code: x.statusCode, body: s })); }); q.on("error", rej); q.end(body); });
  try {
    assert.deepEqual(JSON.parse((await call("GET", "/api/fixture/notes")).body), { count: 0, notes: [] });
    assert.equal((await call("POST", "/api/fixture/notes", '{"text":"hi"}')).code, 200);
    assert.equal(JSON.parse((await call("GET", "/api/fixture/notes")).body).count, 1);
    assert.equal((await call("POST", "/api/fixture/notes", "not json")).code, 400);
    assert.equal((await call("GET", "/etc/passwd")).code, 404);
    assert.equal((await call("DELETE", "/api/fixture/notes")).code, 405);
  } finally { server.close(); }
  mkdtempSync(join(tmpdir(), "x-")); // nothing is written by the app itself
});
