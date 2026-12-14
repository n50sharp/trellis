// The shared auto-choice helpers (three-way real_browser, plain notes, browser command lines).
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserLineUrl, browserMode, noAnswerNote, notSetUpNote } from "./auto.ts";
import * as auto from "./auto.ts";

test("K7: real_browser true -> real, false -> own, absent or anything else -> auto", () => {
  assert.equal(browserMode(true), "real");
  assert.equal(browserMode(false), "own");
  for (const v of [undefined, null, "yes", 1, 0]) assert.equal(browserMode(v), "auto");
});

test("K7: addOnPaired says what the add-on says; null means this machine has no browser extension service", async () => {
  assert.equal(await auto.addOnPaired(() => true), true);
  assert.equal(await auto.addOnPaired(() => false), false);
  assert.equal(await auto.addOnPaired(() => null), null);
  assert.equal(await auto.addOnPaired(), null, "no node wiring in this process");
});

test("K7: tryRealTab: not paired -> the not-set-up note; no service -> nothing; neither one tries to open", async () => {
  let calls = 0;
  const open = async () => { calls++; return "tab"; };
  assert.deepEqual(await auto.tryRealTab({ paired: false, machine: "ryzen", open }), { note: notSetUpNote("ryzen") });
  assert.deepEqual(await auto.tryRealTab({ paired: null, machine: "ryzen", open }), {});
  assert.equal(calls, 0);
});

test("K7: tryRealTab: paired -> opens with the short wait; a failure or a silence is the no-answer note; a bad request is thrown", async () => {
  const waits: number[] = [];
  const ok = await auto.tryRealTab({ paired: true, machine: "ryzen", open: async (o: { waitMs: number }) => { waits.push(o.waitMs); return "tab"; } });
  assert.deepEqual(ok, { opened: "tab" });
  assert.deepEqual(waits, [auto.AUTO_OPEN_TAB_WAIT_MS]);
  const failed = await auto.tryRealTab({ paired: true, machine: "ryzen", open: async () => { throw Object.assign(new Error("did not connect"), { code: "E_UNAVAILABLE" }); } });
  assert.deepEqual(failed, { note: noAnswerNote("ryzen") });
  const hold = setTimeout(() => {}, 2000);
  const silent = await auto.tryRealTab({ paired: true, machine: "ryzen", totalMs: 30, open: () => new Promise<string>(() => {}) });
  clearTimeout(hold);
  assert.deepEqual(silent, { note: noAnswerNote("ryzen") });
  await assert.rejects(auto.tryRealTab({ paired: true, machine: "ryzen", open: async () => { throw Object.assign(new Error("bad address"), { code: "E_BAD_REQUEST" }); } }), /bad address/);
});

test("the two notes are plain words that name the machine", () => {
  assert.equal(notSetUpNote("ryzen"), "The Kheira browser add-on is not set up on ryzen, so this opened in Kheira's own browser.");
  assert.equal(noAnswerNote("ryzen"), "The Kheira browser add-on did not answer on ryzen, so this opened in Kheira's own browser.");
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

// ---- a browser line with --app-id, --app=URL or an address is a browser app ----
import { appWindowMarker, browserAppLine } from "./auto.ts";

test("R107: msedge --profile-directory=Default --app-id=abc is a browser app with that id and no address", () => {
  assert.deepEqual(browserAppLine("msedge --profile-directory=Default --app-id=abc"), { url: null, appId: "abc" });
  // the Start-menu shortcut of an installed Edge app starts msedge_proxy.exe, which is the same browser
  assert.deepEqual(browserAppLine('"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe" --profile-directory="Profile 1" --app-id=pjkljhegncpnkpknbcohdijeoejaedia --app-url=http://x/'), { url: null, appId: "pjkljhegncpnkpknbcohdijeoejaedia" });
  assert.deepEqual(browserAppLine('"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --app-id=pjkl --profile-directory="Profile 1"'), { url: null, appId: "pjkl" });
  assert.deepEqual(browserAppLine("chrome.exe --app-id=zzz"), { url: null, appId: "zzz" });
});

test("R107: --app=URL and a bare address are browser apps with that address; browserLineUrl still gives only the address", () => {
  assert.deepEqual(browserAppLine("msedge --app=https://x.example/a"), { url: "https://x.example/a", appId: null });
  assert.deepEqual(browserAppLine("chrome https://x.example/"), { url: "https://x.example/", appId: null });
  assert.equal(browserLineUrl("msedge --profile-directory=Default --app-id=abc"), null, "R101a: an app-id line has no address to open");
});

test("R107: a program, a bare browser, a local file and a non-browser are not browser apps", () => {
  for (const line of ["notepad", "msedge.exe", "msedge.exe --profile-directory=Default", "chrome file:///C:/x/index.html", "notepad --app-id=abc", "", "  ", undefined, 7]) assert.equal(browserAppLine(line), null, String(line));
});

test("R107: the marker address the node hands the add-on says 'attach the app window opened since then'", () => {
  const u = new URL(appWindowMarker(1234.9, "ab c"));
  assert.equal(u.protocol, "https:");
  assert.equal(u.hostname, "kheira-app-window.invalid");
  assert.equal(u.searchParams.get("since"), "1234");
  assert.equal(u.searchParams.get("app"), "ab c");
  assert.equal(u.searchParams.get("start"), null, "no start address, no start parameter");
});

test("D72: the marker carries the app's start address, encoded, so the add-on can tell its window", () => {
  const start = "https://app.example/start?x=1&y=a b";
  const m = appWindowMarker(10, "abc", start);
  assert.ok(m.endsWith(`&start=${encodeURIComponent(start)}`), m);
  const u = new URL(m);
  assert.equal(u.searchParams.get("start"), start);
  assert.equal(u.searchParams.get("app"), "abc");
  assert.equal(u.searchParams.get("y"), null, "the start address's own query does not leak into the marker's");
  assert.equal(new URL(appWindowMarker(10, null, start)).searchParams.get("start"), start);
  assert.equal(new URL(appWindowMarker(10, "abc", null)).searchParams.get("start"), null);
});
