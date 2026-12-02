// R75-8: the helper client, hub and launcher, against a Node stand-in for the PowerShell helper (real loopback sockets).
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { UiaHelperHub, UiaHelperClient, registerTaskScript, unregisterTaskScript, startHelper, type HelperExec } from "./helper.ts";
import { UiaError } from "./types.ts";
import { runUiaOp, type UiaOpLike } from "./replay.ts";

/** A stand-in helper: connects, says hello with the token, answers requests from a table. */
function standIn(port: number, token: string, handle: (m: string, p: Record<string, unknown>) => unknown, opts: { silent?: string[] } = {}): net.Socket {
  const s = net.connect(port, "127.0.0.1");
  s.setEncoding("utf8");
  s.write(JSON.stringify({ hello: true, token, pid: 77, session: 1, user: "ngomc", elevated: false }) + "\n");
  let buf = "";
  s.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const req = JSON.parse(buf.slice(0, i)) as { id: number; m: string; p: Record<string, unknown> };
      buf = buf.slice(i + 1);
      if (opts.silent?.includes(req.m)) continue;
      try {
        s.write(JSON.stringify({ id: req.id, ok: true, r: handle(req.m, req.p) }) + "\n");
      } catch (e) {
        const u = e as UiaError;
        s.write(JSON.stringify({ id: req.id, ok: false, e: { code: u.code ?? "uia_failed", message: u.message } }) + "\n");
      }
    }
  });
  s.on("error", () => undefined);
  return s;
}

test("the hub takes only a helper that opens with its token", async () => {
  const hub = new UiaHelperHub("tok-123");
  const port = await hub.listen();
  const bad = standIn(port, "wrong", () => null);
  await new Promise((r) => bad.on("close", r));
  const good = standIn(port, "tok-123", (m) => (m === "windows" ? [{ handle: "5", title: "Calculator", className: "ApplicationFrameWindow", pid: "9", process: "ApplicationFrameHost" }] : null));
  const c = await hub.helper(2000);
  assert.deepEqual([c.hello.pid, c.hello.session, c.hello.user], [77, 1, "ngomc"]);
  const w = await c.windows();
  assert.deepEqual([w[0]!.handle, w[0]!.pid], ["5", 9]);
  good.destroy();
  await hub.close();
});

test("errors keep their code; a silent helper times out; a dropped helper fails the call plainly", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const s = standIn(port, "t", (m) => {
    if (m === "act") throw new UiaError("uia_not_supported", "Button does not support Value");
    return null;
  }, { silent: ["read"] });
  const c = await hub.helper(2000);
  const win = { handle: "5", title: "", className: "", pid: 1, process: "" };
  await assert.rejects(c.act(win, "1.2", "setvalue", "x"), (e: UiaError) => e.code === "uia_not_supported" && /Value/.test(e.message));
  await assert.rejects(c.request("read", {}, 80), (e: UiaError) => e.code === "uia_timeout");
  s.destroy();
  await new Promise((r) => setTimeout(r, 30));
  await assert.rejects(c.windows(), (e: UiaError) => e.code === "uia_unavailable");
  await hub.close();
});

test("a whole op runs through the socket: snapshot once, act by runtime id, read back", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  const node = (ref: string, runtimeId: string, controlType: string, name: string, automationId: string, patterns: string[]) => ({ ref, runtimeId, depth: 1, controlType, name, automationId, className: "", enabled: true, offscreen: false, patterns, parent: "e1" });
  const win = { handle: "5", title: "Calculator", className: "ApplicationFrameWindow", pid: 9, process: "ApplicationFrameHost" };
  const s = standIn(port, "t", (m, p) => {
    seen.push(m + (p["verb"] ? ` ${String(p["verb"])} ${String(p["runtimeId"])}` : ""));
    if (m === "windows") return [win];
    if (m === "isElevated") return false;
    if (m === "snapshot") return { window: win, truncated: false, nodes: [{ ref: "e1", runtimeId: "0", depth: 0, controlType: "Window", name: "Calculator", automationId: "", className: "ApplicationFrameWindow", enabled: true, offscreen: false, patterns: [] }, node("e2", "7", "Button", "Seven", "num7Button", ["Invoke"]), node("e3", "8", "Text", "Display is 7", "CalculatorResults", [])] };
    if (m === "read") return "Display is 7";
    return null;
  });
  const c = await hub.helper(2000);
  const op: UiaOpLike = { name: "seven", description: "d", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "invoke", id: "num7Button" }, { verb: "readname", id: "CalculatorResults" }] } };
  const r = await runUiaOp({ layer: c, sleep: async () => undefined }, op, {});
  assert.equal(r.ok, true, r.ok ? "" : r.message);
  if (r.ok) assert.equal(r.data, "Display is 7");
  assert.deepEqual(seen, ["windows", "isElevated", "snapshot", "act invoke 7", "read"]);
  s.destroy();
  await hub.close();
});

