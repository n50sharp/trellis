// The helper client, hub and launcher, against a Node stand-in for the PowerShell helper (real loopback sockets).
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

// Start an app by name through the helper. Request shapes over the socket, and the fixed helper script's rules.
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
  // A command line sends the full exe path and its arguments, and nothing else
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
  // Arguments only for a full program path; a built-in or an installed app is still started with none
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

// The read-only `capture` op, a JPEG of one window.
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
  // No screen-copy path anywhere in the helper (it captured other windows of the owner)
  assert.doesNotMatch(ps, /CopyFromScreen|BitBlt|GetDC\(|GetWindowDC|Graphics\]::FromHwnd|PrintScreen/i, "the helper has no way to copy pixels from the screen");
  assert.match(body, /\[Math\]::Min\(\$w, \$maxW\)/, "never scaled up");
  assert.match(body, /image\/jpeg/);
  assert.match(ps, /'capture' \{ DesktopGate; return \(Shot .*else \{ 1280 \}.*else \{ 70 \}/, "defaults: 1280 wide, quality 70; cu6b: the desktop is checked first");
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

// v1.4.0 cu6a: pointer and keyboard input in the background (design docs/v1.4.0/cu0-computer-use-design.md section 4, levels 4
// and 3 only; cu2 docs/v1.4.0/cu2-input-spike.md). Every verb answers delivered with its route, or a code; anything the helper
// pressed is released on error, cancel and helper stop.
import { parseKeyCombo } from "./helper.ts";
import { FakeUia, fakeCalculator, fakeNotepad } from "./fake.ts";

const W5 = { handle: "5", title: "Book1 - Excel", className: "XLMAIN", pid: 14344, process: "EXCEL" };
const answerInput = (p: Record<string, unknown>) => {
  const at = p["at"] as { runtimeId?: string } | undefined;
  return at?.runtimeId ? { delivered: true, route: "uia_pattern", via: "Invoke", focusChanged: false } : { delivered: true, route: "window_message", via: "WM_LBUTTONDOWN/UP", child: "EXCEL7", focusChanged: false };
};

test("input verbs: each sends one `input` request with its shape and reads back delivered, route and focus change", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: { m: string; p: Record<string, unknown> }[] = [];
  const s = standIn(port, "t", (m, p) => {
    seen.push({ m, p });
    return m === "input" ? answerInput(p) : null;
  });
  const c = await hub.helper(2000);
  const r = await c.click(W5, { x: 186, y: 110 });
  assert.deepEqual(r, { delivered: true, route: "window_message", via: "WM_LBUTTONDOWN/UP", child: "EXCEL7", focusChanged: false, front: false, level: 3 });
  const r2 = await c.click(W5, { runtimeId: "42.7" });
  assert.deepEqual([r2.delivered, r2.route, r2.via], [true, "uia_pattern", "Invoke"], "UIA pattern first for an element that has one");
  await c.doubleClick(W5, { x: 1, y: 2 });
  await c.rightClick(W5, { x: 3, y: 4 });
  await c.typeText(W5, "cu6 line\n");
  await c.typeText(W5, "x", { at: { x: 5, y: 6 } });
  await c.key(W5, "ctrl+shift+Left");
  await c.scroll(W5, { x: 7, y: 8 }, { dy: 3 });
  await c.drag(W5, { x: 9, y: 10 }, { x: 400, y: 120 });
  assert.deepEqual(seen.map((x) => x.p), [
    { handle: "5", verb: "click", at: { x: 186, y: 110 }, button: "left", count: 1 },
    { handle: "5", verb: "click", at: { runtimeId: "42.7" }, button: "left", count: 1 },
    { handle: "5", verb: "click", at: { x: 1, y: 2 }, button: "left", count: 2 },
    { handle: "5", verb: "click", at: { x: 3, y: 4 }, button: "right", count: 1 },
    { handle: "5", verb: "type", text: "cu6 line\n" },
    { handle: "5", verb: "type", text: "x", at: { x: 5, y: 6 } },
    { handle: "5", verb: "key", key: { mods: [0x11, 0x10], vk: 0x25 } },
    { handle: "5", verb: "scroll", at: { x: 7, y: 8 }, dy: 3, dx: 0 },
    { handle: "5", verb: "drag", at: { x: 9, y: 10 }, to: { x: 400, y: 120 } },
  ]);
  assert.ok(seen.every((x) => x.m === "input"));
  s.destroy();
  await hub.close();
});

test("input refusals keep their code: background_unavailable, uia_elevated, uia_no_window, uia_outside_window; an old helper says it needs the newer one", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const s = standIn(port, "t", (m, p) => {
    if (m !== "input") return null;
    const h = String(p["handle"]);
    if (h === "100") throw new UiaError("background_unavailable" as never, "Calculator is a suspended UWP app in the background; window messages do not reach it");
    if (h === "101") throw new UiaError("uia_elevated", "app runs as administrator; Kheira cannot drive it");
    if (h === "102") throw new UiaError("uia_no_window", "window 102 is gone");
    if (h === "103") throw new UiaError("uia_outside_window" as never, "the point 900,10 is outside the window (800 x 600)");
    if (h === "104") throw new UiaError("uia_failed", "unknown method input");
    return answerInput(p);
  });
  const c = await hub.helper(2000);
  const w = (handle: string) => ({ ...W5, handle });
  await assert.rejects(c.click(w("100"), { x: 1, y: 1 }), (e: UiaError) => (e.code as string) === "background_unavailable" && /suspended/.test(e.message));
  await assert.rejects(c.typeText(w("101"), "a"), (e: UiaError) => e.code === "uia_elevated");
  await assert.rejects(c.key(w("102"), "Enter"), (e: UiaError) => e.code === "uia_no_window");
  await assert.rejects(c.click(w("103"), { x: 900, y: 10 }), (e: UiaError) => (e.code as string) === "uia_outside_window");
  await assert.rejects(c.click(w("104"), { x: 1, y: 1 }), (e: UiaError) => e.code === "uia_not_supported" && /newer helper/.test(e.message));
  s.destroy();
  await hub.close();
});

