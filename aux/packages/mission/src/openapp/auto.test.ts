// R101a: the shared auto-choice helpers (three-way real_browser, plain notes, browser command lines).
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserLineUrl, browserMode, noAnswerNote, notSetUpNote } from "./auto.ts";

test("real_browser is three-way: true real, false own, absent (or anything else) auto", () => {
  assert.equal(browserMode(true), "real");
  assert.equal(browserMode(false), "own");
  for (const v of [undefined, null, "yes", 1, 0]) assert.equal(browserMode(v), "auto");
});

test("the two notes are plain words that name the machine", () => {
  assert.equal(notSetUpNote("ryzen"), "The Trellis browser add-on is not set up on ryzen, so this opened in Trellis's own browser.");
  assert.equal(noAnswerNote("ryzen"), "The Trellis browser add-on did not answer on ryzen, so this opened in Trellis's own browser.");
});

test("a known browser line with one http(s) address gives that address", () => {
  const cases: Array<[string, string]> = [
    ["msedge.exe --profile-directory=Default --app=http://127.0.0.1:42003/", "http://127.0.0.1:42003/"],
    ["msedge --app=https://example.com/x", "https://example.com/x"],
    ['"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --app="http://127.0.0.1:42003/"', "http://127.0.0.1:42003/"],
    ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe --app=http://h:1/", "http://h:1/"],
    ["/usr/bin/chrome https://example.com/", "https://example.com/"],
    ["chrome.exe https://example.com/a", "https://example.com/a"],
    ["C:\\Tools\\Brave.EXE --new-window https://example.com/", "https://example.com/"],
    ["firefox -new-window http://localhost:3000", "http://localhost:3000"],
    ["chrome --app=http://a/ http://a/", "http://a/"],
  ];
  for (const [line, want] of cases) {
    assert.equal(browserLineUrl(line), want, line);
  }
});

test("other programs, lines with no address, several addresses and local files start as before (null)", () => {
  for (const line of ["notepad", "notepad.exe http://example.com/", "msedge.exe", "msedge.exe --profile-directory=Default", "chrome file:///C:/x/index.html", "chrome C:\\x\\index.html", "msedge --app=http://a/ http://b/", "", "   "]) {
    assert.equal(browserLineUrl(line), null, line);
  }
  assert.equal(browserLineUrl(undefined), null);
  assert.equal(browserLineUrl(42), null);
});
