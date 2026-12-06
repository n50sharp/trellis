import test from "node:test";
import assert from "node:assert/strict";
import { badPackages, fixtureSave, goodPackage, packageBytes } from "../fixtures.mjs";
import { SHARE_MAX_BYTES } from "../share-lib.mjs";

test("fixtureSave: a read skill and a change skill, same app, no secrets", () => {
  const r = fixtureSave("t1"); const c = fixtureSave("t1", { kind: "change" });
  assert.equal(r.tool.steps[0].kind, "read"); assert.equal(c.tool.steps[0].kind, "change");
  assert.notEqual(r.name, c.name);
  assert.equal(r.origin, "http://127.0.0.1:42023");
  assert.equal(fixtureSave("t1", { port: 42033 }).origin, "http://127.0.0.1:42033");
  assert.equal(fixtureSave("t1").objective, fixtureSave("t1").objective, "the same tag means the same objective (SH6)");
  assert.doesNotMatch(JSON.stringify([r, c, goodPackage("t1")]), /sk-|api[_-]?key|secret|token|password/i);
});

test("the good package is under the cap and its op stays on the app's own site", () => {
  const g = goodPackage("t2");
  assert.ok(packageBytes(g) < SHARE_MAX_BYTES);
  assert.equal(JSON.parse(g.files[1].content).request.url, "{app_key}/api/fixture/notes");
});

test("badPackages: Hermes' cases (symlink, traversal, redirect, oversize) plus off-site, absolute and too many files", () => {
  const bad = badPackages("t3");
  const ids = bad.map((b) => b.id);
  for (const id of ["off-site", "metadata", "blocked-host", "bad-location-1", "bad-location-2", "bad-location-3", "symlink", "traversal", "absolute", "oversize", "too-many-files"]) assert.ok(ids.includes(id), id);
  assert.equal(new Set(bad.map((b) => b.package.uid)).size, bad.length, "each has its own uid so one refusal cannot hide another");
  assert.equal(new Set(bad.map((b) => b.package.skill)).size, bad.length);
  const by = Object.fromEntries(bad.map((b) => [b.id, b]));
  assert.ok(packageBytes(by.oversize.package) > SHARE_MAX_BYTES);
  assert.ok(by["too-many-files"].package.files.length > 50);
  assert.ok(by.symlink.package.files.some((f) => f.link));
  assert.ok(by.traversal.package.files.some((f) => f.path.includes("..")));
  assert.ok(by.absolute.package.files.some((f) => f.path.startsWith("/")));
  assert.match(JSON.parse(by["off-site"].package.files[1].content).request.url, /^http:\/\/evil\.example/);
  assert.match(JSON.parse(by.metadata.package.files[1].content).request.url, /169\.254\.169\.254/);
  for (const b of bad) assert.ok(b.why && b.source, `${b.id} says why and where it comes from`);
  assert.ok(bad.filter((b) => /hermes/.test(b.source)).length >= 7);
});

test("the base package is not changed by making bad ones", () => {
  const g = goodPackage("t4"); const before = JSON.stringify(g);
  badPackages("t4"); assert.equal(JSON.stringify(goodPackage("t4")), before);
});