test("input is checked before it is sent: a point must be whole window pixels inside the window, keys must be known, text bounded", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  const s = standIn(port, "t", (m, p) => (seen.push(m), m === "input" ? answerInput(p) : null));
  const c = await hub.helper(2000);
  await assert.rejects(c.click(W5, { x: -1, y: 5 }), (e: UiaError) => (e.code as string) === "uia_outside_window");
  await assert.rejects(c.click(W5, { x: Number.NaN, y: 5 }), (e: UiaError) => (e.code as string) === "uia_outside_window");
  await assert.rejects(c.drag(W5, { x: 1, y: 1 }, { x: 2.5, y: 1 }), (e: UiaError) => (e.code as string) === "uia_outside_window");
  await assert.rejects(c.key(W5, "win+r"), (e: UiaError) => e.code === "uia_not_supported");
  await assert.rejects(c.key(W5, "ctrl+nosuchkey"), (e: UiaError) => e.code === "uia_not_supported");
  await assert.rejects(c.typeText(W5, ""), (e: UiaError) => e.code === "uia_not_supported");
  await assert.rejects(c.typeText(W5, "x".repeat(4001)), (e: UiaError) => e.code === "uia_not_supported");
  await assert.rejects(c.scroll(W5, { x: 1, y: 1 }, { dy: 0 }), (e: UiaError) => e.code === "uia_not_supported");
  await assert.rejects(c.scroll(W5, { x: 1, y: 1 }, { dy: 99 }), (e: UiaError) => e.code === "uia_not_supported");
  assert.deepEqual(seen, [], "nothing reached the helper");
  s.destroy();
  await hub.close();
});

test("parseKeyCombo: names, letters, digits, F keys and modifiers to virtual-key codes; the Windows key is refused", () => {
  assert.deepEqual(parseKeyCombo("Enter"), { mods: [], vk: 0x0d });
  assert.deepEqual(parseKeyCombo("a"), { mods: [], vk: 0x41 });
  assert.deepEqual(parseKeyCombo("ctrl+A"), { mods: [0x11], vk: 0x41 });
  assert.deepEqual(parseKeyCombo("Shift+Tab"), { mods: [0x10], vk: 0x09 });
  assert.deepEqual(parseKeyCombo("alt+F4"), { mods: [0x12], vk: 0x73 });
  assert.deepEqual(parseKeyCombo("ctrl+shift+Left"), { mods: [0x11, 0x10], vk: 0x25 });
  assert.deepEqual(parseKeyCombo("7"), { mods: [], vk: 0x37 });
  assert.deepEqual(parseKeyCombo("PageDown"), { mods: [], vk: 0x22 });
  assert.deepEqual(parseKeyCombo("esc"), { mods: [], vk: 0x1b });
  for (const bad of ["", "ctrl+", "win+r", "meta+a", "ctrl+ctrl+a", "F25", "ab"]) assert.throws(() => parseKeyCombo(bad), (e: UiaError) => e.code === "uia_not_supported", bad);
});

