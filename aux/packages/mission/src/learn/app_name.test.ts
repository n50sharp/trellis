// D74 / D78: the app's real name for a learned skill.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appDisplayName, looksLikeAddress } from "./app_name.ts";

test("looksLikeAddress: addresses", () => {
  for (const t of ["127.0.0.1:42003", "http://127.0.0.1:42003/", "ngom-virtualbox.taile6e66b.ts.net", "localhost:3000", "[::1]:8080"]) assert.equal(looksLikeAddress(t), true, t);
});

test("looksLikeAddress: real names", () => {
  for (const t of ["God's Eye View", "Mission Control", "Orders - Acme", ""]) assert.equal(looksLikeAddress(t), false, JSON.stringify(t));
});

test("appDisplayName: the given name wins", () => {
  assert.equal(appDisplayName({ given: "God's Eye View", title: "127.0.0.1:42003" }), "God's Eye View");
});

test("appDisplayName: a non-address title is used", () => {
  assert.equal(appDisplayName({ title: "Orders - Acme" }), "Orders - Acme");
  assert.equal(appDisplayName({ pageTitle: "Orders - Acme" }), "Orders - Acme");
});

test("appDisplayName: the owner's cases", () => {
  assert.equal(appDisplayName({ title: "127.0.0.1:42003", pageTitle: "God's Eye View" }), "God's Eye View");
  assert.equal(appDisplayName({ title: "ngom-virtualbox.taile6e66b.ts.net", pageTitle: "Mission Control" }), "Mission Control");
});

test("appDisplayName: only address titles falls back to the host of the url", () => {
  assert.equal(appDisplayName({ title: "127.0.0.1:42003", pageTitle: "127.0.0.1:42003", url: "http://127.0.0.1:42003/x" }), "127.0.0.1:42003");
});

test("appDisplayName: at most 60 characters", () => {
  const long = "A".repeat(100);
  assert.equal(appDisplayName({ given: long }).length, 60);
  assert.equal(appDisplayName({ title: long }).length, 60);
  assert.ok(appDisplayName({ title: "127.0.0.1:1", url: `http://${"h".repeat(100)}.example.com/` }).length <= 60);
});
