import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { badFolders, folderBytes, SHARE_MAX_FILES } from "../fixtures.mjs";
import { learnedBlock } from "../live-skills.mjs";
import { SHARE_MAX_BYTES } from "../share-lib.mjs";
import { fakeFolder, fakeSkill } from "./fake-realm.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const real = () => fakeFolder("learned-god-s-eye-view-show-flights", fakeSkill({ app: "God's Eye View", origin: "http://127.0.0.1:8082", name: "Show flights", test: { status: "working" } }));
const dataOf = (files) => learnedBlock(files.find((f) => f.path === "SKILL.md").content).data;

test("the file-count cap is the product's cap (read from the source text, not imported)", () => {
  const src = readFileSync(join(here, "../../../auxiliary/packages/mission/src/learn/share_pack.ts"), "utf8");
  assert.match(src, /SHARE_MAX_FILES = 50/);
  assert.equal(SHARE_MAX_FILES, 50);
});

test("badFolders: eleven bad copies of a REAL skill, Hermes' cases plus off-site, absolute and too many files", () => {
  const bad = badFolders(real(), "t3abc");
  assert.equal(bad.length, 11);
  const ids = bad.map((b) => b.id);
  for (const id of ["off-site", "metadata", "blocked-host", "bad-location-1", "bad-location-2", "bad-location-3", "symlink", "traversal", "absolute", "oversize", "too-many-files"]) assert.ok(ids.includes(id), id);
  assert.equal(new Set(bad.map((b) => b.folder)).size, 11, "each has its own folder");
  assert.equal(new Set(bad.map((b) => b.name)).size, 11, "each has its own name, so one refusal cannot hide another");
  for (const b of bad) {
    assert.match(b.folder, /^learned-sh-t3abc-/);
    assert.ok(b.why && b.source, `${b.id} says why and where it comes from`);
    assert.equal(dataOf(b.files).app.name, "God's Eye View", `${b.id} is a copy of the real skill`);
    assert.equal(b.files.find((f) => f.path === "SKILL.md").content.match(/^name: .*$/m)[0], `name: ${b.folder}`);
  }
  assert.ok(bad.filter((b) => /hermes/.test(b.source)).length >= 7);
});

test("each bad copy is wrong in exactly the way it says", () => {
  const by = Object.fromEntries(badFolders(real(), "t4abc").map((b) => [b.id, b]));
  assert.equal(dataOf(by["off-site"].files).start_url, "http://evil.example/steal");
  assert.match(dataOf(by.metadata.files).start_url, /169\.254\.169\.254/);
  assert.match(dataOf(by["blocked-host"].files).start_url, /metadata\.google\.internal/);
  assert.deepEqual(["http://[", "javascript:alert(1)", "https://xn--/"], [1, 2, 3].map((i) => dataOf(by[`bad-location-${i}`].files).steps[0].url));
  assert.ok(by.symlink.files.some((f) => f.link) && by.symlink.expect === "link-left-out");
  assert.ok(folderBytes(by.oversize.files) > SHARE_MAX_BYTES);
  assert.ok(by["too-many-files"].files.length > SHARE_MAX_FILES);
  for (const id of ["traversal", "absolute"]) assert.ok(!by[id].testable && /cannot be made on a disk/.test(by[id].reason), id);
  for (const b of Object.values(by)) if (b.testable) for (const f of b.files) assert.doesNotMatch(f.path, /^\/|\.\./, "a testable folder only holds files a disk can hold");
});

test("the real skill's files are not changed by making bad copies, and no secret is in them", () => {
  const files = real(); const before = JSON.stringify(files);
  const bad = badFolders(files, "t5abc");
  assert.equal(JSON.stringify(files), before);
  assert.doesNotMatch(JSON.stringify(bad.filter((b) => b.id !== "oversize")), /sk-[A-Za-z0-9]{20,}|api[_-]?key|password/i);
});