test("held input: a failed input, a cancelled one and a helper stop each send `release`", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  const s = standIn(port, "t", (m, p) => {
    seen.push(m === "input" ? `input ${String(p["verb"])}` : m);
    if (m === "input" && p["verb"] === "drag") throw new UiaError("uia_failed", "post-failed mid-drag");
    if (m === "release") return 1;
    return m === "input" ? answerInput(p) : null;
  });
  const c = await hub.helper(2000);
  // error: the helper failed mid-drag; the client asks it to release whatever is still held
  await assert.rejects(c.drag(W5, { x: 1, y: 1 }, { x: 5, y: 5 }), /mid-drag/);
  assert.deepEqual(seen.splice(0), ["input drag", "release"]);
  // success: nothing to release
  await c.click(W5, { x: 1, y: 1 });
  assert.deepEqual(seen.splice(0), ["input click"]);
  // an already-cancelled input never reaches the helper
  const ac0 = new AbortController();
  ac0.abort();
  await assert.rejects(c.click(W5, { x: 1, y: 1 }, { signal: ac0.signal }), (e: UiaError) => /cancelled/.test(e.message));
  assert.deepEqual(seen.splice(0), []);
  // releaseInput answers how many keys or buttons the helper let go
  assert.equal(await c.releaseInput(), 1);
  seen.splice(0);
  s.destroy();
  await hub.close();
});

test("held input: cancel while the helper is still busy rejects at once and sends `release`", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  const s = standIn(port, "t", (m) => (seen.push(m), m === "release" ? 0 : null), { silent: ["input"] });
  const c = await hub.helper(2000);
  const ac = new AbortController();
  const p = c.drag(W5, { x: 1, y: 1 }, { x: 5, y: 5 }, { signal: ac.signal });
  await new Promise((r) => setTimeout(r, 30));
  ac.abort();
  await assert.rejects(p, (e: UiaError) => e.code === "uia_failed" && /cancelled/.test(e.message) && /released/.test(e.message));
  assert.deepEqual(seen, ["release"], "the stand-in never answered input; the client still asked for a release");
  s.destroy();
  await hub.close();
});

test("held input: stopping the helper (startHelper().stop and hub.close) sends `release` before `quit`", async () => {
  const hub = new UiaHelperHub("tk");
  const seen: string[] = [];
  const exec: HelperExec = {
    powershell: async (sc) => {
      if (sc.includes("Register-ScheduledTask")) setTimeout(() => standIn(hub.port, "tk", (m) => (seen.push(m), m === "release" ? 0 : null)), 20);
      return { code: 0, stdout: "trellis-uia-xx\n", stderr: "" };
    },
    spawnHelper: () => ({ kill() {} }),
  };
  const h = await startHelper({ hub, exec, mode: "task", scriptPath: "x.ps1", user: "ngomc", writeTokenFile: async () => "tokfile", timeoutMs: 2000 });
  await h.stop();
  assert.deepEqual(seen, ["release", "quit"]);
  await hub.close();
});

test("the fixed helper script: input by window messages to the child under the point, never foreground or system input, and release on every way out", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const cs = ps.slice(ps.indexOf("public class TrellisUiaInput"), ps.indexOf("'@", ps.indexOf("public class TrellisUiaInput")));
  assert.ok(cs.length > 200, "a TrellisUiaInput C# class added with Add-Type");
  assert.match(cs, /PostMessage/);
  assert.match(cs, /ChildWindowFromPointEx/, "the child window under the point");
  for (const m of ["0x201", "0x202", "0x204", "0x205", "0x100", "0x101", "0x102", "0x20A"]) assert.ok(cs.includes(m), `posts ${m}`);
  assert.match(cs, /outside the window/, "the point is checked inside the window's rect");
  assert.match(cs, /ReleaseAll/);
  assert.match(cs, /SendMessageTimeout/, "a window that does not answer (suspended) is refused, not posted into the void");
  for (const cls of ["ApplicationFrameWindow", "Microsoft.UI.Content.DesktopChildSiteBridge", "Windows.UI.Core.CoreWindow", "RenderWidgetWindow"]) assert.ok(cs.includes(cls), `refuses ${cls} (cu2)`);
  // C# 5 (Windows PowerShell 5.1 compiles Add-Type with the old compiler): no string interpolation, no expression bodies
  assert.doesNotMatch(cs, /\$"|\)\s*=>|\bout var\b|\?\./, "C# 5 only");
  // the background class never sends foreground or system input (cu6b keeps that in TrellisUiaFront, see the cu6b test)
  assert.doesNotMatch(cs, /SetForegroundWindow|SendInput|keybd_event|mouse_event|SetCursorPos|BringWindowToTop|SetActiveWindow/);
  const fn = ps.slice(ps.indexOf("function InputAct"), ps.indexOf("\nfunction ", ps.indexOf("function InputAct") + 10));
  assert.match(fn, /finally \{ \[void\]\(ReleaseHeld\) \}/, "released on every way out of an input");
  assert.match(fn, /background_unavailable/);
  assert.match(fn, /uia_elevated/);
  assert.match(fn, /GetForeground|Foreground\(\)/, "the foreground window is read before and after, never set");
  assert.match(ps, /'input'\s*\{[^}]*InputAct/);
  assert.match(ps, /'release'\s*\{[^}]*ReleaseHeld/);
  const rh = ps.slice(ps.indexOf("function ReleaseHeld"), ps.indexOf("\n", ps.indexOf("function ReleaseHeld")));
  assert.match(rh, /\[TrellisUiaInput\]::ReleaseAll\(\)/, "ReleaseHeld lets go of posted keys and buttons");
  assert.match(rh, /\[TrellisUiaFront\]::ReleaseAll\(\)/, "ReleaseHeld lets go of system keys and buttons (cu6b)");
  const tail = ps.slice(ps.lastIndexOf("while (-not $script:quit)"));
  assert.match(tail, /ReleaseHeld/, "released when the helper stops or the socket closes");
  assert.match(ps, /InnerException/, "a code thrown inside the C# class keeps its code");
});

