// R81 (v0.11.2): start a desktop app by name. Name rules, the refused list, built-ins, Start-menu matching, and a launch through
// the fake layer whose new window the driver's snapshot then finds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeUia, fakeCalculator, fakeNotepad } from "./fake.ts";
import { DesktopDriver } from "./driver.ts";
import { launchDesktopApp, launchRequest, resolveDesktopApp } from "./launch.ts";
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
  for (const n of ["..\\notepad", "a/b", "notepad;calc", "note\"pad", "it's", "a:b", "x|y", "`calc`", "$env:x"]) assert.match(bad(n), /plain|letters/i, n);
  assert.equal(ok("Visual Studio Code").label, "Visual Studio Code");
  assert.equal(resolveDesktopApp("C++ Builder", APPS).ok, false); // allowed characters, just no such app
  assert.doesNotMatch(bad("C++ Builder"), /plain/);
});

test("shells and system tools are always refused, with the owner's wording", () => {
  for (const n of ["cmd", "CMD", "cmd.exe", "powershell", "PowerShell.exe", "pwsh", "wt", "Windows Terminal", "wscript", "cscript", "mshta", "regedit", "reg", "rundll32", "msiexec", "mmc", "taskmgr", "control"]) {
    assert.equal(bad(n), `Kheira does not start ${n}: shells and system tools are not allowed`, n);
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

// R98 (v0.11.4): a full command line (program path + arguments) is the second accepted form.
const EDGE = '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe"  --profile-directory=Default --app-id=cagcpofgmfbfdehfkafpopabcdiepcok --app-url=http://127.0.0.1:42003/ --app-launch-source=4';
const EDGE_EXE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe";

test("R98: the owner's Edge app line parses to the exe and its four arguments", () => {
  const t = ok(EDGE);
  assert.equal(t.path, EDGE_EXE);
  assert.deepEqual(t.args, ["--profile-directory=Default", "--app-id=cagcpofgmfbfdehfkafpopabcdiepcok", "--app-url=http://127.0.0.1:42003/", "--app-launch-source=4"]);
  assert.equal(t.label, "msedge_proxy");
  assert.deepEqual(launchRequest(t), { exe: EDGE_EXE, args: t.args });
});

test("R98: an unquoted path without spaces, a path alone, and quoted arguments with spaces", () => {
  const a = ok("C:\\Tools\\app.exe -x 1");
  assert.deepEqual([a.path, a.args], ["C:\\Tools\\app.exe", ["-x", "1"]]);
  const b = ok("D:\\Apps\\Thing.EXE");
  assert.deepEqual([b.path, b.args], ["D:\\Apps\\Thing.EXE", []]);
  const c = ok('"C:\\My Apps\\a.exe" --name "two words" "--k=a b" "say \\"hi\\""');
  assert.deepEqual(c.args, ["--name", "two words", "--k=a b", 'say "hi"']);
});

test("R98: shells and system tools stay refused by file name, in a path too", () => {
  for (const line of ["C:\\Windows\\System32\\cmd.exe /c dir", '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -File x.ps1', "C:\\Windows\\regedit.exe", "C:\\x\\run.bat"]) {
    const r = resolveDesktopApp(line, APPS);
    assert.equal(r.ok, false, line);
    assert.match((r as { message: string }).message, /shells and system tools/, line);
  }
});

test("R98: a relative path, a non-exe, a bad quote and a too long line are refused", () => {
  for (const line of ['"notepad.exe" a', '"..\\x\\a.exe" a', '"C:\\a\\b.txt" a', '"C:\\a\\b.exe a', "C:\\a\\..\\b.exe"]) assert.equal(resolveDesktopApp(line, APPS).ok, false, line);
  assert.match(bad('"..\\x\\a.exe" a'), /full path/i);
  assert.match(bad("C:\\a\\" + "b".repeat(300) + ".exe"), /300 characters/);
  assert.equal(resolveDesktopApp("C:\\a\\" + "b".repeat(290) + ".exe", APPS).ok, true, "just under the limit is fine");
});

test("R98: a plain name is unchanged", () => {
  assert.equal(ok("notepad").exe, "notepad.exe");
  assert.equal(ok("notepad").path, undefined);
  assert.equal(ok("slack").appId, "com.squirrel.slack.slack");
});

test("R98: launchDesktopApp starts a command line with no Start menu list and the layer gets the exe and its arguments", async () => {
  const uia = new FakeUia();
  uia.launchable[EDGE_EXE.toLowerCase()] = () => fakeNotepad();
  const r = await launchDesktopApp(uia, EDGE);
  assert.equal(r.app, "msedge_proxy");
  assert.deepEqual(uia.calls, [`launch exe=${EDGE_EXE}`]);
  await assert.rejects(launchDesktopApp(uia, "C:\\Windows\\System32\\cmd.exe /c dir"), (e: UiaError) => e.code === "uia_not_supported");
  assert.equal(uia.calls.length, 1, "the refused line never reached the layer");
});

// ---- D67 (Kheira v1.0.1): extra arguments for a program line (a browser started ON an address) ----
const BROWSER_EXE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

test("D67: launchDesktopApp adds extra arguments after the program line's own; a long address is fine (it is an argument, not the name)", async () => {
  const uia = new FakeUia();
  uia.launchable[BROWSER_EXE.toLowerCase()] = () => fakeNotepad();
  const long = "https://accounts.example.com/signin?next=" + "a".repeat(900);
  await launchDesktopApp(uia, `"${BROWSER_EXE}" --profile-directory=Default`, { args: [long] });
  assert.deepEqual(uia.launches, [{ exe: BROWSER_EXE, args: ["--profile-directory=Default", long] }]);
});

test("D67: extra arguments are refused for a plain name or Start-menu app, and a control character or a huge total is refused", async () => {
  const uia = new FakeUia();
  uia.launchable[BROWSER_EXE.toLowerCase()] = () => fakeNotepad();
  await assert.rejects(launchDesktopApp(uia, "notepad", { args: ["x"] }), (e: UiaError) => e.code === "uia_not_supported" && /extra arguments/.test(e.message));
  await assert.rejects(launchDesktopApp(uia, `"${BROWSER_EXE}"`, { args: ["a\u0001b"] }), (e: UiaError) => e.code === "uia_failed");
  await assert.rejects(launchDesktopApp(uia, `"${BROWSER_EXE}"`, { args: ["x".repeat(9000)] }), (e: UiaError) => e.code === "uia_failed");
  assert.equal(uia.launches.length, 0, "nothing refused reached the layer");
});
