import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const bench = join(here, "..");
const repo = join(here, "../../..");
const EXT = new Set([".ts", ".mts", ".js", ".mjs", ".json", ".md", ".sh", ".yaml", ".yml"]);
const SKIP = new Set(["node_modules", "dist", ".git"]);
const NEEDLE = "source" + "-score";

function* walk(p) {
  const st = statSync(p);
  if (st.isFile()) { if (EXT.has(extname(p))) yield p; return; }
  for (const n of readdirSync(p)) { if (SKIP.has(n)) continue; yield* walk(join(p, n)); }
}
const offenders = (p) => (existsSync(p) ? [...walk(p)].filter((f) => readFileSync(f, "utf8").includes(NEEDLE)) : []);

/** Files directly in bench/source-score/ (not test/, not results/). */
const own = readdirSync(bench).filter((n) => statSync(join(bench, n)).isFile() && /\.(mjs|sh)$/.test(n)); // code only: a README may describe auxiliary/

const AUX_USE = /auxiliary\/packages|auxRoot|aux-node|(?:from\s*|import\s*\(\s*)["'`][^"'`]*\bauxiliary\//;

test("only host.mjs and run.mjs reach into auxiliary/", () => {
  const users = own.filter((n) => AUX_USE.test(readFileSync(join(bench, n), "utf8")));
  for (const n of users) assert.ok(["host.mjs", "run.mjs"].includes(n), `${n} reaches into auxiliary/`);
  assert.ok(users.includes("host.mjs"));
  assert.ok(users.includes("run.mjs"));
  for (const n of ["source-lib.mjs", "fixtures.mjs", "fixture-app.mjs", "cases.mjs", "cdp-rows.mjs"]) assert.ok(own.includes(n), `${n} exists`);
});

test("run.mjs touches auxiliary/ only for connectPage and auxRoot (no static import of it)", () => {
  const src = readFileSync(join(bench, "run.mjs"), "utf8");
  const staticImports = src.split("\n").filter((l) => /^import\s/.test(l));
  for (const l of staticImports) assert.ok(!/aux/.test(l), `static import names aux: ${l}`);
  const cp = src.indexOf("async function connectPage");
  assert.ok(cp > 0);
  const auxImpUse = src.indexOf("auxImp(");
  assert.ok(auxImpUse > cp, "the dynamic aux import is inside connectPage");
  assert.ok(src.includes("auxRoot: o.aux"), "the host receives aux as auxRoot");
});

test("the files the tests import (not host.mjs) never import auxiliary/", () => {
  for (const n of ["source-lib.mjs", "fixtures.mjs", "fixture-app.mjs", "cases.mjs", "cdp-rows.mjs"]) {
    const src = readFileSync(join(bench, n), "utf8");
    assert.ok(!/from\s+["'][^"']*aux/.test(src), n);
    assert.ok(!/auxiliary\/packages/.test(src), n);
    assert.ok(!/from\s+["']\.\/host\.mjs["']/.test(src), `${n} imports host.mjs`);
  }
});

test("auxiliary/ never mentions the bench", () => {
  const bad = offenders(join(repo, "auxiliary"));
  assert.deepEqual(bad, [], `bench named in: ${bad.join(", ")}`);
});

test("root package files and .github never mention the bench", () => {
  for (const f of ["package.json", "pnpm-workspace.yaml", ".github"]) {
    const bad = offenders(join(repo, f));
    assert.deepEqual(bad, [], `bench named in ${f}: ${bad.join(", ")}`);
  }
});

test("the shell scripts pass bash -n", () => {
  const scripts = own.filter((n) => n.endsWith(".sh"));
  assert.deepEqual(scripts.sort(), ["remote-run.sh", "run-on-ryzen.sh"]);
  for (const s of scripts) {
    const p = spawnSync("bash", ["-n", join(bench, s)], { encoding: "utf8" });
    assert.equal(p.status, 0, `${s}: ${p.stderr}`);
  }
});