test("fake layer: input verbs delivered or refused with the helper's codes, the point checked inside the window", async () => {
  const f = new FakeUia();
  const np = f.addWindow(fakeNotepad());
  const calc = f.addWindow(fakeCalculator());
  const r = await f.click(np.win, { x: 120, y: 61 });
  assert.deepEqual([r.delivered, r.route], [true, "window_message"]);
  const add = np.byId("AddButton")!;
  const tabsBefore = np.nodes.filter((n) => n.controlType === "TabItem").length;
  const r2 = await f.click(np.win, { runtimeId: add.runtimeId });
  assert.deepEqual([r2.route, r2.via], ["uia_pattern", "Invoke"], "UIA pattern first");
  assert.equal(np.nodes.filter((n) => n.controlType === "TabItem").length, tabsBefore + 1, "the Invoke really acted");
  assert.equal((await f.rightClick(np.win, { x: 120, y: 61 })).route, "window_message", "no UIA pattern opens a context menu (cu2)");
  await f.typeText(np.win, "hi");
  await f.key(np.win, "Enter");
  await f.scroll(np.win, { x: 10, y: 10 }, { dy: -2 });
  await f.drag(np.win, { x: 10, y: 10 }, { x: 50, y: 40 });
  await f.doubleClick(np.win, { x: 10, y: 10 });
  assert.deepEqual(f.calls.filter((c) => c.startsWith("input")), ["input click 120,61 left x1", `input click ${add.runtimeId} left x1`, "input click 120,61 right x1", "input type 2", "input key 0d", "input scroll 10,10 dy=-2", "input drag 10,10 -> 50,40", "input click 10,10 left x2"]);
  await assert.rejects(f.click(calc.win, { x: 5, y: 5 }), (e: UiaError) => (e.code as string) === "background_unavailable", "a suspended UWP app (cu2)");
  await assert.rejects(f.click(np.win, { x: np.rect.w, y: 5 }), (e: UiaError) => (e.code as string) === "uia_outside_window");
  np.elevated = true;
  await assert.rejects(f.typeText(np.win, "a"), (e: UiaError) => e.code === "uia_elevated");
  np.elevated = false;
  await assert.rejects(f.key({ ...np.win, handle: "999" }, "Enter"), (e: UiaError) => e.code === "uia_no_window");
  await assert.rejects(f.key(np.win, "win+r"), (e: UiaError) => e.code === "uia_not_supported");
});

test("fake layer: a button or key pressed when an input fails is released, and releaseInput lets go of anything left", async () => {
  const f = new FakeUia();
  const np = f.addWindow(fakeNotepad());
  f.failInputAfterPress = 1;
  await assert.rejects(f.drag(np.win, { x: 10, y: 10 }, { x: 50, y: 40 }), (e: UiaError) => e.code === "uia_failed");
  assert.equal(f.held.size, 0, "nothing stays pressed after the error");
  assert.ok(f.inputLog.includes("down left") && f.inputLog.includes("release left"), f.inputLog.join(" | "));
  f.failInputAfterPress = 1;
  await assert.rejects(f.key(np.win, "ctrl+a"), (e: UiaError) => e.code === "uia_failed");
  assert.equal(f.held.size, 0);
  assert.ok(f.inputLog.includes("release ctrl"), f.inputLog.join(" | "));
  f.held.add("shift");
  assert.equal(await f.releaseInput(), 1, "stop: anything still held is released");
  assert.equal(f.held.size, 0);
  assert.equal(await f.releaseInput(), 0);
});

// --- v1.4.0 cu6b: foreground route (level 2), system input (level 1), quiet-input check, locked / secure desktop check ---------
// Design docs/v1.4.0/cu0-computer-use-design.md sections 4 and 6.4; owner Q8: foreground/system input only on request (the
// owner's yes is the driver's, cu8; the helper never decides to go foreground by itself).
import { classifyInputDesktop, inputLevel } from "./helper.ts";
import { lockCheck } from "./live-check.ts";
import { UIA_QUIET_MS } from "./types.ts";

