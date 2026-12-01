// R81 (v0.11.2): start a desktop app by name. Name rules, the refused list, built-ins, Start-menu matching, and a launch through
// the fake layer whose new window the driver's snapshot then finds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeUia, fakeCalculator, fakeNotepad } from "./fake.ts";
import { DesktopDriver } from "./driver.ts";
import { launchDesktopApp, resolveDesktopApp } from "./launch.ts";
import { UiaError, type UiaStartApp } from "./types.ts";

const APPS: UiaStartApp[] = [
  { name: "Calculator", appId: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" },
  { name: "Word", appId: "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\Microsoft Office\\root\\Office16\\WINWORD.EXE" },
  { name: "Wordpad", appId: "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\wordpad.exe" },
  { name: "Visual Studio Code", appId: "{6D809377-6AF0-444B-8957-A3773F02200E}\\Microsoft VS Code\\Code.exe" },
  { name: "Visual Studio Installer", appId: "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\vs_installer.exe" },
  { name: "Slack", appId: "com.squirrel.slack.slack" },
  { name: "Excel", appId: "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\EXCEL.EXE" },
  { name: "Windows PowerShell", appId: "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe" },
  { name: "Command Prompt", appId: "Microsoft.WindowsCommandPrompt" },
  { name: "Task Manager", appId: "Microsoft.TaskManager" },
];

const ok = (name: string, apps: UiaStartApp[] = APPS) => {
  const r = resolveDesktopApp(name, apps);
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  return r.ok ? r.target : (undefined as never);
};
const bad = (name: string, apps: UiaStartApp[] = APPS) => {
  const r = resolveDesktopApp(name, apps);
  assert.equal(r.ok, false, `${name} should be refused`);
  return r.ok ? "" : r.message;
};

test("a name is plain words only: letters, digits, spaces and . - _ + &, at most 300 characters", () => {
  assert.match(bad(""), /which app/i);
  assert.match(bad("   "), /which app/i);
  assert.match(bad("a".repeat(301)), /300 characters/);
  assert.equal(resolveDesktopApp("a".repeat(300), APPS).ok, false); // 300 is allowed by length; it is just not an app
  assert.doesNotMatch(bad("a".repeat(300)), /300 characters/);
  assert.doesNotMatch(bad("a".repeat(121)), /characters/); // the old 60 and 120 limits are gone
  for (const n of ["C:\\Windows\\notepad.exe", "..\\notepad", "a/b", "notepad;calc", "note\"pad", "it's", "a:b", "x|y", "`calc`", "$env:x"]) assert.match(bad(n), /plain|letters/i, n);
  assert.equal(ok("Visual Studio Code").label, "Visual Studio Code");
  assert.equal(resolveDesktopApp("C++ Builder", APPS).ok, false); // allowed characters, just no such app
  assert.doesNotMatch(bad("C++ Builder"), /plain/);
});

test("shells and system tools are always refused, with the owner's wording", () => {
  for (const n of ["cmd", "CMD", "cmd.exe", "powershell", "PowerShell.exe", "pwsh", "wt", "Windows Terminal", "wscript", "cscript", "mshta", "regedit", "reg", "rundll32", "msiexec", "mmc", "taskmgr", "control"]) {
    assert.equal(bad(n), `Trellis does not start ${n}: shells and system tools are not allowed`, n);
  }
  for (const n of ["run.bat", "run.cmd", "x.ps1", "x.vbs", "x.js", "setup.msi", "SETUP.MSI"]) assert.match(bad(n), /shells and system tools are not allowed/, n);
  // refused even when the Start menu has it under its long name
  assert.match(bad("Windows PowerShell"), /shells and system tools are not allowed/);
  assert.match(bad("Command Prompt"), /shells and system tools are not allowed/);
  assert.match(bad("Task Manager"), /shells and system tools are not allowed/);
  // and when a short name lands on one of them
  assert.match(bad("Windows Power", APPS), /shells and system tools are not allowed/);
  assert.match(bad("manager", APPS), /shells and system tools are not allowed/);
});

test("built-ins start by file name, without needing the Start menu list", () => {
  const want: Record<string, string> = {
    notepad: "notepad.exe", Notepad: "notepad.exe", "notepad.exe": "notepad.exe", calc: "calc.exe", Calculator: "calc.exe", mspaint: "mspaint.exe", Paint: "mspaint.exe",
    explorer: "explorer.exe", "File Explorer": "explorer.exe", charmap: "charmap.exe", snippingtool: "SnippingTool.exe",
  };
  for (const [n, exe] of Object.entries(want)) {
    const t = ok(n, []);
    assert.equal(t.exe, exe, n);
    assert.equal(t.appId, undefined);
    assert.ok(t.title, `${n} has a title hint`);
  }
  // a built-in wins over a Start menu app of the same name
  assert.equal(ok("calculator").exe, "calc.exe");
});

test("Start menu apps: exact name, else one unique starts-with, else one unique contains", () => {
  assert.equal(ok("slack").appId, "com.squirrel.slack.slack");
  assert.equal(ok("SLACK").label, "Slack");
  assert.equal(ok("Word").label, "Word", "exact wins over Wordpad which also starts with it");
  assert.equal(ok("wordp").label, "Wordpad");
  assert.equal(ok("Studio Code").label, "Visual Studio Code");
  assert.equal(ok("exc").appId, "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\\EXCEL.EXE");
  assert.equal(ok("Word").title, "Word");
});

test("several matches are an error naming up to 5; none is an error naming up to 5 closest", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ name: `Acme Tool ${i}`, appId: `acme.${i}` }));
  const several = bad("acme", many);
  assert.match(several, /more than one/i);
  assert.equal((several.match(/Acme Tool \d/g) ?? []).length, 5);
  assert.match(bad("visual studio"), /Visual Studio Code/);
  assert.match(bad("visual studio"), /Visual Studio Installer/);
  const none = bad("zzzzqqq", many);
  assert.match(none, /no app/i);
  assert.ok((none.match(/Acme Tool \d/g) ?? []).length <= 5 && (none.match(/Acme Tool \d/g) ?? []).length >= 1);
  assert.match(bad("slak"), /Slack/, "closest first");
  assert.match(bad("anything", []), /no app/i);
});

