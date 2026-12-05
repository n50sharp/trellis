// D77: starter skills refresh when the shipped text changes, unless the owner edited or deleted the copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { installStarterSkills, starterSkillsSource } from "./skills_home.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "trellis-d77-"));
const sha = (t: string): string => createHash("sha256").update(t.replace(/\r\n/g, "\n").trimEnd()).digest("hex");
const put = (root: string, name: string, text: string, file = "SKILL.md"): void => {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, file), text);
};
const read = (root: string, name: string): string => fs.readFileSync(path.join(root, name, "SKILL.md"), "utf8");
const marker = (shared: string): unknown => JSON.parse(fs.readFileSync(path.join(shared, ".starter-installed.json"), "utf8"));
const withDirs = (fn: (src: string, shared: string) => void): void => {
  const src = tmp();
  const shared = tmp();
  try {
    fn(src, shared);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(shared, { recursive: true, force: true });
  }
};
// the shipped texts of those commits, kept as files so the test also runs from a copy without git history (Ryzen test runs)
const oldText = (rev: string): string => fs.readFileSync(path.join(import.meta.dirname, "testdata", `explore-an-app-${rev}.md`), "utf8");
const currentExplore = (): string => fs.readFileSync(path.join(repoRoot, "skills/starter/explore-an-app/SKILL.md"), "utf8");

test("fresh install copies skills and writes a v2 marker with sha256 of the normalised text", () => {
  withDirs((src, shared) => {
    put(src, "alpha", "Alpha text\r\nline two\r\n\r\n");
    put(src, "beta", "Beta text\n");
    assert.deepEqual(installStarterSkills(shared, src), ["alpha", "beta"]);
    assert.equal(read(shared, "beta"), "Beta text\n");
    assert.deepEqual(marker(shared), { version: 2, skills: { alpha: sha("Alpha text\nline two"), beta: sha("Beta text") } });
  });
});

test("a changed shipped skill replaces an untouched copy, whole dir", () => {
  withDirs((src, shared) => {
    put(src, "alpha", "v1\n");
    installStarterSkills(shared, src);
    put(src, "alpha", "v2\n");
    put(src, "alpha", "extra\n", "notes.md");
    assert.deepEqual(installStarterSkills(shared, src), ["alpha"]);
    assert.equal(read(shared, "alpha"), "v2\n");
    assert.ok(fs.existsSync(path.join(shared, "alpha", "notes.md")));
    assert.deepEqual(marker(shared), { version: 2, skills: { alpha: sha("v2") } });
    assert.deepEqual(installStarterSkills(shared, src), []);
  });
});

test("an owner-edited copy is kept when the shipped text changes", () => {
  withDirs((src, shared) => {
    put(src, "alpha", "v1\n");
    installStarterSkills(shared, src);
    fs.writeFileSync(path.join(shared, "alpha", "SKILL.md"), "my own edit\n");
    put(src, "alpha", "v2\n");
    assert.deepEqual(installStarterSkills(shared, src), []);
    assert.equal(read(shared, "alpha"), "my own edit\n");
    assert.deepEqual(marker(shared), { version: 2, skills: { alpha: sha("v1") } });
  });
});

test("an owner-deleted skill does not come back, even if the shipped text changed", () => {
  withDirs((src, shared) => {
    put(src, "alpha", "v1\n");
    installStarterSkills(shared, src);
    fs.rmSync(path.join(shared, "alpha"), { recursive: true });
    put(src, "alpha", "v2\n");
    assert.deepEqual(installStarterSkills(shared, src), []);
    assert.ok(!fs.existsSync(path.join(shared, "alpha")));
  });
});

for (const rev of ["978bdb51", "0c1be8d5"]) {
  test(`legacy marker + shipped explore-an-app from ${rev} is replaced by the current text`, () => {
    withDirs((src, shared) => {
      put(src, "explore-an-app", currentExplore());
      put(shared, "explore-an-app", oldText(rev));
      fs.writeFileSync(path.join(shared, ".starter-installed.json"), JSON.stringify(["explore-an-app"]));
      assert.deepEqual(installStarterSkills(shared, src), ["explore-an-app"]);
      assert.equal(sha(read(shared, "explore-an-app")), sha(currentExplore()));
      assert.deepEqual(marker(shared), { version: 2, skills: { "explore-an-app": sha(currentExplore()) } });
    });
  });
}

test("legacy marker + owner-edited explore-an-app is kept", () => {
  withDirs((src, shared) => {
    put(src, "explore-an-app", currentExplore());
    put(shared, "explore-an-app", "owner wrote this themselves\n");
    fs.writeFileSync(path.join(shared, ".starter-installed.json"), JSON.stringify(["explore-an-app"]));
    assert.deepEqual(installStarterSkills(shared, src), []);
    assert.equal(read(shared, "explore-an-app"), "owner wrote this themselves\n");
  });
});

test("a CRLF copy of the unchanged shipped text is not edited and not rewritten", () => {
  withDirs((src, shared) => {
    put(src, "alpha", "line one\nline two\n");
    installStarterSkills(shared, src);
    const crlf = "line one\r\nline two\r\n";
    fs.writeFileSync(path.join(shared, "alpha", "SKILL.md"), crlf);
    assert.deepEqual(installStarterSkills(shared, src), []);
    assert.equal(read(shared, "alpha"), crlf);
    // and when the shipped text then changes, the CRLF copy still counts as untouched
    put(src, "alpha", "line one\nline TWO\n");
    assert.deepEqual(installStarterSkills(shared, src), ["alpha"]);
    assert.equal(read(shared, "alpha"), "line one\nline TWO\n");
  });
});

test("the real shipped explore-an-app says the owner's pane or tab is the app and pane_open is refused", () => {
  const source = starterSkillsSource();
  assert.ok(source, "starter source found");
  const text = fs.readFileSync(path.join(source!, "explore-an-app", "SKILL.md"), "utf8");
  assert.ok(text.includes("pane_open"), "mentions pane_open");
  assert.match(text, /canvas/i);
  assert.match(text, /browser tab/i);
  assert.match(text, /refus/i);
});
