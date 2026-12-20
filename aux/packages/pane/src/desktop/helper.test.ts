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
  assert.deepEqual(r, { delivered: true, route: "window_message", via: "WM_LBUTTONDOWN/UP", child: "EXCEL7", focusChanged: false });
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
  // never foreground or system input in the helper (cu6b)
  assert.doesNotMatch(ps, /SetForegroundWindow|SendInput|keybd_event|mouse_event|SetCursorPos|BringWindowToTop|SetActiveWindow/);
  const fn = ps.slice(ps.indexOf("function InputAct"), ps.indexOf("\nfunction ", ps.indexOf("function InputAct") + 10));
  assert.match(fn, /finally \{ \[void\]\[TrellisUiaInput\]::ReleaseAll\(\) \}/, "released on every way out of an input");
  assert.match(fn, /background_unavailable/);
  assert.match(fn, /uia_elevated/);
  assert.match(fn, /GetForeground|Foreground\(\)/, "the foreground window is read before and after, never set");
  assert.match(ps, /'input'\s*\{[^}]*InputAct/);
  assert.match(ps, /'release'\s*\{[^}]*ReleaseAll/);
  const tail = ps.slice(ps.lastIndexOf("while (-not $script:quit)"));
  assert.match(tail, /\[TrellisUiaInput\]::ReleaseAll\(\)/, "released when the helper stops or the socket closes");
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
