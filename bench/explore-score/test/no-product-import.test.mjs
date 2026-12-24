import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../../..");
const EXT = new Set([".ts", ".mts", ".js", ".mjs", ".json", ".md", ".sh", ".yaml", ".yml"]);
const SKIP = new Set(["node_modules", "dist", ".git"]);
const NEEDLE = "explore" + "-score";

function* walk(p) {
  const st = statSync(p);
  if (st.isFile()) {
    if (EXT.has(extname(p))) yield p;
    return;
  }
  for (const n of readdirSync(p)) {
    if (SKIP.has(n)) continue;
    yield* walk(join(p, n));
  }
}

function offenders(p) {
  if (!existsSync(p)) return [];
  return [...walk(p)].filter((f) => readFileSync(f, "utf8").includes(NEEDLE));
}

test("auxiliary/ never mentions the bench", () => {
  const bad = offenders(join(repo, "auxiliary"));
  assert.deepEqual(bad, [], `bench named in: ${bad.join(", ")}`);
});

test("root package files and .github never mention the bench", () => {
  for (const f of ["package.json", "pnpm-workspace.yaml", ".github"]) {
    const bad = offenders(join(repo, f));
    assert.deepEqual(bad, [], `bench named in: ${bad.join(", ")}`);
  }
});