test("launchDesktopApp starts a built-in through the layer and returns the new window, which the driver then finds", async () => {
  const uia = new FakeUia();
  uia.launchable["notepad.exe"] = () => fakeNotepad();
  const r = await launchDesktopApp(uia, "Notepad");
  assert.equal(r.app, "Notepad");
  assert.equal(r.window.process, "Notepad");
  assert.deepEqual(uia.calls, ["launch exe=notepad.exe"], "a built-in needs no Start menu list");
  const d = new DesktopDriver({ layer: () => uia, sleep: async () => undefined });
  const s = await d.snapshot({ name: r.window.title });
  assert.match(s.text, /Add New Tab|Document/);
  assert.equal(s.window.handle, r.window.handle);
});

test("launchDesktopApp picks an installed app from the layer's Start menu list and starts it by AppID", async () => {
  const uia = new FakeUia();
  // "Calculator" is a built-in, so the Start menu path uses a name that is only there
  const id = "Acme.NumberCruncher_1abc!App";
  uia.startApps = [...APPS, { name: "Number Cruncher", appId: id }];
  uia.launchable[id] = () => fakeCalculator();
  const r = await launchDesktopApp(uia, "cruncher");
  assert.equal(r.app, "Number Cruncher");
  assert.deepEqual(uia.calls, ["apps", `launch appId=${id}`]);
  const d = new DesktopDriver({ layer: () => uia, sleep: async () => undefined });
  const s = await d.snapshot({ name: r.window.title });
  assert.match(s.text, /num7Button/);
});

test("launchDesktopApp refuses before touching the layer, and says so plainly when nothing started", async () => {
  const uia = new FakeUia();
  uia.startApps = APPS;
  await assert.rejects(launchDesktopApp(uia, "cmd"), (e: UiaError) => e.code === "uia_not_supported" && /does not start cmd/.test(e.message));
  await assert.rejects(launchDesktopApp(uia, "nosuchapp"), (e: UiaError) => e.code === "uia_failed" && /no app/i.test(e.message));
  assert.ok(!uia.calls.some((c) => c.startsWith("launch")), "nothing was started");
  // a helper that started it but saw no window
  await assert.rejects(launchDesktopApp(uia, "notepad"), (e: UiaError) => e.code === "uia_no_window" && /no window appeared in 15 s/.test(e.message));
  // a layer without launch (an older helper)
  const old = { windows: async () => [] } as never;
  await assert.rejects(launchDesktopApp(old, "notepad"), (e: UiaError) => e.code === "uia_not_supported" && /cannot start apps/.test(e.message));
});
