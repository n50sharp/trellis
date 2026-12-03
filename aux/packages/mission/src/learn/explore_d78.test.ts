// D78: the add-on's snapshot text read as an explore view, and what exploring may do with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { exploreCheck, exploreViewFromText } from "./explore.ts";

const TEXT = `Page: God's Eye View
URL: http://127.0.0.1:42003/map
Viewport: 1280x720 CSS px (x and y clicks use these units)

Headings:
## Fleet

Interactive elements:
[e1] link "Machines"
[e2] button "Delete all" (disabled)
[e3] searchbox "Search machines"
[e4] textbox "Sensitive field"
[e5] link "report.pdf"
`;
const ORIGIN = "http://127.0.0.1:42003";

test("exploreViewFromText parses page, url, viewport and refs", () => {
  const v = exploreViewFromText(TEXT);
  assert.equal(v.url, "http://127.0.0.1:42003/map");
  assert.equal(v.title, "God's Eye View");
  assert.deepEqual(v.viewport, { w: 1280, h: 720 });
  assert.deepEqual(v.refs.map((r) => [r.ref, r.role, r.name]), [
    ["e1", "link", "Machines"],
    ["e2", "button", "Delete all"],
    ["e3", "searchbox", "Search machines"],
    ["e4", "textbox", "Sensitive field"],
    ["e5", "link", "report.pdf"],
  ]);
  assert.equal(v.refs[3]!.sensitive, true);
  assert.ok(!v.refs[0]!.sensitive);
});

test("fallback url/title only fill what the text lacks", () => {
  const full = exploreViewFromText(TEXT, { url: "http://other/", title: "Other" });
  assert.equal(full.url, "http://127.0.0.1:42003/map");
  assert.equal(full.title, "God's Eye View");
  const bare = exploreViewFromText('[e1] button "Go"', { url: "http://other/", title: "Other" });
  assert.equal(bare.url, "http://other/");
  assert.equal(bare.title, "Other");
});

test("escaped quotes in names are unescaped", () => {
  const v = exploreViewFromText('[e1] button "Say \\"hi\\""');
  assert.equal(v.refs[0]!.name, 'Say "hi"');
});

test("exploreCheck on the add-on view", () => {
  const view = exploreViewFromText(TEXT);
  const ctx = { view, appOrigin: ORIGIN };
  assert.deepEqual(exploreCheck({ kind: "click", ref: "e1" }, ctx), { ok: true });
  const del = exploreCheck({ kind: "click", ref: "e2" }, ctx);
  assert.equal(del.ok, false);
  assert.match(del.ok ? "" : del.reason, /delete/i);
  assert.deepEqual(exploreCheck({ kind: "type", ref: "e3", text: "fleet" }, ctx), { ok: true });
  assert.equal(exploreCheck({ kind: "type", ref: "e4", text: "fleet" }, ctx).ok, false);
  const file = exploreCheck({ kind: "click", ref: "e5" }, ctx);
  assert.equal(file.ok, false);
  assert.match(file.ok ? "" : file.reason, /download/i);
  assert.equal(exploreCheck({ kind: "click", ref: "e99" }, ctx).ok, false);
});