test("cu6b client: foreground only on request; system input only with route foreground; the result says front and level", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: Record<string, unknown>[] = [];
  const s = standIn(port, "t", (m, p) => {
    if (m !== "input") return m === "release" ? 0 : null;
    seen.push(p);
    if (p["system"] === true) return { delivered: true, route: "system_input", via: "SendInput", front: true, focusChanged: true };
    if (p["route"] === "foreground") return { delivered: true, route: "uia_pattern", via: "Invoke", front: true, focusChanged: true };
    return answerInput(p);
  });
  const c = await hub.helper(2000);
  const calc = { handle: "100", title: "Calculator", className: "ApplicationFrameWindow", pid: 4776, process: "ApplicationFrameHost" };
  const bg = await c.click(calc, { x: 10, y: 10 });
  const bg2 = await c.click(calc, { x: 10, y: 10 }, { route: "background" });
  assert.deepEqual([bg.front, bg.level, bg2.front, bg2.level], [false, 3, false, 3]);
  const l2 = await c.click(calc, { runtimeId: "42.3" }, { route: "foreground" });
  assert.deepEqual([l2.route, l2.front, l2.level, l2.focusChanged], ["uia_pattern", true, 2, true], "level 2: brought to the front, then a UIA pattern");
  const l1 = await c.click(calc, { x: 10, y: 10 }, { route: "foreground", system: true });
  assert.deepEqual([l1.route, l1.via, l1.level], ["system_input", "SendInput", 1]);
  await c.key(calc, "Enter", { route: "foreground", system: true });
  assert.deepEqual(seen, [
    { handle: "100", verb: "click", at: { x: 10, y: 10 }, button: "left", count: 1 },
    { handle: "100", verb: "click", at: { x: 10, y: 10 }, button: "left", count: 1 },
    { handle: "100", verb: "click", at: { runtimeId: "42.3" }, button: "left", count: 1, route: "foreground" },
    { handle: "100", verb: "click", at: { x: 10, y: 10 }, button: "left", count: 1, route: "foreground", system: true },
    { handle: "100", verb: "key", key: { mods: [], vk: 0x0d }, route: "foreground", system: true },
  ], "a background request carries no route or system field at all: the helper never goes to the front unless asked");
  // refused before anything is sent: system input without the foreground route, an unknown route, system typing at a point
  seen.splice(0);
  await assert.rejects(c.click(calc, { x: 1, y: 1 }, { system: true }), (e: UiaError) => e.code === "uia_not_supported" && /foreground/.test(e.message));
  await assert.rejects(c.click(calc, { x: 1, y: 1 }, { route: "front" as never }), (e: UiaError) => e.code === "uia_not_supported");
  await assert.rejects(c.typeText(calc, "1", { route: "foreground", system: true, at: { x: 1, y: 1 } }), (e: UiaError) => e.code === "uia_not_supported");
  assert.deepEqual(seen, [], "nothing reached the helper");
  assert.deepEqual([inputLevel("uia_pattern", false), inputLevel("window_message", false), inputLevel("window_message", true), inputLevel("system_input", true)], [4, 3, 2, 1]);
  s.destroy();
  await hub.close();
});

test("cu6b client: user_active, desktop_locked and secure_desktop keep their code, and held input is released after each", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  const s = standIn(port, "t", (m, p) => {
    seen.push(m);
    if (m === "release") return 0;
    if (m === "desktop") return { name: "Winlogon", state: "desktop_locked" };
    const h = String(p["handle"]);
    if (h === "1") throw new UiaError("user_active" as never, "the owner used the keyboard or mouse in the last 1 s");
    if (h === "2") throw new UiaError("desktop_locked" as never, "the screen is locked; nothing was sent");
    if (h === "3") throw new UiaError("secure_desktop" as never, "a Windows administrator prompt is on the screen; nothing was sent");
    return null;
  });
  const c = await hub.helper(2000);
  const w = (handle: string) => ({ ...W5, handle });
  await assert.rejects(c.click(w("1"), { x: 1, y: 1 }, { route: "foreground" }), (e: UiaError) => (e.code as string) === "user_active");
  await assert.rejects(c.key(w("2"), "Enter"), (e: UiaError) => (e.code as string) === "desktop_locked");
  await assert.rejects(c.typeText(w("3"), "a", { route: "foreground", system: true }), (e: UiaError) => (e.code as string) === "secure_desktop");
  await assert.rejects(c.capture(w("2")), (e: UiaError) => (e.code as string) === "desktop_locked", "a picture is checked too");
  await assert.rejects(c.act(w("3"), "42.1", "invoke"), (e: UiaError) => (e.code as string) === "secure_desktop", "a UIA act is checked too");
  assert.deepEqual(seen, ["input", "release", "input", "release", "input", "release", "capture", "act"]);
  assert.deepEqual(await c.inputDesktop(), { name: "Winlogon", state: "desktop_locked" });
  s.destroy();
  await hub.close();
});

