// v1.4.0 cu8 (design 6.2, 6.3; 11b Q4, Q8): the per-app approval of the Windows desktop. Real files in a temp dir, the real
// fake UIA layer (fake.ts) with a program identity added the way the newer helper reports it (appInfo).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeUia, FakeWindowState, fakeNotepad } from "./fake.ts";
import type { UiaWindow } from "./types.ts";
import { appIdentity, DesktopConsent, fileConsentStore, isShellOrSystemTool, memoryConsentStore, type ConsentAsk, type ConsentChoice, type UiaAppInfo } from "./consent.ts";

const NOTEPAD_AUMID = "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App";

class IdUia extends FakeUia {
  readonly info = new Map<string, UiaAppInfo>();
  async appInfo(win: UiaWindow): Promise<UiaAppInfo | undefined> {
    return this.info.get(win.handle);
  }
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "trellis-cu8-"));
}

/** A consent with a scripted owner: each ask takes the next answer (default: allow for this mission). */
function rig(o: { answers?: ConsentChoice[]; missionOf?: (a: string) => string | undefined; file?: string } = {}) {
  const uia = new IdUia();
  const pad = fakeNotepad();
  uia.addWindow(pad);
  uia.info.set(pad.win.handle, { aumid: NOTEPAD_AUMID, name: "Notepad" });
  const asks: ConsentAsk[] = [];
  const answers = [...(o.answers ?? [])];
  const store = o.file ? fileConsentStore(o.file) : memoryConsentStore();
  const consent = new DesktopConsent({
    store,
    ask: async (q) => (asks.push(q), { choice: answers.shift() ?? "mission" }),
    missionOf: o.missionOf ?? ((a) => (a === "a1" ? "m1" : a === "a2" ? "m2" : undefined)),
    now: () => Date.parse("2026-12-20T10:00:00Z"),
  });
  return { uia, pad, asks, store, consent, check: (agentId: string, win: UiaWindow = pad.win, foreground = false) => consent.check({ agentId, layer: uia, win, foreground }) };
}

test("the first act of a mission on an app asks once: 'Let Kheira use Notepad?' with this mission / always / no", async () => {
  const t = rig();
  const first = await t.check("a1");
  assert.equal(first.ok, true);
  assert.equal(t.asks.length, 1);
  assert.equal(t.asks[0]!.kind, "use");
  assert.equal(t.asks[0]!.question, "Let Kheira use Notepad?");
  assert.deepEqual(t.asks[0]!.choices, ["mission", "always", "no"]);
  assert.equal(t.asks[0]!.agentId, "a1", "the ask goes to the chat of the agent that acts (its mission's chat)");
  assert.equal((await t.check("a1")).ok, true);
  assert.equal(t.asks.length, 1, "the same mission does not ask again for the same app");
  assert.equal((await t.check("a2")).ok, true);
  assert.equal(t.asks.length, 2, "another mission asks again");
  assert.equal(t.store.list().length, 0, "'Allow for this mission' is not stored");
});

test("outside a mission the yes belongs to that agent's chat, not to every agent", async () => {
  const t = rig({ missionOf: () => undefined });
  assert.equal((await t.check("solo1")).ok, true);
  assert.equal((await t.check("solo1")).ok, true);
  assert.equal(t.asks.length, 1);
  assert.equal((await t.check("solo2")).ok, true);
  assert.equal(t.asks.length, 2);
});

test("app identity: the package AUMID, else the full exe path; never the name or the window title", () => {
  const win: UiaWindow = { handle: "1", title: "Notepad", className: "Notepad", pid: 5, process: "Notepad" };
  assert.deepEqual(appIdentity({ aumid: NOTEPAD_AUMID, name: "Notepad" }, win), { app_id: `aumid:${NOTEPAD_AUMID.toLowerCase()}`, kind: "aumid", name: "Notepad" });
  assert.deepEqual(appIdentity({ exePath: "C:/Program Files/Notepad++/notepad++.exe" }, win), { app_id: "exe:c:\\program files\\notepad++\\notepad++.exe", kind: "exe", name: "notepad++" });
  assert.equal(appIdentity({ exePath: "C:\\Tools\\..\\Windows\\evil.exe" }, win), undefined, "no .. in a path");
  assert.equal(appIdentity({ exePath: "notepad.exe" }, win), undefined, "a bare file name is a name, not an identity");
  assert.equal(appIdentity({ aumid: "Notepad" }, win), undefined, "an AUMID that is not a package's (Name_publisherid!App) is not trusted");
  assert.equal(appIdentity({ name: "Notepad" }, win), undefined, "a name alone never identifies an app");
  assert.equal(appIdentity(undefined, win), undefined);
  // the aumid wins over the exe path (a packaged app's exe lives under WindowsApps and changes with each update)
  assert.equal(appIdentity({ aumid: NOTEPAD_AUMID, exePath: "C:\\Program Files\\WindowsApps\\x\\Notepad.exe" }, win)!.kind, "aumid");
});

