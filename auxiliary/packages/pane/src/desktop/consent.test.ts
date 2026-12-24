// v1.4.0 cu40: what Kheira never touches on the Windows desktop (windowRefusal), the identity of an app, and the file behind the
// allowed-apps list (cu8e). Real files in a temp dir, the fake UIA layer (fake.ts) with a program identity added the way the newer
// helper reports it (appInfo).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeUia, FakeWindowState, fakeNotepad } from "./fake.ts";
import type { UiaWindow } from "./types.ts";
import { appIdentity, fileConsentStore, isShellOrSystemTool, windowRefusal, type AllowedApp, type UiaAppInfo } from "./consent.ts";

const NOTEPAD_AUMID = "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App";

class IdUia extends FakeUia {
  readonly info = new Map<string, UiaAppInfo>();
  async appInfo(win: UiaWindow): Promise<UiaAppInfo | undefined> {
    return this.info.get(win.handle);
  }
}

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

test("fixed refusals: shells and system tools, elevated apps, the secure desktop, Kheira's own windows; an ordinary app is not refused", async () => {
  const uia = new IdUia();
  const pad = uia.addWindow(fakeNotepad());
  uia.info.set(pad.win.handle, { aumid: NOTEPAD_AUMID, name: "Notepad" });
  assert.equal(await windowRefusal(uia, pad.win), undefined, "Notepad");
  const add = (w: UiaWindow, info?: UiaAppInfo) => {
    uia.addWindow(new FakeWindowState(w));
    if (info) uia.info.set(w.handle, info);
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
    const r = await windowRefusal(uia, w);
    assert.equal(r?.code, "app_refused", w.process);
    assert.match(r?.message ?? "", /shells and system tools/);
  }
  const own = [
    add({ handle: "k1", title: "Kheira beta · Operation - Google Chrome", className: "Chrome_WidgetWin_1", pid: 21, process: "chrome" }, { exePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" }),
    add({ handle: "k2", title: "trellisd", className: "x", pid: 22, process: "trellisd" }),
  ];
  for (const w of own) {
    const r = await windowRefusal(uia, w);
    assert.equal(r?.code, "app_refused", w.title);
    assert.match(r?.message ?? "", /Kheira's own/);
  }
  const elevated = new FakeWindowState({ handle: "e1", title: "Admin tool", className: "x", pid: 31, process: "admintool" });
  elevated.elevated = true;
  uia.addWindow(elevated);
  uia.info.set("e1", { exePath: "C:\\Tools\\admintool.exe" });
  const el = await windowRefusal(uia, elevated.win);
  assert.equal(el?.code, "uia_elevated");
  uia.consentPrompt = true;
  const sec = await windowRefusal(uia, pad.win);
  assert.equal(sec?.code, "secure_desktop");
});

test("the launch.ts shell list is the one used (no second copy): names, Start menu names and file names", () => {
  for (const n of ["cmd", "cmd.exe", "PowerShell", "pwsh", "Windows Terminal", "Task Manager", "regedit.exe", "mmc"]) assert.equal(isShellOrSystemTool(n), true, n);
  for (const n of ["Notepad", "mspaint", "chrome", "", "a/b"]) assert.equal(isShellOrSystemTool(n), false, n);
});

const NOTEPAD: AllowedApp = { app_id: `aumid:${NOTEPAD_AUMID.toLowerCase()}`, name: "Notepad", kind: "aumid", since: "2026-12-20T10:00:00.000Z", by: "mission:m1" };

function withFile(f: (file: string) => void, ...sub: string[]): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-cu8-"));
  try {
    f(path.join(dir, ...sub, "desktop-apps.json"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the store keeps an allowed app in the file, once, and a restarted node reads it", () => {
  withFile((file) => {
    const store = fileConsentStore(file);
    assert.equal(store.has(NOTEPAD.app_id), false);
    store.allow({ ...NOTEPAD, typed: "hunter2" } as AllowedApp);
    store.allow({ ...NOTEPAD, by: "mission:m2" });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 1, apps: [NOTEPAD] }, "the first row stays, with its five fields only");
    const again = fileConsentStore(file);
    assert.equal(again.has(NOTEPAD.app_id), true);
    assert.deepEqual(again.list(), [NOTEPAD]);
  });
});

test("the store lists and forgets an app; an unknown app id forgets nothing", () => {
  withFile((file) => {
    const store = fileConsentStore(file);
    store.allow(NOTEPAD);
    assert.equal(store.forget("aumid:nothing"), false);
    assert.deepEqual(store.list(), [NOTEPAD]);
    assert.equal(store.forget(NOTEPAD.app_id), true);
    assert.deepEqual(store.list(), []);
    assert.equal(store.has(NOTEPAD.app_id), false);
  }, "sub");
});

test("a broken store file lists nothing, and the next allow writes a good one", () => {
  withFile((file) => {
    fs.writeFileSync(file, "{not json");
    const store = fileConsentStore(file);
    assert.deepEqual(store.list(), []);
    assert.equal(store.has(NOTEPAD.app_id), false);
    store.allow(NOTEPAD);
    assert.deepEqual(store.list(), [NOTEPAD]);
  });
});