test("recording: events come back tagged with their recording and stop with recordStop", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  let sock!: net.Socket;
  sock = standIn(port, "t", (m, p) => {
    if (m === "recordStart") setTimeout(() => sock.write(JSON.stringify({ ev: { t: 1, kind: "invoke", controlType: "Button", automationId: "plusButton", name: "Plus", className: "" }, rec: p["rec"] }) + "\n"), 10);
    return null;
  });
  const c = await hub.helper(2000);
  const got: string[] = [];
  const rec = await c.record({ handle: "5", title: "", className: "", pid: 1, process: "" }, (e) => got.push(`${e.kind}:${e.automationId}`));
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(got, ["invoke:plusButton"]);
  await rec.stop();
  sock.destroy();
  await hub.close();
});

test("task launch: a one-off Interactive, non-elevated task for the user, started, and removed at the end", async () => {
  const script = registerTaskScript({ scriptPath: "C:\\Program Files\\Trellis\\uia-helper.ps1", port: 51234, tokenFile: "C:\\ProgramData\\Trellis\\uia\\tok", user: "ngomc", taskName: "trellis-uia-ab12" });
  assert.match(script, /-LogonType Interactive -RunLevel Limited/);
  assert.match(script, /-UserId 'ngomc'/);
  assert.match(script, /-Port 51234/);
  assert.match(script, /Start-ScheduledTask -TaskName \$name/);
  assert.equal(/TrellisAux|TrellisBoot/.test(script), false); // never touches the installed tasks
  assert.match(unregisterTaskScript("trellis-uia-ab12"), /Unregister-ScheduledTask -TaskName 'trellis-uia-ab12'/);
  assert.match(registerTaskScript({ scriptPath: "C:\\a'b.ps1", port: 1, tokenFile: "t", user: "o'neil", taskName: "n" }), /o''neil/);

  const hub = new UiaHelperHub("tk");
  const calls: string[] = [];
  const exec: HelperExec = {
    powershell: async (s) => {
      calls.push(s.startsWith("Stop-ScheduledTask") ? "unregister" : "register");
      if (s.includes("Register-ScheduledTask")) setTimeout(() => standIn(hub.port, "tk", () => null), 20);
      return { code: 0, stdout: "trellis-uia-xx\n", stderr: "" };
    },
    spawnHelper: () => ({ kill() {} }),
  };
  const h = await startHelper({ hub, exec, mode: "task", scriptPath: "x.ps1", user: "ngomc", writeTokenFile: async () => "tokfile", timeoutMs: 2000 });
  assert.equal(h.client.hello.user, "ngomc");
  await h.stop();
  assert.deepEqual(calls, ["register", "unregister"]);
  await hub.close();
});