test("two programs with the same name are two apps: a yes for one is not a yes for the other", async () => {
  const t = rig();
  const fake = new FakeWindowState({ handle: "666", title: "Untitled - Notepad", className: "Notepad", pid: 666, process: "Notepad" });
  t.uia.addWindow(fake);
  t.uia.info.set("666", { exePath: "C:\\Users\\owner\\Downloads\\Notepad.exe", name: "Notepad" });
  assert.equal((await t.check("a1")).ok, true);
  assert.equal((await t.check("a1", fake.win)).ok, true);
  assert.equal(t.asks.length, 2, "same name and title, other program file: asked again");
});

test("'No' refuses only that request: nothing is remembered, the next act asks again", async () => {
  const t = rig({ answers: ["no", "mission"] });
  const no = await t.check("a1");
  assert.equal(no.ok, false);
  assert.equal(no.ok ? "" : no.code, "approval_denied");
  assert.match(no.ok ? "" : no.message, /said no to Kheira using Notepad/);
  assert.equal(t.store.list().length, 0);
  assert.equal((await t.check("a1")).ok, true);
  assert.equal(t.asks.length, 2, "asked again after a no");
});

test("'Always' is stored in the file; later missions (and a restarted node) do not ask", async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, "desktop-apps.json");
    const t = rig({ answers: ["always"], file });
    assert.equal((await t.check("a1")).ok, true);
    assert.equal(t.asks.length, 1);
    assert.equal((await t.check("a2")).ok, true);
    assert.equal(t.asks.length, 1, "another mission does not ask: Always covers it");
    const rows = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(rows, { v: 1, apps: [{ app_id: `aumid:${NOTEPAD_AUMID.toLowerCase()}`, name: "Notepad", kind: "aumid", since: "2026-12-20T10:00:00.000Z", by: "mission:m1" }] });
    // a new node process: a fresh consent on the same file
    const again = rig({ file });
    assert.equal((await again.check("a9")).ok, true);
    assert.equal(again.asks.length, 0, "the stored Always survives a restart");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the store lists and forgets an app (Ask again); after that the next mission asks", async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, "sub", "desktop-apps.json");
    const t = rig({ answers: ["always"], file });
    await t.check("a1");
    const listed = t.store.list();
    assert.equal(listed.length, 1);
    assert.deepEqual(Object.keys(listed[0]!).sort(), ["app_id", "by", "kind", "name", "since"]);
    assert.equal(t.store.forget("aumid:nothing"), false, "an unknown app id forgets nothing");
    assert.equal(t.store.forget(listed[0]!.app_id), true);
    assert.deepEqual(t.store.list(), []);
    assert.equal((await t.check("a2")).ok, true);
    assert.equal(t.asks.length, 2, "Ask again: the next mission asks");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a broken store file means no Always (it asks); typed text is never in the file", async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, "desktop-apps.json");
    fs.writeFileSync(file, "{not json");
    const t = rig({ file, answers: ["always"] });
    assert.deepEqual(t.store.list(), []);
    assert.equal((await t.check("a1")).ok, true);
    assert.equal(t.asks.length, 1);
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /hunter2|text/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("foreground asks a second time, once per mission per app, and is never covered by Always", async () => {
  const t = rig({ answers: ["always", "mission"] });
  assert.equal((await t.check("a1", t.pad.win, true)).ok, true);
  assert.deepEqual(t.asks.map((a) => a.kind), ["use", "foreground"], "first the app, then the separate foreground yes");
  assert.deepEqual(t.asks[1]!.choices, ["mission", "no"], "no Always for foreground");
  assert.match(t.asks[1]!.question, /front/);
  assert.equal((await t.check("a1", t.pad.win, true)).ok, true);
  assert.equal(t.asks.length, 2, "once per mission per app");
  assert.equal((await t.check("a2", t.pad.win)).ok, true);
  assert.equal(t.asks.length, 2, "Always covers background use in another mission");
  assert.equal((await t.check("a2", t.pad.win, true)).ok, true);
  assert.deepEqual(t.asks.map((a) => a.kind), ["use", "foreground", "foreground"], "but foreground asks again in that mission");
});

test("an 'always' answer to the foreground ask is kept for this mission only; a no refuses that request", async () => {
  const t = rig({ answers: ["mission", "always", "no"] });
  assert.equal((await t.check("a1", t.pad.win, true)).ok, true);
  assert.equal(t.store.list().length, 0, "foreground is never stored");
  const r = await t.check("a2", t.pad.win, true);
  assert.equal(r.ok, false);
  assert.equal(r.ok ? "" : r.code, "approval_denied");
});

