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

// D104 (B8/B5): an add-on tab never ends up named by a bare address or URL: the real title, else the site's name in words
test("D104 appDisplayName friendly: the page title wins, and a title that is only an address gives the site's name, never an address", () => {
  assert.equal(appDisplayName({ title: "127.0.0.1:47811/late-title", pageTitle: "Kheira Late Title Notes", url: "http://127.0.0.1:47811/late-title", friendly: true }), "Kheira Late Title Notes");
  assert.equal(appDisplayName({ title: "example.org", url: "https://example.org/", friendly: true }), "Example");
  assert.equal(appDisplayName({ title: "www.nytimes.com", url: "https://www.nytimes.com/section", friendly: true }), "Nytimes");
  assert.equal(appDisplayName({ title: "bbc.co.uk", url: "https://www.bbc.co.uk/news", friendly: true }), "Bbc");
  assert.equal(appDisplayName({ title: "ngom-virtualbox.taile6e66b.ts.net", url: "https://ngom-virtualbox.taile6e66b.ts.net/", friendly: true }), "Ngom Virtualbox");
  assert.equal(appDisplayName({ title: "127.0.0.1:47811", url: "http://127.0.0.1:47811/late-title", friendly: true }), "Local app on port 47811");
  assert.equal(appDisplayName({ url: "http://localhost/", friendly: true }), "Local app");
  for (const o of [{ url: "http://127.0.0.1:47811" }, { title: "http://127.0.0.1:47811", url: "http://127.0.0.1:47811/x" }, { url: "https://example.org/a" }]) {
    assert.equal(looksLikeAddress(appDisplayName({ ...o, friendly: true })), false, JSON.stringify(o));
    assert.ok(!/^https?:/i.test(appDisplayName({ ...o, friendly: true })));
  }
  // without the option the older rule (the host) is unchanged
  assert.equal(appDisplayName({ title: "127.0.0.1:47811", url: "http://127.0.0.1:47811/x" }), "127.0.0.1:47811");
});