test("a helper that never connects fails plainly and the task is removed", async () => {
  const hub = new UiaHelperHub("tk");
  const calls: string[] = [];
  const exec: HelperExec = { powershell: async (s) => (calls.push(s.startsWith("Stop-") ? "unregister" : "register"), { code: 0, stdout: "n1", stderr: "" }), spawnHelper: () => ({ kill() {} }) };
  await assert.rejects(startHelper({ hub, exec, mode: "task", scriptPath: "x", user: "u", writeTokenFile: async () => "t", timeoutMs: 80 }), /did not start in the owner's desktop session/);
  assert.deepEqual(calls, ["register", "unregister"]);
  await hub.close();
});

// R81 (v0.11.2): start an app by name through the helper. Request shapes over the socket, and the fixed helper script's rules.
import fs from "node:fs";

test("apps and launch: the request shapes, the answers read back, and a no-window error keeps its code", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: { m: string; p: Record<string, unknown> }[] = [];
  const win = { handle: "77", title: "Untitled - Notepad", className: "Notepad", pid: "812", process: "Notepad" };
  const s = standIn(port, "t", (m, p) => {
    seen.push({ m, p });
    if (m === "apps") return [{ name: "Slack", appId: "com.squirrel.slack.slack" }, { name: "Word", appId: "{1}\\WINWORD.EXE" }];
    if (m === "launch" && p["exe"] === "calc.exe") throw new UiaError("uia_no_window", "started, but no window appeared in 15 s (it may be asking for administrator rights on the screen)");
    if (m === "launch") return win;
    return null;
  });
  const c = await hub.helper(2000);
  assert.deepEqual(await c.apps(), [{ name: "Slack", appId: "com.squirrel.slack.slack" }, { name: "Word", appId: "{1}\\WINWORD.EXE" }]);
  const w = await c.launch({ exe: "notepad.exe", title: "Notepad" });
  assert.deepEqual([w.handle, w.pid, w.title], ["77", 812, "Untitled - Notepad"], "pid is a number, handle text");
  await c.launch({ appId: "com.squirrel.slack.slack", title: "Slack" });
  await assert.rejects(c.launch({ exe: "calc.exe", title: "Calculator" }), (e: UiaError) => e.code === "uia_no_window" && /no window appeared in 15 s/.test(e.message));
  // R98: a command line sends the full exe path and its arguments, and nothing else
  await c.launch({ exe: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe", args: ["--app-id=abc", "--app-url=http://127.0.0.1:42003/"] } as never);
  assert.deepEqual(seen.map((x) => x.m), ["apps", "launch", "launch", "launch", "launch"]);
  assert.deepEqual(seen[4]!.p, { exe: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe", args: ["--app-id=abc", "--app-url=http://127.0.0.1:42003/"] });
  assert.deepEqual(seen[1]!.p, { exe: "notepad.exe", title: "Notepad" });
  assert.deepEqual(seen[2]!.p, { appId: "com.squirrel.slack.slack", title: "Slack" });
  s.destroy();
  await hub.close();
});

test("apps: one app, or none, is still a list", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  let n = 0;
  const s = standIn(port, "t", () => (n++ === 0 ? { name: "Only", appId: "only.app" } : null));
  const c = await hub.helper(2000);
  assert.deepEqual(await c.apps(), [{ name: "Only", appId: "only.app" }], "PowerShell unrolls a one-item array into the item itself");
  assert.deepEqual(await c.apps(), []);
  s.destroy();
  await hub.close();
});

test("a launch never asks for run-as, and only a command line (R98) gets an argument list: the fixed helper script says so in text", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const start = ps.indexOf("function LaunchApp");
  assert.ok(start > 0, "the script has a LaunchApp function");
  const end = ps.indexOf("\nfunction ", start + 10);
  const body = ps.slice(start, end > 0 ? end : undefined);
  assert.doesNotMatch(body, /RunAs/i, "never elevated");
  // R98: arguments only for a full program path; a built-in or an installed app is still started with none
  assert.equal((body.match(/-ArgumentList/g) ?? []).length, 1, "one place passes arguments: the command line branch");
  const cmdBranch = body.slice(body.indexOf("R98"), body.indexOf("} elseif ($exe)"));
  assert.match(cmdBranch, /-ArgumentList/);
  assert.match(cmdBranch, /LaunchRefused/, "shells and system tools are refused again in the helper");
  assert.doesNotMatch(body, /-Credential|-Verb/i);
  assert.doesNotMatch(body, /Invoke-Expression|iex\b|-EncodedCommand|powershell/i, "no generated script text");
  assert.match(body, /Start-Process/);
  assert.match(body, /shell:AppsFolder/);
  assert.match(body, /explorer\.exe/);
  assert.match(body, /SystemRoot/);
  assert.match(body, /no window appeared in 15 s \(it may be asking for administrator rights on the screen\)/);
  assert.match(ps, /'apps'\s*\{[^}]*Get-StartApps/);
  assert.match(ps, /'launch'\s*\{[^}]*LaunchApp/);
});

// R100a (v0.11.5): the read-only `capture` op, a JPEG of one window.
import { spawnSync } from "node:child_process";
import { FAKE_JPEG_B64 } from "./fake.ts";

test("capture: sends the window and the size, reads {jpeg,w,h} back; a helper without the op says it needs the newer one", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: { m: string; p: Record<string, unknown> }[] = [];
  const s = standIn(port, "t", (m, p) => {
    seen.push({ m, p });
    if (m === "capture" && p["handle"] === "5") return { jpeg: FAKE_JPEG_B64, w: 1280, h: 720 };
    if (m === "capture" && p["handle"] === "6") throw new UiaError("uia_failed", "unknown method capture");
    if (m === "capture" && p["handle"] === "9") throw new UiaError("uia_failed", "this window cannot be pictured");
    if (m === "capture" && p["handle"] === "7") throw new UiaError("uia_failed", "the window is minimised; restore it on the machine to see it");
    if (m === "capture") return { w: 1, h: 1 };
    return null;
  });
  const c = await hub.helper(2000);
  const win = (handle: string) => ({ handle, title: "", className: "", pid: 1, process: "" });
  assert.deepEqual(await c.capture(win("5")), { jpeg: FAKE_JPEG_B64, w: 1280, h: 720 });
  await c.capture(win("5"), { maxW: 640, quality: 30 });
  assert.deepEqual(seen.map((x) => x.p), [{ handle: "5", maxW: 1280, quality: 70 }, { handle: "5", maxW: 640, quality: 30 }]);
  await assert.rejects(c.capture(win("6")), (e: UiaError) => e.code === "uia_not_supported" && /newer helper/.test(e.message));
  await assert.rejects(c.capture(win("7")), (e: UiaError) => e.code === "uia_failed" && /minimised/.test(e.message));
  await assert.rejects(c.capture(win("8")), (e: UiaError) => e.code === "uia_failed" && /no picture/.test(e.message));
  await assert.rejects(c.capture(win("9")), (e: UiaError) => e.code === "uia_failed" && e.message === "this window cannot be pictured", "D62: a window PrintWindow cannot paint answers this error, never a screen copy");
  s.destroy();
  await hub.close();
});

test("capture in the fixed helper script: PrintWindow with flag 2, no screen-copy fallback (D62), at most 1280 wide, JPEG 70, and nothing that moves or types", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const start = ps.indexOf("function Shot(");
  assert.ok(start > 0, "the script has a Shot function");
  const end = ps.indexOf("\nfunction ", start + 10);
  const body = ps.slice(start, end > 0 ? end : undefined);
  assert.match(body, /PrintWindow\(\$h, \$dc, 2\)/, "PW_RENDERFULLCONTENT");
  assert.match(body, /if \(-not \$ok\) \{ UiaErr 'uia_failed' 'this window cannot be pictured' \}/, "PrintWindow returned 0: an error, never a copy of the screen");
  // D62: no screen-copy path anywhere in the helper (it captured other windows of the owner)
  assert.doesNotMatch(ps, /CopyFromScreen|BitBlt|GetDC\(|GetWindowDC|Graphics\]::FromHwnd|PrintScreen/i, "the helper has no way to copy pixels from the screen");
  assert.match(body, /\[Math\]::Min\(\$w, \$maxW\)/, "never scaled up");
  assert.match(body, /image\/jpeg/);
  assert.match(ps, /'capture' \{ return \(Shot .*else \{ 1280 \}.*else \{ 70 \}/, "defaults: 1280 wide, quality 70");
  assert.doesNotMatch(body, /SendKeys|SetFocus|SetForeground|ShowWindow|MoveWindow|SetWindowPos|Invoke-Expression|iex\b|-EncodedCommand/i, "read only: no input, no move, no restore");
  assert.match(body, /IsIconic/, "a minimised window is reported, not restored");
  assert.match(ps, /System\.Drawing/);
});

test("the helper script parses clean in PowerShell (skipped where pwsh is not installed)", (t) => {
  const script = new URL("./helper/uia-helper.ps1", import.meta.url).pathname;
  const probe = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8", timeout: 60_000 });
  if (probe.error || probe.status !== 0) return t.skip("pwsh is not installed here");
  const r = spawnSync(
    "pwsh",
    ["-NoProfile", "-Command", `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($env:TRELLIS_PS1,[ref]$t,[ref]$e); if ($e.Count) { $e | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" }; exit 1 }`],
    { encoding: "utf8", timeout: 60_000, env: { ...process.env, TRELLIS_PS1: script } },
  );
  assert.equal(r.status, 0, `PowerShell parse errors: ${r.stdout}${r.stderr}`);
});