test("cu6b classifyInputDesktop: Default is ok; a UAC prompt is secure_desktop; anything else (Winlogon, unreadable) is desktop_locked", () => {
  assert.equal(classifyInputDesktop("Default", false), "ok");
  assert.equal(classifyInputDesktop("default", false), "ok");
  assert.equal(classifyInputDesktop("Winlogon", false), "desktop_locked");
  assert.equal(classifyInputDesktop("", false), "desktop_locked", "OpenInputDesktop is refused while locked");
  assert.equal(classifyInputDesktop("Screen-saver", false), "desktop_locked");
  assert.equal(classifyInputDesktop("Winlogon", true), "secure_desktop");
  assert.equal(classifyInputDesktop("", true), "secure_desktop");
  assert.equal(classifyInputDesktop("Default", true), "secure_desktop", "a UAC prompt on the normal desktop still takes the input");
});

test("cu6b fake: route foreground brings the window to the front (level 2), SendInput (level 1) only when asked for", async () => {
  const f = new FakeUia();
  const np = f.addWindow(fakeNotepad());
  const calc = f.addWindow(fakeCalculator());
  f.foreground = np.win.handle;
  // the default stays in the background: Calculator is refused and nothing comes to the front
  await assert.rejects(f.click(calc.win, { x: 5, y: 5 }), (e: UiaError) => (e.code as string) === "background_unavailable");
  await assert.rejects(f.click(calc.win, { x: 5, y: 5 }, { route: "background" }), (e: UiaError) => (e.code as string) === "background_unavailable");
  assert.equal(f.foreground, np.win.handle, "a background act never changes the foreground window");
  assert.ok(!f.calls.some((c) => c.startsWith("front")));
  // level 2: brought to the front, then the UIA pattern (Calculator resumes and its buttons take Invoke)
  const seven = calc.byId("num7Button")!;
  const r2 = await f.click(calc.win, { runtimeId: seven.runtimeId }, { route: "foreground" });
  assert.deepEqual([r2.route, r2.via, r2.front, r2.level, r2.focusChanged], ["uia_pattern", "Invoke", true, 2, true]);
  assert.equal(f.foreground, calc.win.handle);
  assert.equal(calc.nodes.find((n) => n.automationId === "CalculatorResults")!.name, "Display is 7");
  // level 2 by a point still has no window-message route into a UWP frame: the helper says so, it does not send system input by itself
  await assert.rejects(f.click(calc.win, { x: 5, y: 5 }, { route: "foreground" }), (e: UiaError) => (e.code as string) === "background_unavailable");
  assert.ok(!f.inputLog.some((l) => l.startsWith("sendinput")), "no SendInput unless system was asked for");
  // level 1: SendInput, only with system: true
  const r1 = await f.click(calc.win, { x: 5, y: 5 }, { route: "foreground", system: true });
  assert.deepEqual([r1.route, r1.via, r1.front, r1.level], ["system_input", "SendInput", true, 1]);
  assert.ok(f.inputLog.includes("sendinput down left") && f.inputLog.includes("sendinput up left"), f.inputLog.join(" | "));
  await f.key(calc.win, "ctrl+a", { route: "foreground", system: true });
  await f.typeText(calc.win, "12", { route: "foreground", system: true });
  // system without the foreground route is refused before anything happens
  f.foreground = np.win.handle;
  const before = f.inputLog.length;
  await assert.rejects(f.click(calc.win, { x: 5, y: 5 }, { system: true }), (e: UiaError) => e.code === "uia_not_supported");
  assert.equal(f.foreground, np.win.handle);
  assert.equal(f.inputLog.length, before);
  assert.equal(f.held.size, 0);
});

test("cu6b fake: the quiet-input check refuses a foreground act with user_active when the owner touched keyboard or mouse in the last 1 s", async () => {
  assert.equal(UIA_QUIET_MS, 1000);
  const f = new FakeUia();
  const np = f.addWindow(fakeNotepad());
  const calc = f.addWindow(fakeCalculator());
  f.foreground = np.win.handle;
  f.ownerIdleMs = 400;
  const calls = f.calls.length;
  await assert.rejects(f.click(calc.win, { x: 5, y: 5 }, { route: "foreground", system: true }), (e: UiaError) => (e.code as string) === "user_active" && /1 s/.test(e.message));
  await assert.rejects(f.key(calc.win, "Enter", { route: "foreground" }), (e: UiaError) => (e.code as string) === "user_active");
  assert.equal(f.foreground, np.win.handle, "not brought to the front");
  assert.deepEqual(f.inputLog, [], "nothing sent");
  assert.equal(f.calls.length, calls);
  // the background routes do not take the pointer or the focus, so the owner may keep working while they run
  assert.equal((await f.typeText(np.win, "x")).route, "window_message");
  f.ownerIdleMs = 999;
  await assert.rejects(f.click(calc.win, { x: 5, y: 5 }, { route: "foreground", system: true }), (e: UiaError) => (e.code as string) === "user_active");
  f.ownerIdleMs = 1000;
  assert.equal((await f.click(calc.win, { x: 5, y: 5 }, { route: "foreground", system: true })).level, 1);
});