test("fixed refusals: shells and system tools, elevated apps, the secure desktop, Kheira's own windows; no ask opens them", async () => {
  const t = rig({ answers: ["always", "always", "always", "always", "always", "always"] });
  const add = (w: UiaWindow, info?: UiaAppInfo) => {
    t.uia.addWindow(new FakeWindowState(w));
    if (info) t.uia.info.set(w.handle, info);
    return w;
  };
  const shells = [
    add({ handle: "s1", title: "Administrator: x", className: "ConsoleWindowClass", pid: 11, process: "cmd" }),
    add({ handle: "s2", title: "Windows PowerShell", className: "ConsoleWindowClass", pid: 12, process: "powershell" }),
    add({ handle: "s3", title: "Registry Editor", className: "RegEdit_RegEdit", pid: 13, process: "regedit" }),
    add({ handle: "s4", title: "Terminal", className: "CASCADIA_HOSTING_WINDOW_CLASS", pid: 14, process: "WindowsTerminal" }, { aumid: "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App", name: "Terminal" }),
    add({ handle: "s5", title: "x", className: "x", pid: 15, process: "renamed" }, { exePath: "C:\\Windows\\System32\\taskmgr.exe" }),
  ];
  for (const w of shells) {
    const r = await t.check("a1", w);
    assert.equal(r.ok ? "" : r.code, "app_refused", w.process);
    assert.match(r.ok ? "" : r.message, /shells and system tools/);
  }
  const own = [
    add({ handle: "k1", title: "Kheira beta · Operation - Google Chrome", className: "Chrome_WidgetWin_1", pid: 21, process: "chrome" }, { exePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" }),
    add({ handle: "k2", title: "trellisd", className: "x", pid: 22, process: "trellisd" }),
  ];
  for (const w of own) {
    const r = await t.check("a1", w);
    assert.equal(r.ok ? "" : r.code, "app_refused", w.title);
    assert.match(r.ok ? "" : r.message, /Kheira's own/);
  }
  const elevated = new FakeWindowState({ handle: "e1", title: "Admin tool", className: "x", pid: 31, process: "admintool" });
  elevated.elevated = true;
  t.uia.addWindow(elevated);
  t.uia.info.set("e1", { exePath: "C:\\Tools\\admintool.exe" });
  const el = await t.check("a1", elevated.win);
  assert.equal(el.ok ? "" : el.code, "uia_elevated");
  t.uia.consentPrompt = true;
  const sec = await t.check("a1");
  assert.equal(sec.ok ? "" : sec.code, "secure_desktop");
  assert.equal(t.asks.length, 0, "not one ask was opened for any of them");
  assert.equal(t.store.list().length, 0);
});

test("the launch.ts shell list is the one used (no second copy): names, Start menu names and file names", () => {
  for (const n of ["cmd", "cmd.exe", "PowerShell", "pwsh", "Windows Terminal", "Task Manager", "regedit.exe", "mmc"]) assert.equal(isShellOrSystemTool(n), true, n);
  for (const n of ["Notepad", "mspaint", "chrome", "", "a/b"]) assert.equal(isShellOrSystemTool(n), false, n);
});

test("a window whose program Kheira cannot tell (older helper): the yes covers this running copy for the mission, never Always", async () => {
  const t = rig({ answers: ["always"] });
  t.uia.info.clear();
  assert.equal((await t.check("a1")).ok, true);
  assert.deepEqual(t.asks[0]!.choices, ["mission", "no"], "no Always without a program identity");
  assert.match(t.asks[0]!.question, /cannot tell which program/);
  assert.equal(t.store.list().length, 0, "nothing stored");
  assert.equal((await t.check("a1")).ok, true);
  assert.equal(t.asks.length, 1, "same running copy, same mission: no second ask");
  const other = new FakeWindowState({ handle: "201", title: "x - Notepad", className: "Notepad", pid: 9002, process: "Notepad" });
  t.uia.addWindow(other);
  assert.equal((await t.check("a1", other.win)).ok, true);
  assert.equal(t.asks.length, 2, "another copy (another process) asks: the name does not decide");
});

test("an ask that fails is a no", async () => {
  const uia = new IdUia();
  const pad = fakeNotepad();
  uia.addWindow(pad);
  uia.info.set(pad.win.handle, { aumid: NOTEPAD_AUMID, name: "Notepad" });
  const c = new DesktopConsent({ store: memoryConsentStore(), ask: async () => { throw new Error("core down"); } });
  const r = await c.check({ agentId: "a1", layer: uia, win: pad.win });
  assert.equal(r.ok ? "" : r.code, "approval_denied");
  assert.match(r.ok ? "" : r.message, /core down/);
});