test("cu6b fake: a locked screen answers desktop_locked and a UAC prompt secure_desktop before every act and picture; nothing is sent", async () => {
  const f = new FakeUia();
  const np = f.addWindow(fakeNotepad());
  const calc = f.addWindow(fakeCalculator());
  f.foreground = np.win.handle;
  const add = np.byId("AddButton")!;
  for (const [name, consent, code] of [["Winlogon", false, "desktop_locked"], ["", false, "desktop_locked"], ["Winlogon", true, "secure_desktop"]] as const) {
    f.inputDesktopName = name;
    f.consentPrompt = consent;
    const tabs = np.nodes.length;
    const is = (e: UiaError) => (e.code as string) === code;
    await assert.rejects(f.click(np.win, { x: 5, y: 5 }), is);
    await assert.rejects(f.click(np.win, { runtimeId: add.runtimeId }), is);
    await assert.rejects(f.typeText(np.win, "a"), is);
    await assert.rejects(f.key(np.win, "Enter"), is);
    await assert.rejects(f.scroll(np.win, { x: 5, y: 5 }, { dy: 1 }), is);
    await assert.rejects(f.drag(np.win, { x: 5, y: 5 }, { x: 9, y: 9 }), is);
    await assert.rejects(f.click(calc.win, { x: 5, y: 5 }, { route: "foreground", system: true }), is, "checked before the quiet-input check and the front");
    await assert.rejects(f.act(np.win, add.runtimeId, "invoke"), is, "a UIA act is an act too");
    await assert.rejects(f.closeCreated(np.win, add.runtimeId), is);
    await assert.rejects(f.capture(np.win), is, "a picture of a locked screen is black: refused, not sent");
    assert.deepEqual(await f.inputDesktop(), { name, state: code });
    assert.equal(np.nodes.length, tabs, "the tree did not change");
    assert.deepEqual(f.inputLog, [], "no key or button went anywhere");
    assert.equal(f.foreground, np.win.handle);
    assert.ok(!f.calls.some((c) => c.startsWith("input") || c.startsWith("front") || c.startsWith("act") || c.startsWith("capture") || c.startsWith("closeCreated")), f.calls.join(" | "));
  }
  f.inputDesktopName = "Default";
  f.consentPrompt = false;
  assert.deepEqual(await f.inputDesktop(), { name: "Default", state: "ok" });
  assert.equal((await f.click(np.win, { x: 5, y: 5 })).delivered, true, "unlocked again: input works");
  assert.equal((await f.capture(np.win)).jpeg, FAKE_JPEG_B64);
});

test("cu6b fake: system keys and buttons held when an input fails are released; releaseInput lets go of them on stop", async () => {
  const f = new FakeUia();
  const calc = f.addWindow(fakeCalculator());
  f.failInputAfterPress = 1;
  await assert.rejects(f.drag(calc.win, { x: 10, y: 10 }, { x: 50, y: 40 }, { route: "foreground", system: true }), (e: UiaError) => e.code === "uia_failed");
  assert.equal(f.held.size, 0);
  assert.ok(f.inputLog.includes("sendinput down left") && f.inputLog.includes("release left"), f.inputLog.join(" | "));
  f.failInputAfterPress = 1;
  await assert.rejects(f.key(calc.win, "ctrl+shift+a", { route: "foreground", system: true }), (e: UiaError) => e.code === "uia_failed");
  assert.equal(f.held.size, 0);
  assert.ok(f.inputLog.includes("sendinput down ctrl") && f.inputLog.includes("release ctrl"), f.inputLog.join(" | "));
  f.held.add("alt");
  assert.equal(await f.releaseInput(), 1);
  assert.equal(f.held.size, 0);
});

test("cu6b fixed helper script: desktop check before every act and picture, quiet-input check and front only on route foreground, SendInput only on system", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const start = ps.indexOf("public class TrellisUiaFront");
  assert.ok(start > 0, "a TrellisUiaFront C# class added with Add-Type");
  const cs = ps.slice(start, ps.indexOf("'@", start));
  assert.doesNotMatch(cs, /\$"|\)\s*=>|\bout var\b|\?\./, "C# 5 only");
  for (const m of ["SetForegroundWindow", "SendInput", "GetLastInputInfo", "OpenInputDesktop", "GetUserObjectInformation", "WindowFromPoint", "consent"]) assert.ok(cs.includes(m), `uses ${m}`);
  for (const code of ["user_active", "desktop_locked", "secure_desktop"]) assert.ok(cs.includes(`"${code}"`), `answers ${code}`);
  assert.doesNotMatch(cs, /keybd_event|mouse_event|SetCursorPos/, "SendInput only, never the old system calls");
  // the foreground and system calls exist only in TrellisUiaFront
  const outside = ps.slice(0, start) + ps.slice(ps.indexOf("'@", start));
  assert.doesNotMatch(outside, /DllImport[^\n]*(SetForegroundWindow|SendInput|BringWindowToTop|AttachThreadInput)/);
  const fn = ps.slice(ps.indexOf("function InputAct"), ps.indexOf("\nfunction ", ps.indexOf("function InputAct") + 10));
  const gate = fn.indexOf("DesktopGate");
  assert.ok(gate > 0 && gate < fn.indexOf("FindWin") && gate < fn.indexOf("Quiet") && gate < fn.indexOf("::Front("), "the desktop is checked first, before anything else");
  assert.match(fn, /if \(\$fgRoute\) \{[^}]*::Quiet\(1000\)[^}]*::Front\(/, "front only when route foreground was asked for, after the quiet-input check");
  assert.ok(fn.indexOf("::Quiet(") < fn.indexOf("::Front("));
  assert.match(fn, /\$fgRoute = \(\[string\]\$p\.route -eq 'foreground'\)/);
  assert.match(fn, /if \(\$sys\) \{[^}]*SystemInput/, "SendInput only when system was asked for");
  assert.match(fn, /\$sys -and -not \$fgRoute[^\n]*uia_not_supported/, "system input without the foreground route is refused");
  assert.match(ps, /function DesktopGate \{[^}]*\[TrellisUiaFront\]::Gate\(\)/);
  for (const m of ["act", "capture", "closeCreated", "input"]) {
    const line = ps.split("\n").find((l) => l.trimStart().startsWith(`'${m}' {`));
    assert.ok(line && (/DesktopGate/.test(line) || /InputAct/.test(line)), `'${m}' is checked: ${line}`);
  }
  assert.match(ps, /'desktop'\s*\{[^\n]*InputDesktop/);
});

test("cu6b live-check lock mode (with the fake): pictures and input answer desktop_locked while the owner has the screen locked, and work again after", async () => {
  const f = new FakeUia();
  const np = f.addWindow(fakeNotepad());
  const lines: string[] = [];
  let polls = 0;
  // the owner locks the screen at the 3rd poll and unlocks it at the 6th
  const sleep = async () => {
    polls++;
    if (polls === 3) f.inputDesktopName = "";
    if (polls === 6) f.inputDesktopName = "Default";
  };
  const r = await lockCheck({ layer: f, win: np.win, say: (s) => lines.push(s), sleep, pollMs: 1000, lockWaitMs: 60_000, unlockWaitMs: 90_000 });
  assert.equal(r.ok, true, lines.join("\n"));
  const text = lines.join("\n");
  assert.match(text, /lock the screen/i, "the owner is told what to do");
  assert.match(text, /unlock/i);
  assert.match(text, /picture while locked: desktop_locked/);
  assert.match(text, /input while locked: desktop_locked/);
  assert.match(text, /foreground input while locked: desktop_locked/);
  assert.match(text, /secure_desktop: NOT tested/, "the UAC case is said plainly to be untested live");
  assert.equal(f.held.size, 0);
  assert.ok(!f.calls.some((c) => c.startsWith("front")), "nothing came to the front while locked");
  // never locked within the wait: fails plainly, nothing sent
  const f2 = new FakeUia();
  const np2 = f2.addWindow(fakeNotepad());
  const lines2: string[] = [];
  const r2 = await lockCheck({ layer: f2, win: np2.win, say: (s) => lines2.push(s), sleep: async () => undefined, pollMs: 1000, lockWaitMs: 3000, unlockWaitMs: 3000 });
  assert.equal(r2.ok, false);
  assert.match(lines2.join("\n"), /not locked within 3 s/);
  // a gate that lets input through while locked is a failure
  const f3 = new FakeUia();
  const np3 = f3.addWindow(fakeNotepad());
  let p3 = 0;
  const leaky = Object.assign(Object.create(f3) as FakeUia, { key: async () => ({ delivered: true as const, route: "window_message" as const, via: "WM_KEYDOWN/UP", focusChanged: false, front: false, level: 3 as const }) });
  const r3 = await lockCheck({ layer: leaky, win: np3.win, say: () => undefined, sleep: async () => { p3++; if (p3 === 1) f3.inputDesktopName = "Winlogon"; if (p3 === 2) f3.inputDesktopName = "Default"; }, pollMs: 1000, lockWaitMs: 5000, unlockWaitMs: 5000 });
  assert.equal(r3.ok, false, "input delivered while locked must fail the check");
});
