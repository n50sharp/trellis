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
  s.write(JSON.stringify({ hello: true, token, pid: 77, session: 1, user: "winuser", elevated: false }) + "\n");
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
  assert.deepEqual([c.hello.pid, c.hello.session, c.hello.user], [77, 1, "winuser"]);
  const w = await c.windows();
  assert.deepEqual([w[0]!.handle, w[0]!.pid], ["5", 9]);
  good.destroy();
  await hub.close();
});

test("cu45: the client keeps a window's owner as text from the helper's windows answer, and a window without one has no owner key", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const app = { handle: "100", title: "Untitled - Notepad", className: "Notepad", pid: 10, process: "Notepad" };
  const dialog = { handle: "200", title: "Save as", className: "#32770", pid: 10, process: "Notepad" };
  const s = standIn(port, "t", (m) => (m === "windows" ? [app, { ...dialog, owner: 100 }] : null));
  const c = await hub.helper(2000);
  const wins = await c.windows();
  assert.deepEqual(wins, [app, { ...dialog, owner: "100" }]);
  assert.equal("owner" in wins[0]!, false);
  s.destroy();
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
  const script = registerTaskScript({ scriptPath: "C:\\Program Files\\Trellis\\uia-helper.ps1", port: 51234, tokenFile: "C:\\ProgramData\\Trellis\\uia\\tok", user: "winuser", taskName: "trellis-uia-ab12" });
  assert.match(script, /-LogonType Interactive -RunLevel Limited/);
  assert.match(script, /-UserId 'winuser'/);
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
  const h = await startHelper({ hub, exec, mode: "task", scriptPath: "x.ps1", user: "winuser", writeTokenFile: async () => "tokfile", timeoutMs: 2000 });
  assert.equal(h.client.hello.user, "winuser");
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
  assert.match(body, /'started, but no window appeared in 15 s'/);
  // cu29: "administrator rights" only where Windows says the started program runs as administrator
  assert.match(body, /Elevated\(\$proc\.Id\) -eq 1\) \{ UiaErr 'uia_no_window' '[^']*administrator rights/);
  assert.equal((body.match(/administrator rights/g) ?? []).length, 1);
  assert.match(ps, /'apps'\s*\{[^}]*StartAppsList/);
  assert.match(ps, /function StartAppsList[\s\S]*Get-StartApps/);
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
  const h = await startHelper({ hub, exec, mode: "task", scriptPath: "x.ps1", user: "winuser", writeTokenFile: async () => "tokfile", timeoutMs: 2000 });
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

// --- v1.4.0 cu22: a one-copy app reuses its window; a start-up window is never the answer ------------------------------------
// Design docs/v1.4.0/cu0-computer-use-design.md section 13; real handles and pids from docs/v1.4.0/cu20-desktop-open-close-diagnose.md
// B3, B4. The real LaunchApp text of uia-helper.ps1 RUNS here in PowerShell. Only the edge is faked: the window list, the process
// list, the start itself, the Start menu and the clock. No program is started, no real window is looked at, no real time passes.
interface FakeProc {
  id: number;
  name: string;
  /** null: Windows does not let us read it. */
  path: string | null;
  /** The Windows user it runs as (default: the owner); "" when that cannot be read. */
  sid?: string;
  parent?: number;
  /** TrellisUiaNative.Elevated: 1 administrator, 0 not (default), -1 cannot tell. */
  elevated?: 1 | 0 | -1;
}
interface FakeWin {
  handle: number;
  title: string;
  pid: number;
  cls: string;
  /** Seconds after the launch it is on the screen; `from` below 0 = open before the launch, no `to` = stays. */
  from: number;
  to?: number;
  /** cu29: the words the window shows (its Text elements), as WindowWords reads them. */
  texts?: string[];
}
interface Scenario {
  /** What the helper is sent, as launchRequest() in launch.ts makes it. */
  req: { exe?: string; args?: string[]; appId?: string; title?: string };
  /** Windows in Windows' own order, the front one first. */
  windows: FakeWin[];
  procs: FakeProc[];
  /** The Start menu entry of req.appId: its program and its arguments. */
  link?: { target: string; args?: string };
  /** The pid Start-Process answers. */
  startedPid?: number;
  /** Files on the machine besides the programs of `procs`. */
  files?: string[];
  /** %LOCALAPPDATA% for the helper (default: C:\Users\owner\AppData\Local); "" simulates missing. */
  localAppData?: string;
  /** cu29: what Get-StartApps answers in the owner's session (Windows' own list, stale or not). */
  startApps?: { name: string; appId: string }[];
  /** cu29: the Start menu shortcut files, by full path: the program each starts and its arguments. */
  links?: Record<string, { target: string; args?: string }>;
  /** cu29: App Paths keys: the exe name and the program its default value names. */
  appPaths?: { hive: "HKCU" | "HKLM"; name: string; path: string }[];
}
interface LaunchResult {
  ok: boolean;
  r?: { handle: string; title: string; className: string; pid: number; process: string; reused?: boolean };
  code?: string;
  message?: string;
  /** Fake seconds LaunchApp waited. */
  seconds: number;
  started: { file: string; args: string }[];
}

const OWNER = "S-1-5-21-1-1-1-1001";
const OTHER_USER = "S-1-5-21-1-1-1-1002";

/** The fakes: functions, which PowerShell finds before a cmdlet of the same name. */
const PS_FAKES = String.raw`
$ErrorActionPreference = 'Stop'; $env:SystemRoot = 'C:\Windows'
$env:ProgramW6432 = 'C:\Program Files'; $env:ProgramFiles = 'C:\Program Files'; [Environment]::SetEnvironmentVariable('ProgramFiles(x86)', 'C:\Program Files (x86)')
$env:APPDATA = 'C:\Users\owner\AppData\Roaming'; $env:ProgramData = 'C:\ProgramData'
class TrellisUiaNative {
  static [hashtable]$Map = @{}
  static [int] Elevated([int]$id) { if ([TrellisUiaNative]::Map.ContainsKey($id)) { return [TrellisUiaNative]::Map[$id] }; return -1 }
}
$global:Fake = @{ Ms = 0; Procs = @{}; Files = @(); Started = (New-Object System.Collections.ArrayList)
  S = (ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('@@SCENARIO@@')))) }
$env:LOCALAPPDATA = $(if ($null -eq $Fake.S.localAppData) { 'C:\Users\owner\AppData\Local' } else { [string]$Fake.S.localAppData })
foreach ($x in @($Fake.S.procs)) {
  $Fake.Procs[[int]$x.id] = $x; $Fake.Files += [string]$x.path
  [TrellisUiaNative]::Map[[int]$x.id] = $(if ($null -eq $x.elevated) { 0 } else { [int]$x.elevated })
}
$Fake.Files += @($Fake.S.files)
$Fake.Procs[[int]$PID] = [pscustomobject]@{ id = $PID; name = 'powershell'; path = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' }
# the clock: only Start-Sleep moves it
function FakeNow { [DateTime]::new(2026, 12, 21, 10, 0, 0, [DateTimeKind]::Utc).AddMilliseconds($Fake.Ms) }
function Start-Sleep([int]$Milliseconds, [double]$Seconds) { $Fake.Ms += $Milliseconds + [int](1000 * $Seconds); if ($Fake.Ms -gt 120000) { throw 'LaunchApp was still waiting after 120 s' } }
# the windows on the screen at the fake time, front to back
function TopWindows {
  foreach ($x in @($Fake.S.windows)) {
    if ($Fake.Ms -lt 1000 * $x.from -or ($null -ne $x.to -and $Fake.Ms -ge 1000 * $x.to)) { continue }
    [pscustomobject]@{ Current = [pscustomobject]@{ NativeWindowHandle = [int]$x.handle; Name = [string]$x.title; ProcessId = [int]$x.pid; ClassName = [string]$x.cls } }
  }
}
function FakeExplorer([string]$what) { [void]$Fake.Started.Add([ordered]@{ file = 'explorer.exe'; args = $what }) }
function Start-Process([string]$FilePath, $ArgumentList, [switch]$PassThru) {
  [void]$Fake.Started.Add([ordered]@{ file = $FilePath; args = [string]$ArgumentList })
  if ($PassThru) { [pscustomobject]@{ Id = [int]$Fake.S.startedPid } }
}
function Test-Path { [CmdletBinding()] param([string]$LiteralPath, [string]$PathType) $Fake.Files -contains $LiteralPath }
function Get-Process { [CmdletBinding()] param([int]$Id)
  $x = $Fake.Procs[$Id]; if (-not $x) { throw "no process $Id" }
  [pscustomobject]@{ Id = $Id; ProcessName = [string]$x.name; Path = $x.path; SessionId = 1 }
}
function Get-CimInstance { [CmdletBinding()] param([Parameter(Position = 0)][string]$ClassName, [string]$Filter)
  if ($ClassName -ne 'Win32_Process' -or $Filter -notmatch '^ProcessId\s*=\s*(\d+)$') { throw "the fake has no $ClassName with $Filter" }
  $x = $Fake.Procs[[int]$Matches[1]]
  if ($x) { [pscustomobject]@{ ProcessId = [int]$x.id; ParentProcessId = [int]$x.parent; ExecutablePath = $x.path } }
}
function Invoke-CimMethod { [CmdletBinding()] param([Parameter(Mandatory)]$InputObject, [string]$MethodName)
  if ($MethodName -ne 'GetOwnerSid') { throw "the fake has no method $MethodName" }
  $x = $Fake.Procs[[int]$InputObject.ProcessId]
  [pscustomobject]@{ Sid = $(if ($null -eq $x.sid) { '@@OWNER@@' } elseif ($x.sid) { [string]$x.sid } else { $null }) }
}
function New-Object { [CmdletBinding()] param([Parameter(Position = 0)][string]$TypeName, [Parameter(Position = 1)][object[]]$ArgumentList, [string]$ComObject)
  if (-not $ComObject) { return (Microsoft.PowerShell.Utility\New-Object $TypeName -ArgumentList $ArgumentList) }
  if ($ComObject -eq 'WScript.Shell') {
    $sh = [pscustomobject]@{}
    $sh | Add-Member ScriptMethod CreateShortcut { $l = $Fake.S.links.($args[0]); if (-not $l) { throw "no shortcut $($args[0])" }; [pscustomobject]@{ TargetPath = [string]$l.target; Arguments = [string]$l.args } }
    return $sh
  }
  if ($ComObject -ne 'Shell.Application') { throw "the fake has no $ComObject" }
  $menu = [pscustomobject]@{}
  $menu | Add-Member ScriptMethod NameSpace { if ($args[0] -eq 'shell:AppsFolder') { $this } }
  $menu | Add-Member ScriptMethod ParseName { if ($args[0] -eq $Fake.S.req.appId -and $Fake.S.link) { $this } }
  $menu | Add-Member ScriptMethod ExtendedProperty { switch ($args[0]) { 'System.Link.TargetParsingPath' { $Fake.S.link.target } 'System.Link.Arguments' { $Fake.S.link.args } } }
  $menu
}
# cu29: Windows' own Start list (Get-StartApps), the Start menu folders' shortcut files and the App Paths keys
function Get-StartApps { foreach ($a in @($Fake.S.startApps)) { if ($a) { [pscustomobject]@{ Name = [string]$a.name; AppID = [string]$a.appId } } } }
function Get-ChildItem { [CmdletBinding()] param([string]$LiteralPath, [string]$Filter, [switch]$Recurse, [switch]$File)
  if ($LiteralPath -match '^(HKCU|HKLM):\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths$') {
    $hive = $Matches[1]
    foreach ($k in @($Fake.S.appPaths)) { if ($k -and $k.hive -eq $hive) { $o = [pscustomobject]@{ PSChildName = [string]$k.name; V = [string]$k.path }; $o | Add-Member ScriptMethod GetValue { $this.V }; $o } }
    return
  }
  if (-not $Fake.S.links -or $Filter -ne '*.lnk') { return }
  foreach ($x in $Fake.S.links.PSObject.Properties) { if ($x.Name.StartsWith($LiteralPath.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { [pscustomobject]@{ FullName = $x.Name; Name = ($x.Name -split '\\')[-1] } } }
}
# cu29: the words a window shows
function WindowWords($w) { foreach ($x in @($Fake.S.windows)) { if ([int]$x.handle -eq [int]$w.Current.NativeWindowHandle) { return (@($x.texts) -join ' ') } }; '' }
`;
/** Windows path rules, only for a PowerShell that does not run on Windows. */
const PS_NOT_WINDOWS = String.raw`
class WinPath {
  static [string] GetFileName([string]$p) { return ($p -split '[\\/]')[-1] }
  static [string] GetFileNameWithoutExtension([string]$p) { return ([WinPath]::GetFileName($p) -replace '\.[^.]*$', '') }
  static [string] GetFullPath([string]$p) { return ($p -replace '/', '\') }
}
function Join-Path([string]$Path, [string]$ChildPath) { $Path.TrimEnd('\') + '\' + $ChildPath }
`;
/** Checks first that every start goes to a fake (this may run on the owner's PC), then runs LaunchApp once. */
const PS_RUN = String.raw`
foreach ($x in 'Start-Process', 'Start-Sleep', 'Get-Process', 'Get-CimInstance', 'Invoke-CimMethod', 'New-Object', 'Test-Path', 'TopWindows', 'WindowWords') { if ((Get-Command $x).CommandType -ne 'Function') { throw "$x is not faked" } }
$out = [ordered]@{ ok = $false }
try { $out.r = LaunchApp $Fake.S.req; $out.ok = $true } catch { $out.code = [string]$_.Exception.Data['code']; $out.message = $_.Exception.Message; $out.at = $_.ScriptStackTrace }
$out.seconds = $Fake.Ms / 1000; $out.started = [object[]]$Fake.Started.ToArray()
[Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress -Depth 5))
`;

/** The Windows PowerShell of this machine (from WSL too), else pwsh; undefined when neither starts. */
let shellFound: { exe?: string } | undefined;
function launchShell(): string | undefined {
  shellFound ??= { exe: ["powershell.exe", "pwsh"].find((exe) => spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], { timeout: 60_000, ...PS_WHERE }).status === 0) };
  return shellFound.exe;
}
// powershell.exe cannot start in a WSL folder without a complaint
const PS_WHERE = { env: { ...process.env, POWERSHELL_TELEMETRY_OPTOUT: "1" }, ...(fs.existsSync("/mnt/c") ? { cwd: "/mnt/c" } : {}) };

function launchScript(scenario: Scenario, windowsPaths: boolean): string {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const cut = (from: string, to: string): string => {
    const a = ps.indexOf(`\n${from}`);
    const b = ps.indexOf(`\n${to}`, a + 1);
    assert.ok(a > 0 && b > a, `uia-helper.ps1 has "${from}" up to "${to}"`);
    return ps.slice(a, b);
  };
  const swap = (text: string, from: string, to: string): string => {
    assert.ok(text.includes(from), `the launch code has ${from}`);
    return text.replaceAll(from, to);
  };
  let code = cut("function UiaErr", "function ") + cut("function WinInfo", "function ") + cut("$script:launchRefused = ", "# R100a (v0.11.5)");
  code = swap(code, "& (Join-Path $env:SystemRoot 'explorer.exe') (", "FakeExplorer (");
  code = swap(code, "[DateTime]::UtcNow", "(FakeNow)");
  if (!windowsPaths) code = swap(code, "[System.IO.Path]::", "[WinPath]::");
  assert.doesNotMatch(code, /&\s*[('"$]|Diagnostics\.Process|\\Start-Process|Invoke-Item|Invoke-Expression|ShellExecute/, "nothing left that starts a real program");
  assert.doesNotMatch(code, /\]::(Utc)?Now\b|Get-Date|Stopwatch|TickCount|Thread\]::Sleep/, "nothing left that reads the real clock");
  const fakes = PS_FAKES.replace("@@SCENARIO@@", Buffer.from(JSON.stringify(scenario)).toString("base64")).replace("@@OWNER@@", OWNER);
  return `${fakes}${windowsPaths ? "" : PS_NOT_WINDOWS}${code}\n${PS_RUN}`;
}

function runLaunch(scenario: Scenario): LaunchResult {
  const exe = launchShell()!;
  const script = launchScript(scenario, exe === "powershell.exe" || process.platform === "win32");
  const r = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", "$s=[Console]::In.ReadToEnd(); & ([scriptblock]::Create($s))"], { input: script, encoding: "utf8", timeout: 60_000, ...PS_WHERE });
  const line = (r.stdout ?? "").trim().split(/\r?\n/).pop() ?? "";
  assert.ok(r.status === 0 && line.startsWith("{"), `the harness itself failed (${r.status} ${r.error ?? ""}): ${r.stdout}\n${r.stderr}`);
  const out = JSON.parse(line) as LaunchResult;
  assert.ok(out.ok || out.code, `LaunchApp broke, it did not answer: ${line}`);
  return out;
}

const launchTest = (name: string, fn: () => void): void => {
  test(`cu22: ${name}`, (t) => (launchShell() ? fn() : t.skip("no PowerShell on this machine, so the helper's launch code cannot run")));
};

/** The window LaunchApp must answer, whole; reused only when it was open before. */
function answers(r: LaunchResult, w: FakeWin, proc: string, opts: { reused?: boolean; within?: number } = {}): void {
  const said = `answered ${r.ok ? `window ${r.r?.handle} "${r.r?.title}"` : `${r.code}: ${r.message}`} after ${r.seconds} s`;
  assert.equal(r.ok ? r.r?.handle : r.code, String(w.handle), said);
  assert.deepEqual(r.r, { handle: String(w.handle), title: w.title, className: w.cls, pid: w.pid, process: proc, ...(opts.reused ? { reused: true } : {}) }, said);
  assert.ok(r.seconds <= (opts.within ?? 15), said);
}
function noWindow(r: LaunchResult, message: RegExp = /^started, but no window appeared in 15 s$/): void {
  const said = `answered ${r.ok ? `window ${r.r?.handle} "${r.r?.title}"` : `${r.code}: ${r.message}`} after ${r.seconds} s`;
  assert.equal(r.ok ? r.r?.handle : r.code, "uia_no_window", said);
  assert.match(r.message ?? "", message, said);
}

const EARTH_EXE = "C:\\Program Files\\Google\\Google Earth Pro\\client\\googleearth.exe";
const EARTH = { req: { appId: "{6D809377-6AF0-444B-8957-A3773F02200E}\\Google\\Google Earth Pro\\client\\googleearth.exe", title: "Google Earth Pro" }, link: { target: EARTH_EXE }, files: [EARTH_EXE] };
const earthProc: FakeProc = { id: 3240, name: "googleearth", path: EARTH_EXE };
const earthWin: FakeWin = { handle: 3737626, title: "Google Earth Pro", pid: 3240, cls: "Qt5QWindowIcon", from: -60 };
const EXCEL_EXE = "C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE";
const EXCEL = { req: { appId: "Microsoft.Office.EXCEL.EXE.15", title: "Excel" }, link: { target: EXCEL_EXE }, procs: [{ id: 54844, name: "EXCEL", path: EXCEL_EXE }] };
const excelWin: FakeWin = { handle: 8327834, title: "Excel", pid: 54844, cls: "XLMAIN", from: -60 };
const EDGE_EXE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const edgeProc: FakeProc = { id: 9100, name: "msedge", path: EDGE_EXE };
const edgeWin: FakeWin = { handle: 131842, title: "Inbox - Microsoft Edge", pid: 9100, cls: "Chrome_WidgetWin_1", from: -60 };

// 1. the app is open already and makes no new window
launchTest("Google Earth started again answers its open window, reused", () => {
  answers(runLaunch({ ...EARTH, procs: [earthProc, edgeProc], windows: [edgeWin, earthWin] }), earthWin, "googleearth", { reused: true });
});
launchTest("Excel started again answers its open window, reused", () => {
  answers(runLaunch({ ...EXCEL, windows: [excelWin] }), excelWin, "EXCEL", { reused: true });
});
launchTest("Excel started again with two windows open answers the front one, reused", () => {
  const front = { ...excelWin, handle: 9990001, title: "budget.xlsx - Excel" };
  answers(runLaunch({ ...EXCEL, windows: [front, excelWin] }), front, "EXCEL", { reused: true });
  answers(runLaunch({ ...EXCEL, windows: [excelWin, front] }), excelWin, "EXCEL", { reused: true });
});
launchTest("a full program path with no arguments started again answers the open window, reused", () => {
  answers(runLaunch({ req: { exe: EARTH_EXE, args: [] }, startedPid: 4100, procs: [earthProc], windows: [earthWin] }), earthWin, "googleearth", { reused: true });
});

// 2. a start-up window is never the answer (its title, handle and pid are real; cu20 did not read its class, this one is made up)
const opening: FakeWin = { handle: 5968872, title: "Opening - Excel", pid: 54844, cls: "MsoSplash", from: 1 };
launchTest("Excel's first open answers its real window, not the start-up window Opening - Excel", () => {
  const book = { ...excelWin, title: "Book1", from: 5 };
  answers(runLaunch({ ...EXCEL, windows: [{ ...opening, to: 4 }, book] }), book, "EXCEL");
});
launchTest("a window with an ordinary title that is gone after 0.6 s is not the answer, the one that stays is", () => {
  const book = { ...excelWin, title: "Book1 - Excel", from: 3 };
  answers(runLaunch({ ...EXCEL, windows: [{ ...opening, title: "Excel", to: 1.6 }, book] }), book, "EXCEL");
});
launchTest("only the start-up window for 20 s says the app is still starting", () => {
  const r = runLaunch({ ...EXCEL, windows: [opening] });
  noWindow(r, /still starting/);
  assert.ok(r.seconds <= 21, `waited ${r.seconds} s`);
});

// 3. never another program's or another user's window
launchTest("a new browser window with the app's name in its title is not Google Earth: its own open window is the answer", () => {
  const page = { ...edgeWin, handle: 131999, title: "Google Earth Pro - Download - Edge", from: 2 };
  answers(runLaunch({ ...EARTH, procs: [earthProc, edgeProc], windows: [page, earthWin] }), earthWin, "googleearth", { reused: true });
});
launchTest("an open window with the right title of another program is never reused", () => {
  noWindow(runLaunch({ ...EARTH, procs: [edgeProc], windows: [{ ...edgeWin, title: "Google Earth Pro" }] }));
});
launchTest("the open window of another Windows user is never reused", () => {
  noWindow(runLaunch({ ...EARTH, procs: [{ ...earthProc, sid: OTHER_USER }], windows: [earthWin] }));
});
launchTest("an open window whose owner cannot be read is never reused", () => {
  noWindow(runLaunch({ ...EARTH, procs: [{ ...earthProc, sid: "" }], windows: [earthWin] }));
});
launchTest("a new window of another Windows user is never the answer", () => {
  noWindow(runLaunch({ ...EARTH, procs: [{ ...earthProc, sid: OTHER_USER }], windows: [{ ...earthWin, from: 2 }] }));
});
launchTest("a new window whose owner cannot be read, and that Windows does not say runs as administrator, is never the answer", () => {
  noWindow(runLaunch({ ...EARTH, procs: [{ ...earthProc, path: null, sid: "", elevated: -1 }], windows: [{ ...earthWin, from: 2 }] }));
});
launchTest("a new window of an administrator's program is still answered (its owner cannot be read, Windows says administrator)", () => {
  const w = { ...earthWin, from: 2 };
  answers(runLaunch({ ...EARTH, procs: [{ ...earthProc, path: null, sid: "", elevated: 1 }], windows: [w] }), w, "googleearth");
});
launchTest("a browser started with a web address never takes the owner's open browser window", () => {
  const r = runLaunch({ req: { exe: EDGE_EXE, args: ["https://example.com/"] }, startedPid: 9200, procs: [edgeProc], windows: [edgeWin] });
  noWindow(r);
  assert.deepEqual(r.started, [{ file: EDGE_EXE, args: "https://example.com/" }]);
});
launchTest("a Start menu entry with arguments never takes another app's window of the same program", () => {
  const java = "C:\\Program Files\\Java\\bin\\javaw.exe";
  noWindow(runLaunch({ req: { appId: "Example.JavaApp", title: "Example App" }, link: { target: java, args: "-jar a.jar" }, procs: [{ id: 6100, name: "javaw", path: java }], windows: [{ handle: 6101, title: "Another Java App", pid: 6100, cls: "SunAwtFrame", from: -60 }] }));
});
launchTest("File Explorer never answers the desktop or the taskbar", () => {
  const explorer = "C:\\Windows\\explorer.exe";
  noWindow(runLaunch({
    req: { exe: "explorer.exe", title: "File Explorer" },
    startedPid: 7100,
    procs: [{ id: 5200, name: "explorer", path: explorer }],
    windows: [{ handle: 65800, title: "Taskbar", pid: 5200, cls: "Shell_TrayWnd", from: -60 }, { handle: 65900, title: "Program Manager", pid: 5200, cls: "Progman", from: -60 }],
  }));
});

// 4. shells and system tools: refused as before, nothing started, whatever is open
for (const [what, req, file] of [
  ["cmd.exe", { exe: "cmd.exe", title: "cmd" }, "C:\\Windows\\System32\\cmd.exe"],
  ["powershell.exe", { exe: "powershell.exe", title: "powershell" }, "C:\\Windows\\System32\\powershell.exe"],
  ["the full path of cmd.exe", { exe: "C:\\Windows\\System32\\cmd.exe", args: [] }, "C:\\Windows\\System32\\cmd.exe"],
  ["a Start menu entry of cmd.exe", { appId: "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\cmd.exe", title: "Command Prompt" }, "C:\\Windows\\System32\\cmd.exe"],
] as const) {
  launchTest(`${what} is refused and nothing starts, also with its window open`, () => {
    const r = runLaunch({ req: { ...req, args: "args" in req ? [] : undefined }, link: { target: file }, procs: [{ id: 8100, name: "shell", path: file }], windows: [{ handle: 8101, title: "Command Prompt", pid: 8100, cls: "ConsoleWindowClass", from: -60 }] });
    assert.equal(r.code, "uia_not_supported", JSON.stringify(r));
    assert.match(r.message ?? "", /shells and system tools are not allowed/);
    assert.deepEqual(r.started, []);
  });
}

// 5. first opens stay as they were
launchTest("Google Earth's first open answers its new window", () => {
  const w = { ...earthWin, from: 3 };
  const r = runLaunch({ ...EARTH, procs: [earthProc, edgeProc], windows: [w, edgeWin] });
  answers(r, w, "googleearth");
  assert.deepEqual(r.started, [{ file: "explorer.exe", args: `shell:AppsFolder\\${EARTH.req.appId}` }]);
});
launchTest("Calculator, whose window belongs to ApplicationFrameHost, answers its new window", () => {
  const w: FakeWin = { handle: 264310, title: "Calculator", pid: 4776, cls: "ApplicationFrameWindow", from: 1 };
  const r = runLaunch({ req: { exe: "calc.exe", title: "Calculator" }, startedPid: 8200, files: ["C:\\Windows\\System32\\calc.exe"], procs: [{ id: 4776, name: "ApplicationFrameHost", path: "C:\\Windows\\System32\\ApplicationFrameHost.exe" }], windows: [w] });
  answers(r, w, "ApplicationFrameHost");
  assert.equal(r.started.length, 1);
});
launchTest("a program that opens a second window answers the new one, not the open one", () => {
  const w = { ...edgeWin, handle: 131843, title: "New tab - Microsoft Edge", from: 2 };
  answers(runLaunch({ req: { appId: "MSEdge", title: "Microsoft Edge" }, link: { target: EDGE_EXE }, procs: [edgeProc], windows: [w, edgeWin] }), w, "msedge");
});

test("cu22: the client keeps reused from the helper's answer", async () => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const win = { handle: "3737626", title: "Google Earth Pro", className: "Qt5QWindowIcon", pid: 3240, process: "googleearth" };
  let n = 0;
  const s = standIn(port, "t", (m) => (m !== "launch" ? null : n++ === 0 ? win : { ...win, reused: true }));
  const c = await hub.helper(2000);
  assert.equal("reused" in (await c.launch(EARTH.req)), false, "a new window says nothing about reuse");
  assert.deepEqual(await c.launch(EARTH.req), { ...win, reused: true });
  s.destroy();
  await hub.close();
});

// --- v1.4.0 cu23: built-in apps in WindowsApps and Store app id fallback -----------------------------------------------------
// Verified on Ryzen (docs/v1.4.0/cu20/paint-lookup-check.txt): mspaint.exe is absent from System32 and Windows, present as an
// execution alias in %LOCALAPPDATA%\Microsoft\WindowsApps\mspaint.exe, and registered as Microsoft.Paint_8wekyb3d8bbwe!App.
const launchTest23 = (name: string, fn: () => void): void => {
  test(`cu23: ${name}`, (t) => (launchShell() ? fn() : t.skip("no PowerShell on this machine, so the helper's launch code cannot run")));
};

const PAINT_STORE_ID = "Microsoft.Paint_8wekyb3d8bbwe!App";
const PAINT_WINDOWS_APPS = "C:\\Users\\owner\\AppData\\Local\\Microsoft\\WindowsApps\\mspaint.exe";
const PAINT_SYSTEM32 = "C:\\Windows\\System32\\mspaint.exe";
const paintProc: FakeProc = { id: 4410, name: "mspaint", path: "C:\\Program Files\\WindowsApps\\Microsoft.Paint_11.2609.441.0_x64__8wekyb3d8bbwe\\PaintApp\\mspaint.exe" };
const paintWin: FakeWin = { handle: 441001, title: "Untitled - Paint", pid: 4410, cls: "MSPaintApp", from: 1 };

// 1. built-in lookup falls back to WindowsApps, then Store app id
launchTest23("Paint not in System32 or Windows folder starts from %LOCALAPPDATA%\\Microsoft\\WindowsApps\\mspaint.exe", () => {
  const r = runLaunch({ req: { exe: "mspaint.exe", title: "Paint" }, startedPid: 4411, files: [PAINT_WINDOWS_APPS], procs: [paintProc], windows: [paintWin] });
  answers(r, paintWin, "mspaint");
  assert.deepEqual(r.started, [{ file: PAINT_WINDOWS_APPS, args: "" }]);
});
launchTest23("Paint absent from System32, Windows folder, and WindowsApps starts by Store app id Microsoft.Paint_8wekyb3d8bbwe!App", () => {
  const r = runLaunch({ req: { exe: "mspaint.exe", title: "Paint" }, procs: [paintProc], windows: [paintWin] });
  answers(r, paintWin, "mspaint");
  assert.deepEqual(r.started, [{ file: "explorer.exe", args: `shell:AppsFolder\\${PAINT_STORE_ID}` }]);
});
launchTest23("Paint absent everywhere with empty LOCALAPPDATA starts by Store app id Microsoft.Paint_8wekyb3d8bbwe!App", () => {
  const r = runLaunch({ req: { exe: "mspaint.exe", title: "Paint" }, localAppData: "", procs: [paintProc], windows: [paintWin] });
  answers(r, paintWin, "mspaint");
  assert.deepEqual(r.started, [{ file: "explorer.exe", args: `shell:AppsFolder\\${PAINT_STORE_ID}` }]);
});
launchTest23("Paint in System32 still starts from System32, not WindowsApps or Store app id", () => {
  const r = runLaunch({ req: { exe: "mspaint.exe", title: "Paint" }, startedPid: 4411, files: [PAINT_SYSTEM32, PAINT_WINDOWS_APPS], procs: [paintProc], windows: [paintWin] });
  answers(r, paintWin, "mspaint");
  assert.deepEqual(r.started, [{ file: PAINT_SYSTEM32, args: "" }]);
});
launchTest23("another allowed built-in (notepad.exe) not in Windows folders starts from WindowsApps", () => {
  const notepadAlias = "C:\\Users\\owner\\AppData\\Local\\Microsoft\\WindowsApps\\notepad.exe";
  const notepadProc: FakeProc = { id: 5510, name: "Notepad", path: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad_11.0_x64__8wekyb3d8bbwe\\Notepad\\Notepad.exe" };
  const notepadWin: FakeWin = { handle: 551001, title: "Untitled - Notepad", pid: 5510, cls: "Notepad", from: 1 };
  const r = runLaunch({ req: { exe: "notepad.exe", title: "Notepad" }, startedPid: 5511, files: [notepadAlias], procs: [notepadProc], windows: [notepadWin] });
  answers(r, notepadWin, "Notepad");
  assert.deepEqual(r.started, [{ file: notepadAlias, args: "" }]);
});
launchTest23("another allowed built-in (notepad.exe) absent everywhere with no known Store id answers 'is not on this machine'", () => {
  const r = runLaunch({ req: { exe: "notepad.exe", title: "Notepad" }, procs: [], windows: [] });
  assert.equal(r.code, "uia_failed", JSON.stringify(r));
  assert.equal(r.message, "notepad.exe is not on this machine");
  assert.deepEqual(r.started, []);
});

// 2. only apps already on the allowed list use this lookup
launchTest23("an app not on the allowed list (python.exe) is not looked up in WindowsApps and answers 'is not on this machine'", () => {
  const r = runLaunch({ req: { exe: "python.exe", title: "Python" }, files: ["C:\\Users\\owner\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe"], procs: [], windows: [] });
  assert.equal(r.code, "uia_failed", JSON.stringify(r));
  assert.equal(r.message, "python.exe is not on this machine");
  assert.deepEqual(r.started, []);
});
test("cu23: the helper's allowed built-in list matches launch.ts BUILTINS", () => {
  const launchTs = fs.readFileSync(new URL("./launch.ts", import.meta.url), "utf8");
  const tsBlock = launchTs.match(/const BUILTINS[^=]*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(tsBlock, "launch.ts must define BUILTINS");
  const tsBuiltins = [...new Set([...tsBlock[1]!.matchAll(/exe:\s*"([^"]+)"/g)].map((m) => m[1]!.toLowerCase()))].sort();

  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const psBlock = ps.match(/\$script:launchBuiltins\s*=\s*@\{([\s\S]*?)\}/);
  assert.ok(psBlock, "uia-helper.ps1 must define $script:launchBuiltins hashtable");
  const psBuiltins = [...new Set([...psBlock[1]!.matchAll(/['"]([^'"]+)['"]\s*=/g)].map((m) => m[1]!.toLowerCase()))].sort();

  assert.deepEqual(psBuiltins, tsBuiltins);
});

// 3. shells, system tools and every name the refused list holds stay refused
launchTest23("every name in launchRefused stays refused even when present in WindowsApps", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const m = ps.match(/\$script:launchRefused\s*=\s*@\(([^)]+)\)/);
  assert.ok(m, "uia-helper.ps1 must define $script:launchRefused");
  const refused = [...m[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]!);
  assert.equal(refused.length, 18);
  for (const name of refused) {
    const r = runLaunch({
      req: { exe: `${name}.exe`, title: name },
      files: [`C:\\Users\\owner\\AppData\\Local\\Microsoft\\WindowsApps\\${name}.exe`],
      procs: [],
      windows: [],
    });
    assert.equal(r.code, "uia_not_supported", `${name}: ${JSON.stringify(r)}`);
    assert.match(r.message ?? "", /shells and system tools are not allowed/, `${name}: ${r.message}`);
    assert.deepEqual(r.started, [], `${name}: started unexpectedly`);
  }
});

// 4. a name on no list still answers 'is not on this machine'
launchTest23("a name on no list (nosuchapp.exe) answers 'is not on this machine'", () => {
  const r = runLaunch({ req: { exe: "nosuchapp.exe", title: "No Such App" }, procs: [], windows: [] });
  assert.equal(r.code, "uia_failed", JSON.stringify(r));
  assert.equal(r.message, "nosuchapp.exe is not on this machine");
  assert.deepEqual(r.started, []);
});

// --- v1.4.0 cu24: the helper closes a window; an app that asks to save keeps its window ----------------------------------------
// Why: docs/v1.4.0/cu20-desktop-open-close-diagnose.md B6 (close-app answers 501). The route is cu25; this is the helper's verb.
// As for cu22, the real close text of uia-helper.ps1 RUNS here, in Windows PowerShell with the real UI Automation types; only the
// window tree is faked. Every pattern call that reaches a window or a button is written down, so "never clicks Save or Don't save"
// is checked, not assumed. No real window is looked at or closed.
import * as helperModule from "./helper.ts";

type CloseAnswer = { state: string };
type Closer = { closeWindow(win: { handle: string; title: string; className: string; pid: number; process: string }): Promise<CloseAnswer> };

/** One element of a faked window: a button, a text, or (type Window) a dialog of the app. */
interface FakeKid {
  type: "Button" | "Text" | "Window";
  name: string;
  modal?: boolean;
  kids?: FakeKid[];
}
interface CloseWin {
  handle: number;
  title: string;
  pid: number;
  cls: string;
  /** Seconds after Close until the window is gone; absent = it stays. */
  goneAfter?: number;
  /** What the window shows from the start, and what it shows once it was asked to close. */
  kids?: FakeKid[];
  asks?: FakeKid[];
  /** A window of its own (not under this one) the app shows once it was asked to close. */
  asksApart?: { handle: number; title: string; cls: string; modal: boolean; kids: FakeKid[] };
  /** What the Close call itself throws. */
  closeThrows?: string;
  /** The window has no WindowPattern. */
  noPattern?: boolean;
  /** This is a modal dialog of its own; another window of the app waits for it. */
  modal?: boolean;
  blocked?: boolean;
}
interface CloseScenario {
  req: { handle: string; pid: number };
  windows: CloseWin[];
  procs: FakeProc[];
}
interface CloseResult {
  ok: boolean;
  r?: CloseAnswer;
  code?: string;
  message?: string;
  seconds: number;
  /** Every call that reached a window or an element: "close 591416", "invoke Don't save". */
  did: string[];
}

const PS_CLOSE_FAKES = String.raw`
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$AE = [System.Windows.Automation.AutomationElement]
$script:selfElevated = $false
$Fake.Did = [System.Collections.ArrayList]::new(); $Fake.AskedAt = @{}   # not New-Object: the fake one above answers an empty list as nothing
function Fits($el, $cond) {
  if ($cond -is [System.Windows.Automation.AndCondition]) { foreach ($x in $cond.GetConditions()) { if (-not (Fits $el $x)) { return $false } }; return $true }
  if ($cond -is [System.Windows.Automation.OrCondition]) { foreach ($x in $cond.GetConditions()) { if (Fits $el $x) { return $true } }; return $false }
  if ($cond -is [System.Windows.Automation.PropertyCondition]) {
    if ($cond.Property -eq $AE::NameProperty) { if ($cond.Flags -band [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase) { return $el.Current.Name -ieq $cond.Value } else { return $el.Current.Name -ceq $cond.Value } }
    if ($cond.Property -eq $AE::ControlTypeProperty) { return $el.Current.ControlType.Id -eq [int]$cond.Value }
    throw "the fake tree has no $($cond.Property.ProgrammaticName)"
  }
  if ($cond -eq [System.Windows.Automation.Condition]::TrueCondition) { return $true }
  throw "the fake tree has no $($cond.GetType().Name)"
}
function FakeEl($spec, [int]$procId) {
  $kids = @($spec.kids | Where-Object { $_ } | ForEach-Object { FakeEl $_ $procId })
  $e = [pscustomobject]@{ Spec = $spec; Kids = $kids; Current = [pscustomobject]@{ NativeWindowHandle = [int]$spec.handle; Name = [string]$spec.name; ProcessId = $procId; ClassName = [string]$spec.cls; ControlType = [System.Windows.Automation.ControlType]::($spec.type) } }
  $e | Add-Member ScriptMethod All { param($scope) foreach ($k in $this.Kids) { $k; if ("$scope" -eq 'Descendants') { $k.All($scope) } } }
  $e | Add-Member ScriptMethod FindAll { param($scope, $cond) @(foreach ($k in @($this.All($scope))) { if ($k -and (Fits $k $cond)) { $k } }) }
  $e | Add-Member ScriptMethod FindFirst { param($scope, $cond) @($this.FindAll($scope, $cond))[0] }
  $e | Add-Member ScriptMethod SetFocus { [void]$Fake.Did.Add("focus $($this.Current.Name)") }
  $e | Add-Member ScriptMethod GetCurrentPattern { param($pattern)
    if ($pattern -ne [System.Windows.Automation.WindowPattern]::Pattern) {
      $o = [pscustomobject]@{ Name = $this.Current.Name }
      foreach ($call in 'Invoke', 'Select', 'Toggle') { $o | Add-Member ScriptMethod $call ([scriptblock]::Create("[void]$" + "Fake.Did.Add('$($call.ToLower()) ' + $" + "this.Name)")) }
      return $o
    }
    if ($this.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window -or $this.Spec.noPattern) { throw 'Unsupported Pattern.' }
    $busy = $this.Spec.blocked -or @($this.Kids | Where-Object { $_.Spec.modal }).Count -gt 0
    $o = [pscustomobject]@{ Spec = $this.Spec; Current = [pscustomobject]@{ IsModal = [bool]$this.Spec.modal
        WindowInteractionState = $(if ($busy) { [System.Windows.Automation.WindowInteractionState]::BlockedByModalWindow } else { [System.Windows.Automation.WindowInteractionState]::ReadyForUserInteraction }) } }
    $o | Add-Member ScriptMethod Close {
      [void]$Fake.Did.Add("close $($this.Spec.handle)"); $Fake.AskedAt[[int]$this.Spec.handle] = $Fake.Ms
      if ($this.Spec.closeThrows) { throw $this.Spec.closeThrows }
    }
    $o
  }
  $e
}
# the windows on the screen now: one asked to close is gone after goneAfter, or shows what it asks
function TopWindows {
  foreach ($x in @($Fake.S.windows)) {
    $asked = $Fake.AskedAt.ContainsKey([int]$x.handle)
    if ($asked -and $null -ne $x.goneAfter -and ($Fake.Ms - $Fake.AskedAt[[int]$x.handle]) -ge 1000 * $x.goneAfter) { continue }
    FakeEl ([pscustomobject]@{ type = 'Window'; handle = $x.handle; name = $x.title; cls = $x.cls; noPattern = $x.noPattern; modal = $x.modal; blocked = $x.blocked; closeThrows = $x.closeThrows; kids = @(@($x.kids) + $(if ($asked) { @($x.asks) })) }) $x.pid
    if ($asked -and $x.asksApart) { $d = $x.asksApart; FakeEl ([pscustomobject]@{ type = 'Window'; handle = $d.handle; name = $d.title; cls = $d.cls; modal = $d.modal; kids = $d.kids }) $x.pid }
  }
}
`;
const PS_CLOSE_RUN = String.raw`
foreach ($x in 'Start-Process', 'Start-Sleep', 'Get-Process', 'TopWindows') { if ((Get-Command $x).CommandType -ne 'Function') { throw "$x is not faked" } }
$out = [ordered]@{ ok = $false }
if (-not (Get-Command CloseWindow -ErrorAction SilentlyContinue)) { $out.code = 'no_close_verb'; $out.message = 'the helper has no CloseWindow' }
else { try { $out.r = CloseWindow $Fake.S.req; $out.ok = $true } catch { $out.code = [string]$_.Exception.Data['code']; $out.message = $_.Exception.Message; $out.at = $_.ScriptStackTrace } }
$out.seconds = $Fake.Ms / 1000; $out.did = [object[]]$Fake.Did.ToArray()
[Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress -Depth 5))
`;

function runClose(scenario: CloseScenario): CloseResult {
  const script = launchScript({ ...scenario, windows: scenario.windows as unknown as FakeWin[] } as unknown as Scenario, true)
    .replace(PS_RUN, () => PS_CLOSE_FAKES + PS_CLOSE_RUN);
  assert.ok(script.includes(PS_CLOSE_RUN), "the close run replaced the launch run");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$s=[Console]::In.ReadToEnd(); & ([scriptblock]::Create($s))"], { input: script, encoding: "utf8", timeout: 60_000, ...PS_WHERE });
  const line = (r.stdout ?? "").trim().split(/\r?\n/).pop() ?? "";
  assert.ok(r.status === 0 && line.startsWith("{"), `the harness itself failed (${r.status} ${r.error ?? ""}): ${r.stdout}\n${r.stderr}`);
  const out = JSON.parse(line) as CloseResult;
  assert.ok(out.ok || out.code, `CloseWindow broke, it did not answer: ${line}`);
  return out;
}
const closeTest = (name: string, fn: () => void): void => {
  test(`cu24: ${name}`, (t) => (launchShell() === "powershell.exe" ? fn() : t.skip("no Windows PowerShell on this machine, so the helper's close code cannot run")));
};

const notepadProcC: FakeProc = { id: 9001, name: "Notepad", path: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad_11.0_x64__8wekyb3d8bbwe\\Notepad\\Notepad.exe" };
const notepadWinC: CloseWin = { handle: 591416, title: "Untitled - Notepad", pid: 9001, cls: "Notepad", goneAfter: 0.4 };
const NOTEPAD_REQ = { handle: "591416", pid: 9001 };
const bookC: CloseWin = { handle: 8327834, title: "Book1 - Excel", pid: 54844, cls: "XLMAIN", kids: [{ type: "Button", name: "Save" }] };
const EXCEL_REQ = { handle: "8327834", pid: 54844 };
const button = (name: string): FakeKid => ({ type: "Button", name });
/** The helper answered this state, and the only thing that reached the desktop was the one Close. */
function closeAnswers(r: CloseResult, state: string, did: string[]): void {
  assert.equal(r.ok ? r.r?.state : `${r.code}: ${r.message}`, state, JSON.stringify(r));
  assert.deepEqual(r.did, did, "what reached the desktop");
}
function closeRefuses(r: CloseResult, code: string, message: RegExp): void {
  assert.equal(r.ok ? `state ${r.r?.state}` : r.code, code, JSON.stringify(r));
  assert.match(r.message ?? "", message);
  assert.deepEqual(r.did, [], "nothing reached the desktop");
}

// 1. the window closes through WindowPattern.Close
closeTest("a window is closed through WindowPattern.Close and the answer waits until it is gone", () => {
  const other: CloseWin = { ...notepadWinC, handle: 591999, title: "owner-notes.txt - Notepad" };
  const r = runClose({ req: NOTEPAD_REQ, procs: [notepadProcC], windows: [other, notepadWinC] });
  closeAnswers(r, "closed", ["close 591416"]);
  assert.ok(r.seconds >= 0.4 && r.seconds < 2, `answered after ${r.seconds} s`);
});
closeTest("an app with a Save button on its ribbon that takes 6 s to close is closed, not asks_to_save", () => {
  closeAnswers(runClose({ req: EXCEL_REQ, procs: EXCEL.procs, windows: [{ ...bookC, goneAfter: 6 }] }), "closed", ["close 8327834"]);
});
closeTest("a window that went away while Close was running is closed, even when the call itself failed", () => {
  closeAnswers(runClose({ req: NOTEPAD_REQ, procs: [notepadProcC], windows: [{ ...notepadWinC, goneAfter: 0, closeThrows: "The target element corresponds to UI that is no longer available." }] }), "closed", ["close 591416"]);
});
closeTest("a window that never closes and asks nothing about saving is an error in plain words, and stays", () => {
  const stays: CloseWin = { ...notepadWinC, goneAfter: undefined };
  const r = runClose({ req: NOTEPAD_REQ, procs: [notepadProcC], windows: [stays] });
  assert.equal(r.code, "uia_failed", JSON.stringify(r));
  assert.match(r.message ?? "", /still open/);
  assert.ok(r.seconds <= 16, `waited ${r.seconds} s`);
  const q = runClose({ req: NOTEPAD_REQ, procs: [notepadProcC], windows: [{ ...stays, asks: [{ type: "Window", name: "Notepad", modal: true, kids: [{ type: "Text", name: "Close all tabs?" }, button("Close all"), button("Cancel")] }] }] });
  assert.equal(q.code, "uia_failed", JSON.stringify(q));
  assert.match(q.message ?? "", /asks something/);
  assert.deepEqual(q.did, ["close 591416"]);
});
closeTest("a window Windows gives no way to close is refused", () => {
  closeRefuses(runClose({ req: NOTEPAD_REQ, procs: [notepadProcC], windows: [{ ...notepadWinC, noPattern: true }] }), "uia_not_supported", /cannot be closed/);
});

// 2. the program id must be the window's
closeTest("a window whose program id does not match the handle is refused and not touched", () => {
  closeRefuses(runClose({ req: { handle: "591416", pid: 4242 }, procs: [notepadProcC], windows: [notepadWinC] }), "uia_stale", /another program/);
});
closeTest("a request without a window handle or a program id is refused, it does not say already closed", () => {
  for (const req of [{ handle: "", pid: 9001 }, { handle: "0", pid: 9001 }, { handle: "591416", pid: 0 }]) closeRefuses(runClose({ req, procs: [notepadProcC], windows: [notepadWinC] }), "uia_not_supported", /handle and its program id/);
});

// 3. the save question: reported, never answered
const SAVE_QUESTIONS: [string, CloseWin, { handle: string; pid: number }, FakeProc[]][] = [
  ["Notepad asks inside its own window", { ...notepadWinC, goneAfter: undefined, asks: [{ type: "Text", name: "Do you want to save changes to Untitled?" }, button("Save"), button("Don't save"), button("Cancel")] }, NOTEPAD_REQ, [notepadProcC]],
  ["Notepad asks with a curly apostrophe", { ...notepadWinC, goneAfter: undefined, asks: [button("Save"), button("Don\u2019t save"), button("Cancel")] }, NOTEPAD_REQ, [notepadProcC]],
  ["Excel asks in a dialog under its window", { ...bookC, asks: [{ type: "Window", name: "Microsoft Excel", modal: true, kids: [{ type: "Text", name: "Want to save your changes to 'Book1'?" }, button("Save"), button("Don't Save"), button("Cancel")] }] }, EXCEL_REQ, EXCEL.procs],
  ["an app asks Yes or No in a dialog of its own", { ...bookC, asksApart: { handle: 77001, title: "Example App", cls: "#32770", modal: true, kids: [{ type: "Text", name: "The drawing has unsaved changes. Keep them?" }, button("Yes"), button("No"), button("Cancel")] } }, EXCEL_REQ, EXCEL.procs],
];
for (const [what, w, req, procs] of SAVE_QUESTIONS) {
  closeTest(`${what}: asks_to_save, no button is pressed, the window stays`, () => {
    const r = runClose({ req, procs, windows: [w] });
    closeAnswers(r, "asks_to_save", [`close ${w.handle}`]);
    assert.ok(r.seconds < 2, `answered after ${r.seconds} s`);
  });
}
closeTest("a close that fails because the app is already asking to save still says asks_to_save", () => {
  const [, w, req, procs] = SAVE_QUESTIONS[2]!;
  closeAnswers(runClose({ req, procs, windows: [{ ...w, kids: [...w.kids!, ...w.asks!], asks: [], closeThrows: "Operation cannot be performed." }] }), "asks_to_save", ["close 8327834"]);
});
closeTest("asked a second time while the app's save dialog (a window of its own) is still up: asks_to_save again", () => {
  const dialog: CloseWin = { handle: 77001, title: "Example App", pid: bookC.pid, cls: "#32770", modal: true, kids: [{ type: "Text", name: "The drawing has unsaved changes. Keep them?" }, button("Yes"), button("No")] };
  closeAnswers(runClose({ req: EXCEL_REQ, procs: EXCEL.procs, windows: [{ ...bookC, blocked: true, closeThrows: "Operation cannot be performed." }, dialog] }), "asks_to_save", ["close 8327834"]);
  // the same dialog, but this window does not wait for it: it is another window's question, so it is not reported as this one's
  const r = runClose({ req: EXCEL_REQ, procs: EXCEL.procs, windows: [bookC, dialog] });
  assert.equal(r.code, "uia_failed", JSON.stringify(r));
  assert.deepEqual(r.did, ["close 8327834"]);
});

// 4. already gone
closeTest("a window that is already gone answers already_closed", () => {
  closeAnswers(runClose({ req: NOTEPAD_REQ, procs: [notepadProcC], windows: [{ ...notepadWinC, handle: 591999 }] }), "already_closed", []);
});

// 5. what Kheira does not start, it does not close
closeTest("every name of launchRefused, and the terminal window a shell runs in, is refused by the helper", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const refused = [...ps.match(/\$script:launchRefused\s*=\s*@\(([^)]+)\)/)![1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!);
  assert.equal(refused.length, 18);
  for (const name of [...refused, "CMD", "WindowsTerminal", "OpenConsole"]) {
    closeRefuses(runClose({ req: { handle: "8101", pid: 8100 }, procs: [{ id: 8100, name, path: `C:\\Windows\\System32\\${name}.exe` }], windows: [{ handle: 8101, title: "a tool", pid: 8100, cls: "ConsoleWindowClass", goneAfter: 0 }] }), "uia_not_supported", /shells and system tools are not allowed/);
  }
});
closeTest("the desktop and the taskbar are refused, a folder window closes", () => {
  const procs: FakeProc[] = [{ id: 5200, name: "explorer", path: "C:\\Windows\\explorer.exe" }];
  for (const cls of ["Progman", "Shell_TrayWnd"]) closeRefuses(runClose({ req: { handle: "65900", pid: 5200 }, procs, windows: [{ handle: 65900, title: "Program Manager", pid: 5200, cls, goneAfter: 0 }] }), "uia_not_supported", /desktop or the taskbar/);
  closeAnswers(runClose({ req: { handle: "65901", pid: 5200 }, procs, windows: [{ handle: 65901, title: "Downloads", pid: 5200, cls: "CabinetWClass", goneAfter: 0.3 }] }), "closed", ["close 65901"]);
});
closeTest("a program that runs as administrator, or whose name cannot be read, is refused", () => {
  closeRefuses(runClose({ req: NOTEPAD_REQ, procs: [{ ...notepadProcC, elevated: 1 }], windows: [notepadWinC] }), "uia_elevated", /administrator/);
  closeRefuses(runClose({ req: NOTEPAD_REQ, procs: [], windows: [notepadWinC] }), "uia_not_supported", /which program/);
});

test("cu24: the fixed helper script checks the desktop before a close, uses WindowPattern.Close only, and never presses, types or stops a program", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  assert.match(ps, /\n    'close' \{ DesktopGate; return \(CloseWindow \$p\) \}/);
  const start = ps.indexOf("\nfunction CloseRefused");
  const end = ps.indexOf("\n# R100a (v0.11.5)", start);
  assert.ok(start > 0 && end > start, "the close functions stand before R100a");
  const body = ps.slice(start, end);
  assert.match(body, /WindowPattern\]::Pattern/);
  assert.equal((body.match(/\.Close\(\)/g) ?? []).length, 1, "one place closes");
  assert.doesNotMatch(body, /Invoke\(|InvokePattern|Select\(|Toggle\(|SetValue|SendKeys|SetFocus|PostMessage|SendInput|TrellisUiaInput|TrellisUiaFront|Stop-Process|taskkill|\.Kill\(/i);
});

// the client, over a real socket to a stand-in helper
test("cu24 client: close sends the handle and the program id and reads the state back; codes are kept; an old helper says it needs the newer one", async (t) => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  t.after(() => (s.destroy(), hub.close())); // also when a check fails: an open socket keeps the whole run waiting
  const seen: { m: string; p: Record<string, unknown> }[] = [];
  const s = standIn(port, "t", (m, p) => {
    seen.push({ m, p });
    if (p["handle"] === "1") return { state: "closed" };
    if (p["handle"] === "2") return { state: "asks_to_save" };
    if (p["handle"] === "3") return { state: "already_closed" };
    if (p["handle"] === "4") throw new UiaError("uia_stale", "that window now belongs to another program");
    if (p["handle"] === "5") throw new UiaError("uia_failed", "unknown method close");
    return { state: "who knows" };
  });
  const c = (await hub.helper(2000)) as unknown as Closer;
  const win = (handle: string, more: Partial<typeof W5> = {}) => ({ ...W5, handle, ...more });
  assert.deepEqual(await c.closeWindow(win("1")), { state: "closed" });
  assert.deepEqual(await c.closeWindow(win("2")), { state: "asks_to_save" });
  assert.deepEqual(await c.closeWindow(win("3")), { state: "already_closed" });
  assert.deepEqual(seen, ["1", "2", "3"].map((handle) => ({ m: "close", p: { handle, pid: 14344 } })));
  await assert.rejects(c.closeWindow(win("4")), (e: UiaError) => e.code === "uia_stale" && /another program/.test(e.message));
  await assert.rejects(c.closeWindow(win("5")), (e: UiaError) => e.code === "uia_not_supported" && /newer helper/.test(e.message));
  await assert.rejects(c.closeWindow(win("6")), (e: UiaError) => e.code === "uia_failed" && /did not say/.test(e.message));
  // refused here already: nothing is sent
  const sent = seen.length;
  await assert.rejects(c.closeWindow(win("1", { process: "cmd" })), (e: UiaError) => e.code === "uia_not_supported" && /shells and system tools/.test(e.message));
  await assert.rejects(c.closeWindow(win("1", { pid: 0 })), (e: UiaError) => e.code === "uia_not_supported" && /handle and its program id/.test(e.message));
  assert.equal(seen.length, sent);
});
test("cu24: the client refuses the same programs as the helper script", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  const names = (list: string): string[] => [...(ps.match(new RegExp(`\\$script:${list}\\s*=\\s*@\\(([^)]+)\\)`))?.[1] ?? "").matchAll(/'([^']+)'/g)].map((x) => x[1]!);
  const refusal = (helperModule as unknown as { closeRefusal(w: { process: string; className: string }): string | undefined }).closeRefusal;
  const list = (helperModule as unknown as { CLOSE_REFUSED: ReadonlySet<string> }).CLOSE_REFUSED;
  assert.deepEqual([...list].sort(), [...names("launchRefused"), ...names("closeRefusedToo")].sort());
  assert.match(refusal({ process: "PowerShell", className: "" }) ?? "", /shells and system tools are not allowed/);
  assert.match(refusal({ process: "explorer", className: "Progman" }) ?? "", /desktop or the taskbar/);
  assert.equal(refusal({ process: "explorer", className: "CabinetWClass" }), undefined);
  assert.equal(refusal({ process: "EXCEL", className: "XLMAIN" }), undefined);
});

// the fake layer cu25 builds on answers like the helper
test("cu24 fake: closes the window, refuses a wrong program id, reports a save question and leaves the window, says already closed, refuses a shell", async () => {
  const f = new FakeUia();
  const c = f as unknown as Closer;
  const np = f.addWindow(fakeNotepad());
  const has = (): boolean => f.wins.includes(np);
  await assert.rejects(c.closeWindow({ ...np.win, pid: np.win.pid + 1 }), (e: UiaError) => e.code === "uia_stale" && /another program/.test(e.message));
  assert.equal(has(), true);
  (np as unknown as { asksToSave: boolean }).asksToSave = true;
  assert.deepEqual(await c.closeWindow(np.win), { state: "asks_to_save" });
  assert.equal(has(), true, "the window stays open");
  assert.equal(f.calls.some((x) => /act|input|closeCreated/.test(x)), false, "no button was pressed");
  (np as unknown as { asksToSave: boolean }).asksToSave = false;
  f.inputDesktopName = "Winlogon";
  await assert.rejects(c.closeWindow(np.win), (e: UiaError) => e.code === "desktop_locked");
  f.inputDesktopName = "Default";
  np.elevated = true;
  await assert.rejects(c.closeWindow(np.win), (e: UiaError) => e.code === "uia_elevated");
  np.elevated = false;
  assert.deepEqual(await c.closeWindow(np.win), { state: "closed" });
  assert.equal(has(), false);
  assert.deepEqual(await c.closeWindow(np.win), { state: "already_closed" });
  const shell = f.addWindow(fakeNotepad());
  shell.win.process = "WindowsTerminal";
  await assert.rejects(c.closeWindow(shell.win), (e: UiaError) => e.code === "uia_not_supported" && /shells and system tools/.test(e.message));
  assert.equal(f.wins.includes(shell), true);
});

// --- v1.4.0 cu29: open-app finds a program by name, exe name and full path, even when Windows' Start list is stale -------------
// Why (VERIFIED, docs/v1.4.0/cu28-open-app-names-diagnose.md B1-B4): in the owner's session Get-StartApps still listed the
// uninstalled Blender 3.5 and not the installed 5.3, whose Start menu shortcut file was on disk. Here the helper's real apps code
// runs on that stale list (Get-StartApps, the shortcut files, App Paths and the disk are faked), and its answer goes through
// launch.ts as the owner's typed text would. Rows: the cu28 "Live checklist" ids.
import { launchRequest, resolveDesktopApp } from "./launch.ts";
import type { UiaStartApp } from "./types.ts";

const PS_APPS_RUN = String.raw`
foreach ($x in 'Get-StartApps', 'Get-ChildItem', 'New-Object', 'Test-Path') { if ((Get-Command $x).CommandType -ne 'Function') { throw "$x is not faked" } }
$out = [ordered]@{ ok = $false }
if (-not (Get-Command StartAppsList -ErrorAction SilentlyContinue)) { $out.code = 'no_apps_list'; $out.message = 'the helper has no StartAppsList: its apps list is Get-StartApps alone' }
else { try { $out.r = [object[]]@(StartAppsList); $out.ok = $true } catch { $out.code = 'threw'; $out.message = $_.Exception.Message; $out.at = $_.ScriptStackTrace } }
[Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress -Depth 5))
`;
/** The helper's `apps` answer for this machine. */
function appsOf(scenario: Partial<Scenario>): UiaStartApp[] {
  const exe = launchShell()!;
  const script = launchScript({ req: {}, windows: [], procs: [], ...scenario } as Scenario, exe === "powershell.exe" || process.platform === "win32").replace(PS_RUN, () => PS_APPS_RUN);
  assert.ok(script.includes(PS_APPS_RUN), "the apps run replaced the launch run");
  const r = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", "$s=[Console]::In.ReadToEnd(); & ([scriptblock]::Create($s))"], { input: script, encoding: "utf8", timeout: 60_000, ...PS_WHERE });
  const line = (r.stdout ?? "").trim().split(/\r?\n/).pop() ?? "";
  assert.ok(r.status === 0 && line.startsWith("{"), `the harness itself failed (${r.status} ${r.error ?? ""}): ${r.stdout}\n${r.stderr}`);
  const out = JSON.parse(line) as { ok: boolean; r?: UiaStartApp[]; code?: string; message?: string };
  assert.ok(out.ok, `the helper's apps list did not answer: ${line}`);
  return out.r ?? [];
}
const appsTest = (name: string, fn: () => void): void => {
  test(`cu29: ${name}`, (t) => (launchShell() ? fn() : t.skip("no PowerShell on this machine, so the helper's apps and launch code cannot run")));
};

const GUID_PF = "{6D809377-6AF0-444B-8957-A3773F02200E}";
const GUID_X86 = "{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}";
const B35_ID = `${GUID_PF}\\Blender Foundation\\Blender 3.5\\blender-launcher.exe`;
const B53_ID = `${GUID_PF}\\Blender Foundation\\Blender 5.3\\blender-launcher.exe`;
const B53 = "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender-launcher.exe";
const B53_EXE = "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe";
const BLEND_ID = `${GUID_X86}\\Microsoft Visual Studio\\2022\\Community\\Common7\\IDE\\Blend.exe`;
const BLEND_EXE = "C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\Community\\Common7\\IDE\\Blend.exe";
const COMMON_MENU = "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs";
const USER_MENU = "C:\\Users\\owner\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs";
const CRUNCHER = "C:\\Users\\owner\\AppData\\Local\\Programs\\Cruncher\\cruncher.exe";
const CHROME_PROXY = "C:\\Program Files\\Google\\Chrome\\Application\\chrome_proxy.exe";
const EXCEL_ROOT = "C:\\Program Files\\Microsoft Office\\Root\\Office16\\EXCEL.EXE";
const UNKNOWN_ID = "{00000000-1111-2222-3333-444444444444}\\Some Vendor\\tool.exe";
/** Ryzen on 22 Dec (cu28 A2, B1): Windows' list in the owner's session is stale; the disk and the shortcut files are right. */
const STALE: Partial<Scenario> = {
  startApps: [
    { name: "Blend for Visual Studio 2022", appId: BLEND_ID },
    { name: "Blender 3.5", appId: B35_ID },
    { name: "Calculator", appId: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" },
    { name: "Excel", appId: "Microsoft.Office.EXCEL.EXE.15" },
    { name: "Google Earth Pro", appId: EARTH.req.appId },
    { name: "Some Tool", appId: UNKNOWN_ID },
  ],
  links: {
    [`${COMMON_MENU}\\blender\\Blender 5.3.lnk`]: { target: B53 },
    [`${COMMON_MENU}\\Google Earth Pro.lnk`]: { target: EARTH_EXE },
    [`${USER_MENU}\\Number Cruncher.lnk`]: { target: CRUNCHER },
    [`${USER_MENU}\\Chrome Apps\\YouTube.lnk`]: { target: CHROME_PROXY, args: "--profile-directory=Default --app-id=agimnkijcaahngcdmfeangaknmldooml" },
    [`${COMMON_MENU}\\Old Tool\\Old Tool.lnk`]: { target: "C:\\Program Files\\Old Tool\\old.exe" },
    [`${COMMON_MENU}\\Old Tool\\Read me.lnk`]: { target: "C:\\Program Files\\Old Tool\\readme.txt" },
  },
  appPaths: [
    { hive: "HKLM", name: "EXCEL.EXE", path: `"${EXCEL_ROOT}"` },
    { hive: "HKLM", name: "gone.exe", path: "C:\\Program Files\\Gone\\gone.exe" },
    { hive: "HKCU", name: "cruncher.exe", path: CRUNCHER },
    { hive: "HKLM", name: "cruncher.exe", path: "C:\\Program Files\\Old Cruncher\\cruncher.exe" },
  ],
  files: [BLEND_EXE, B53, B53_EXE, EARTH_EXE, CRUNCHER, CHROME_PROXY, EXCEL_ROOT, "C:\\Program Files\\Old Tool\\readme.txt", "C:\\Program Files\\Old Cruncher\\cruncher.exe"],
};
let staleList: UiaStartApp[] | undefined;
const stale = (): UiaStartApp[] => (staleList ??= appsOf(STALE));
const byName = (xs: UiaStartApp[]): UiaStartApp[] => [...xs].sort((a, b) => a.name.localeCompare(b.name));
const resolved = (typed: string, list: UiaStartApp[]) => {
  const r = resolveDesktopApp(typed, list);
  assert.ok(r.ok, `${typed}: ${r.ok ? "" : r.message}`);
  return r.ok ? r.target : (undefined as never);
};

appsTest("the apps list drops an entry whose program is gone and adds programs found only as Start menu shortcut files and App Paths", () => {
  assert.deepEqual(byName(stale()), byName([
    { name: "Blend for Visual Studio 2022", appId: BLEND_ID },
    { name: "Calculator", appId: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" },
    { name: "Excel", appId: "Microsoft.Office.EXCEL.EXE.15" },
    { name: "Google Earth Pro", appId: EARTH.req.appId },
    { name: "Some Tool", appId: UNKNOWN_ID }, // a folder Kheira cannot read: kept, as before
    { name: "Blender 5.3", appId: B53 }, // the common Start menu folder
    { name: "Number Cruncher", appId: CRUNCHER }, // the per-user Start menu folder
    { name: "excel.exe", appId: EXCEL_ROOT }, // App Paths, quotes taken off
    { name: "cruncher.exe", appId: CRUNCHER }, // the owner's own App Paths entry wins over the machine's
  ]));
  // never: the stale Blender 3.5, a shortcut with arguments (a web app), a shortcut whose program is gone or is not a program
});

appsTest("an empty Windows list still gives the shortcut files; no shortcut folder and no App Paths still gives Windows' list", () => {
  assert.deepEqual(appsOf({ ...STALE, startApps: [] }).map((a) => a.name).sort(), ["Blender 5.3", "Google Earth Pro", "Number Cruncher", "cruncher.exe", "excel.exe"].sort());
  assert.deepEqual(appsOf({ startApps: [{ name: "Calculator", appId: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" }] }), [{ name: "Calculator", appId: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App" }]);
});

appsTest("nf01 nf02: 'Blender' and 'Blender 5.3' resolve on the stale machine to Blender 5.3's program, started as a program", () => {
  for (const typed of ["Blender", "Blender 5.3"]) assert.deepEqual(launchRequest(resolved(typed, stale())), { exe: B53, args: [], title: "Blender 5.3" }, typed);
});

appsTest("nf05 nf06: blender.exe, blender-launcher.exe and blender-launcher resolve to Blender 5.3's program", () => {
  for (const typed of ["blender.exe", "blender-launcher.exe", "blender-launcher"]) assert.equal(resolved(typed, stale()).path, B53, typed);
});

appsTest("nf07 nf08: excel.exe resolves by App Paths to Excel's program; googleearth.exe to the Start menu's Google Earth Pro", () => {
  assert.deepEqual(launchRequest(resolved("excel.exe", stale())), { exe: EXCEL_ROOT, args: [] });
  assert.equal(resolved("googleearth.exe", stale()).appId, EARTH.req.appId);
});

appsTest("nf29: 'Blend' on the stale machine names the two real apps, never Blender 3.5", () => {
  const r = resolveDesktopApp("Blend", stale());
  assert.deepEqual(r, { ok: false, message: "More than one app fits Blend: Blend for Visual Studio 2022, Blender 5.3. Say which one." });
});

appsTest("nf04: 'Blender 3.5' on the stale machine matches nothing, and the 3.5 Start menu id from an older list starts nothing", () => {
  const r = resolveDesktopApp("Blender 3.5", stale());
  assert.equal(r.ok, false);
  assert.doesNotMatch((r as { message: string }).message.split("Closest")[1] ?? "", /3\.5/, "the stale entry is never offered");
  const l = runLaunch({ req: { appId: B35_ID, title: "Blender 3.5" }, procs: [], windows: [] });
  assert.equal(l.code, "uia_failed", JSON.stringify(l));
  assert.equal(l.message, "Blender 3.5 is not installed on this machine: its Start menu entry points at C:\\Program Files\\Blender Foundation\\Blender 3.5\\blender-launcher.exe, which is gone");
  assert.deepEqual(l.started, [], "explorer was never asked to start it, so no shell question can appear");
});

const blenderProcs: FakeProc[] = [{ id: 3300, name: "blender-launcher", path: B53 }, { id: 3301, name: "blender", path: B53_EXE, parent: 3300 }];
const blenderWin: FakeWin = { handle: 3301001, title: "(Unsaved) - Blender 5.3.1" /* the real title has an em dash; Windows PowerShell stdin carries ASCII only */, pid: 3301, cls: "GHOST_WindowClass", from: 3 };
appsTest("nf01: 'Blender' on the stale machine starts Blender 5.3's program and answers the Blender window its launcher opened", () => {
  const r = runLaunch({ req: launchRequest(resolved("Blender", stale())), startedPid: 3300, procs: blenderProcs, windows: [blenderWin] });
  answers(r, blenderWin, "blender");
  assert.deepEqual(r.started, [{ file: B53, args: "" }]);
});

appsTest("nf10 nf11: the unquoted full path with spaces starts that program and answers its window", () => {
  for (const typed of [B53_EXE, B53_EXE.replace(/\\/g, "/")]) {
    const req = launchRequest(resolved(typed, []));
    const r = runLaunch({ req, startedPid: 3301, procs: [{ ...blenderProcs[1]!, path: typed, parent: 1 }], windows: [blenderWin] });
    answers(r, blenderWin, "blender");
    assert.deepEqual(r.started, [{ file: typed, args: "" }], typed);
  }
});

const CALC_STUB = "C:\\Windows\\System32\\calc.exe";
const calcProcs: FakeProc[] = [
  { id: 8200, name: "calc", path: CALC_STUB },
  { id: 4776, name: "ApplicationFrameHost", path: "C:\\Windows\\System32\\ApplicationFrameHost.exe" },
  { id: 4777, name: "CalculatorApp", path: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsCalculator_11.2405.2.0_x64__8wekyb3d8bbwe\\CalculatorApp.exe" },
  edgeProc,
];
const calcWin: FakeWin = { handle: 264310, title: "Calculator", pid: 4776, cls: "ApplicationFrameWindow", from: 1 };
appsTest("nf18: the full path of Calculator's Store stub answers the Calculator window, which another program shows", () => {
  for (const typed of [`"${CALC_STUB}"`, CALC_STUB]) {
    const news = { ...edgeWin, handle: 131990, title: "News - Microsoft Edge", from: 2 };
    const r = runLaunch({ req: launchRequest(resolved(typed, [])), startedPid: 8200, procs: calcProcs, windows: [news, calcWin] });
    answers(r, calcWin, "ApplicationFrameHost");
    assert.deepEqual(r.started, [{ file: CALC_STUB, args: "" }]);
  }
});

const PROBLEM_TEXTS = ["The item 'blender-launcher.exe' that this shortcut refers to has been changed or moved, so this shortcut will no longer work properly.", "Do you want to delete this shortcut?"];
const shellProc: FakeProc = { id: 7001, name: "explorer", path: "C:\\Windows\\explorer.exe" };
const B53_START = { req: { appId: B53_ID, title: "Blender 5.3" }, files: [B53] };
appsTest("nf34: a shell question after a Start menu start is said in its own words; nothing is answered; no administrator rights", () => {
  const ask: FakeWin = { handle: 7001001, title: "Problem with Shortcut", pid: 7001, cls: "#32770", from: 1, texts: PROBLEM_TEXTS };
  const r = runLaunch({ ...B53_START, procs: [shellProc], windows: [ask] });
  assert.equal(r.code, "uia_no_window", JSON.stringify(r));
  assert.equal(r.message, `Windows did not open Blender 5.3: it showed its own window "Problem with Shortcut" instead: ${PROBLEM_TEXTS.join(" ")} Kheira answered nothing; that window is still on the screen for you.`);
  assert.deepEqual(r.started, [{ file: "explorer.exe", args: `shell:AppsFolder\\${B53_ID}` }], "only the one start, nothing pressed or typed");
});

appsTest("nf34: a File Explorer window that the shell opens instead of the app is named; a start with no window at all says only that", () => {
  const docs: FakeWin = { handle: 7001002, title: "Documents", pid: 7001, cls: "CabinetWClass", from: 2 };
  const r = runLaunch({ ...B53_START, procs: [shellProc], windows: [docs] });
  assert.equal(r.message, 'Windows did not open Blender 5.3: it showed its own window "Documents" instead. Kheira answered nothing; that window is still on the screen for you.');
  // cu28 V5: no window and no question at all is not an administrator question
  noWindow(runLaunch({ ...B53_START, procs: [], windows: [] }));
  // a shell window that was open before the start is not what the shell answered
  noWindow(runLaunch({ ...B53_START, procs: [shellProc], windows: [{ ...docs, from: -60 }] }));
});

appsTest("'administrator rights' is said only when Windows says the started program runs as administrator", () => {
  const tool = "C:\\Tools\\admin-tool.exe";
  const asAdmin = runLaunch({ req: { exe: tool, args: [] }, startedPid: 9300, procs: [{ id: 9300, name: "admin-tool", path: tool, elevated: 1 }], windows: [] });
  noWindow(asAdmin, /^started, but no window appeared in 15 s \(Windows says it runs with administrator rights/);
  noWindow(runLaunch({ req: { exe: tool, args: [] }, startedPid: 9300, procs: [{ id: 9300, name: "admin-tool", path: tool, elevated: 0 }], windows: [] }));
  noWindow(runLaunch({ req: { exe: tool, args: [] }, startedPid: 9300, procs: [{ id: 9300, name: "admin-tool", path: tool, elevated: -1 }], windows: [] }));
});

test("cu41: uia-helper.ps1 checks focused control for IsPassword before typing or sending keys without a point or ref", () => {
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8");
  assert.match(ps, /function FocusPasswordCheck\b/, "helper defines FocusPasswordCheck");
  const fn = ps.slice(ps.indexOf("function FocusPasswordCheck"), ps.indexOf("\nfunction ", ps.indexOf("function FocusPasswordCheck") + 10));
  assert.match(fn, /AutomationElement\]::FocusedElement/, "reads AutomationElement.FocusedElement");
  assert.match(fn, /Current\.IsPassword/, "checks Current.IsPassword");
  assert.match(fn, /\$fallbackHwnd -ne \$top/, "does not read window frame when Focus($top).Child falls back to $top");
  assert.match(fn, /HasKeyboardFocus/, "fallback element must have keyboard focus");
  assert.match(fn, /ControlType\]::Pane/, "fallback element must not be a container");
  assert.match(fn, /\$refused = 'a password field is never written by an agent; the owner types it'/, "refuses with the same wording");
  assert.match(fn, /UiaErr 'uia_not_supported' \$refused/, "refuses with the same code");

  const sysFn = ps.slice(ps.indexOf("function SystemInput"), ps.indexOf("\nfunction ", ps.indexOf("function SystemInput") + 10));
  assert.ok(sysFn.indexOf("FocusPasswordCheck") > 0, "SystemInput checks focused control");
  assert.ok(sysFn.indexOf("FocusPasswordCheck") < sysFn.indexOf("[TrellisUiaFront]::Type"), "checked before SystemInput Type");
  assert.ok(sysFn.indexOf("FocusPasswordCheck") < sysFn.indexOf("[TrellisUiaFront]::Key"), "checked before SystemInput Key");

  const inFn = ps.slice(ps.indexOf("function InputAct"), ps.indexOf("\nfunction ", ps.indexOf("function InputAct") + 10));
  assert.match(inFn, /FocusPasswordCheck/, "InputAct checks focused control for background type/key");
  assert.match(inFn, /focusWarning/, "InputAct returns focusWarning when focus cannot be read");
});

// cu41: FocusPasswordCheck as it stands in uia-helper.ps1, run in PowerShell. It reads .NET statics, so those are faked in C#
// (C# 5: the compiler of Windows PowerShell 5.1); the real UI Automation assemblies are never loaded. Window 100 is the
// target, 101..199 are its children.
const PS_FOCUS_FAKES = `
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
namespace System.Windows.Automation {
  public class ControlType {
    public readonly string Name;
    ControlType(string name) { Name = name; }
    public static readonly ControlType Window = new ControlType("Window");
    public static readonly ControlType Pane = new ControlType("Pane");
    public static readonly ControlType Group = new ControlType("Group");
    public static readonly ControlType Custom = new ControlType("Custom");
    public static readonly ControlType Document = new ControlType("Document");
    public static readonly ControlType Edit = new ControlType("Edit");
  }
  public class AutomationElementInformation {
    public int NativeWindowHandle;
    public bool IsPassword;
    public bool HasKeyboardFocus;
    public ControlType ControlType;
  }
  public class AutomationElement {
    public static bool Fake = true;
    public static AutomationElement FocusedElement;
    public static Dictionary<long, AutomationElement> Windows = new Dictionary<long, AutomationElement>();
    public AutomationElementInformation Current = new AutomationElementInformation();
    public AutomationElement Parent;
    public static AutomationElement FromHandle(IntPtr h) {
      AutomationElement e;
      if (!Windows.TryGetValue(h.ToInt64(), out e)) throw new ArgumentException("no element for this window");
      return e;
    }
  }
  public class TreeWalker {
    public static readonly TreeWalker RawViewWalker = new TreeWalker();
    public AutomationElement GetParent(AutomationElement e) { return e.Parent; }
  }
}
public static class TrellisUiaInput {
  public static bool IsChild(IntPtr parent, IntPtr h) { return parent.ToInt64() == 100 && h.ToInt64() > 100 && h.ToInt64() < 200; }
  public static bool IsPasswordBox(IntPtr h) { return h.ToInt64() == 150; }
}
'@
} catch { [Console]::Error.WriteLine("the fakes did not compile: $($_.Exception.Message)"); exit 9 }
if (-not [System.Windows.Automation.AutomationElement]::Fake) { [Console]::Error.WriteLine('UI Automation is not the fake'); exit 9 }
`;
const PS_FOCUS_CASES = `
function New-El([int]$handle, [bool]$password, [bool]$focus, [string]$type, $parent) {
  $e = New-Object System.Windows.Automation.AutomationElement
  $e.Current.NativeWindowHandle = $handle; $e.Current.IsPassword = $password; $e.Current.HasKeyboardFocus = $focus
  $e.Current.ControlType = [System.Windows.Automation.ControlType]::$type; $e.Parent = $parent
  return $e
}
function Run-Case([string]$name, $focused, [int]$fallback, $windows) {
  [System.Windows.Automation.AutomationElement]::FocusedElement = $focused
  [System.Windows.Automation.AutomationElement]::Windows.Clear()
  foreach ($e in $windows) { [System.Windows.Automation.AutomationElement]::Windows[[int64]$e.Current.NativeWindowHandle] = $e }
  $o = [ordered]@{ name = $name; code = $null; message = $null; warning = $null }
  try { $o.warning = FocusPasswordCheck ([IntPtr]100) ([IntPtr]$fallback) } catch { $o.code = [string]$_.Exception.Data['code']; $o.message = $_.Exception.Message }
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $o -Compress))
}
# the target's own frame says "password" and "has the focus": reading it would show as a refusal
$frame = New-El 100 $true $true 'Window' $null
Run-Case 'focused password box' (New-El 101 $true $true 'Edit' $null) 100 @($frame)
Run-Case 'focused ordinary box' (New-El 101 $false $true 'Edit' $null) 100 @($frame)
Run-Case 'windowless password box under the window' (New-El 0 $true $true 'Edit' (New-El 0 $false $false 'Group' $frame)) 100 @($frame)
Run-Case 'windowless password box under a child window' (New-El 0 $true $true 'Edit' (New-El 101 $false $false 'Pane' $null)) 100 @($frame)
Run-Case 'another window has the focus' (New-El 900 $false $true 'Edit' $null) 100 @($frame)
Run-Case 'no child window has the focus' $null 0 @($frame)
foreach ($t in 'Window', 'Pane', 'Group', 'Custom', 'Document') { Run-Case "fallback container $t" $null 102 @($frame, (New-El 102 $false $true $t $null)) }
Run-Case 'fallback edit without keyboard focus' $null 102 @($frame, (New-El 102 $false $false 'Edit' $null))
Run-Case 'fallback edit with keyboard focus' $null 102 @($frame, (New-El 102 $false $true 'Edit' $null))
Run-Case 'fallback password box without keyboard focus' $null 102 @($frame, (New-El 102 $true $false 'Edit' $null))
# cu45: the window itself says it is a password box; UI Automation shows only a focused Pane that is not marked as one
Run-Case 'classic password box that UI Automation shows as a plain Pane' $null 150 @($frame, (New-El 150 $false $true 'Pane' $null))
`;

test("cu41: FocusPasswordCheck itself, run in PowerShell over a faked UI Automation, refuses a password box and says when the focus was not read", (t) => {
  const exe = launchShell();
  if (!exe) return t.skip("no PowerShell on this machine, so the helper's password-box check cannot run");
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const uiaErr = ps.split("\n").find((l) => l.startsWith("function UiaErr("));
  const a = ps.indexOf("\nfunction FocusPasswordCheck");
  const b = ps.indexOf("\nfunction ", a + 1);
  assert.ok(uiaErr && a > 0 && b > a, "uia-helper.ps1 has UiaErr and FocusPasswordCheck");
  const script = `${PS_FOCUS_FAKES}\n${uiaErr}\n${ps.slice(a, b)}\n${PS_FOCUS_CASES}`;
  const r = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", "$s=[Console]::In.ReadToEnd(); & ([scriptblock]::Create($s))"], { input: script, encoding: "utf8", timeout: 60_000, ...PS_WHERE });
  assert.equal(r.status, 0, `the harness itself failed (${r.status} ${r.error ?? ""}): ${r.stdout}\n${r.stderr}`);
  const got = (r.stdout ?? "").trim().split(/\r?\n/).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as { name: string; code: string | null; message: string | null; warning: unknown });

  const refused = { code: "uia_not_supported", message: "a password field is never written by an agent; the owner types it", warning: null };
  const unread = { code: null, message: null, warning: "Kheira could not read which box had the focus, so this was sent without the password-box check." };
  const clean = { code: null, message: null, warning: null };
  assert.deepEqual(got, [
    { name: "focused password box", ...refused },
    { name: "focused ordinary box", ...clean },
    { name: "windowless password box under the window", ...refused },
    { name: "windowless password box under a child window", ...refused },
    { name: "another window has the focus", ...unread },
    { name: "no child window has the focus", ...unread },
    ...["Window", "Pane", "Group", "Custom", "Document"].map((c) => ({ name: `fallback container ${c}`, ...unread })),
    { name: "fallback edit without keyboard focus", ...unread },
    { name: "fallback edit with keyboard focus", ...clean },
    { name: "fallback password box without keyboard focus", ...refused },
    { name: "classic password box that UI Automation shows as a plain Pane", ...refused },
  ], r.stderr);
});

// --- v1.4.0 cu45: an app's own Save As, Open and other dialogs ---------------------------------------------------------------
// Why: the 1.4.5 full test failed at the File name box of every Save As and Open window (docs/v1.4.0/cu45/README.md). The helper's
// request handling RUNS here whole, with its real C# (TrellisUiaInput, TrellisUiaFront), in Windows PowerShell; only Windows itself is
// faked: every [DllImport] of those classes goes to FakeOs, a small desktop of windows with owners, a front window, a focus and texts.
// No real window is looked at, no real key or button is sent.
const OS_TYPES = String.raw`
namespace System.Windows.Automation {
  public class ControlType {
    public readonly string Name; ControlType(string n) { Name = n; }
    public string ProgrammaticName { get { return "ControlType." + Name; } }
    public static readonly ControlType Window = new ControlType("Window"), Pane = new ControlType("Pane"), Group = new ControlType("Group"), Custom = new ControlType("Custom"), Document = new ControlType("Document");
  }
  public class ValuePattern { public static readonly object Pattern = "Value"; }
  public struct Box { public double X, Y, Width, Height; public bool IsEmpty { get { return Width <= 0; } } }
  // every control is a Pane with no pattern, as the helper reads a classic dialog (docs/v1.4.0/cu36-fulltest-144-diagnose.md E2)
  public class Info {
    FakeWin w; public Info(FakeWin x) { w = x; }
    public int NativeWindowHandle { get { return w.H; } } public string Name { get { return w.Title; } } public string ClassName { get { return w.Cls; } }
    public int ProcessId { get { return w.Pid; } } public bool IsPassword { get { return false; } } public bool HasKeyboardFocus { get { return FakeOs.Focus == w.H; } }
    public ControlType ControlType { get { return w.Parent == 0 ? ControlType.Window : ControlType.Pane; } }
    public Box BoundingRectangle { get { Box b = new Box(); b.X = w.L; b.Y = w.T; b.Width = w.R - w.L; b.Height = w.B - w.T; return b; } }
  }
  public class AutomationElement {
    public FakeWin W; public AutomationElement(FakeWin w) { W = w; }
    public Info Current { get { return new Info(W); } }
    public static AutomationElement FromHandle(IntPtr h) { FakeWin w = FakeOs.Get(h); if (w == null) throw new ArgumentException("no window"); return new AutomationElement(w); }
    public static AutomationElement FocusedElement { get { FakeWin w = FakeOs.Get((IntPtr)FakeOs.Focus); return w == null ? null : new AutomationElement(w); } }
  }
  public class TreeWalker {
    public static readonly TreeWalker RawViewWalker = new TreeWalker();
    public AutomationElement GetParent(AutomationElement e) { FakeWin w = FakeOs.Get((IntPtr)e.W.Parent); return w == null ? null : new AutomationElement(w); }
  }
}
public class TrellisUiaNative { public static int Elevated(int pid) { return pid == 66 ? 1 : 0; } }   // program 66 runs as administrator
public class FakeWin {
  public int H, Parent, Owner, Pid, L, T, R, B, Style; public string Cls, Title, Text = "";
  public bool Disabled, Hidden, Iconic, Deaf;   // Deaf: takes messages and does nothing with them
  public bool Hasty;   // a letter less than 12 ms after the one before it is also written over that one (Notepad checking spelling)
}
public static class FakeOs {
  public static List<FakeWin> Z = new List<FakeWin>();   // front to back
  public static List<string> Log = new List<string>();
  public static int Fg, Focus, IdleMs = 600000, Keys, MoveAt, MoveTo, Cx, Cy;   // after MoveAt keys, window MoveTo comes to the front
  public static int TouchAt, HeldKey; public static string Touch; public static long LastKey;   // after TouchAt keys the owner touches the machine; LastKey: when the last letter came
  public static FakeWin Get(IntPtr h) { int n = (int)h.ToInt64(); return Z.Find(delegate(FakeWin w) { return w.H == n; }); }
  public static bool Shown(FakeWin w) { return w != null && !w.Hidden; }
  public static FakeWin Root(FakeWin w) { while (w != null && w.Parent != 0) w = Get((IntPtr)w.Parent); return w; }
  public static int RootOf(IntPtr h, uint how) { FakeWin w = Root(Get(h)); while (how == 3 && w != null && w.Owner != 0) w = Get((IntPtr)w.Owner); return w == null ? 0 : w.H; }
  static bool In(FakeWin w, int x, int y) { return x >= w.L && y >= w.T && x < w.R && y < w.B; }
  public static int Child(IntPtr h, int x, int y) { FakeWin p = Get(h); FakeWin k = Z.Find(delegate(FakeWin w) { return w.Parent == p.H && Shown(w) && !w.Disabled && In(w, x, y); }); return k == null ? p.H : k.H; }
  public static int At(int x, int y) {
    FakeWin w = Z.Find(delegate(FakeWin t) { return t.Parent == 0 && Shown(t) && !t.Iconic && In(t, x, y); });
    if (w == null) return 0; int h = w.H; for (;;) { int k = Child((IntPtr)h, x, y); if (k == h) return h; h = k; }
  }
  public static bool Front(IntPtr h) { FakeWin w = Get(h); Fg = w.H; Log.Add("front " + w.H); if (Root(Get((IntPtr)Focus)) != w) { FakeWin k = Z.Find(delegate(FakeWin c) { return c.Parent == w.H; }); Focus = w.Disabled ? 0 : k == null ? w.H : k.H; } return true; }
  // the last window of the app that was active: here the one nearest the front that is owned by it
  public static int Popup(IntPtr h) { int n = (int)h.ToInt64(); FakeWin p = Z.Find(delegate(FakeWin w) { return w.Owner == n && Shown(w); }); return p == null ? n : p.H; }
  public static void Mouse(uint f, int dx, int dy) {
    if ((f & 1) != 0) { Cx = (int)Math.Round(dx * 1999.0 / 65535); Cy = (int)Math.Round(dy * 1999.0 / 65535); return; }
    if ((f & 2) == 0) return;
    int h = At(Cx, Cy); Log.Add("click " + h); FakeWin r = Root(Get((IntPtr)h)); if (r != null && !r.Disabled) { Fg = r.H; Focus = h; }
  }
  public static void Kbd(ushort vk, ushort scan, uint f) {
    if ((f & 2) != 0) return;
    FakeWin w = Get((IntPtr)Focus);
    if ((f & 4) != 0) {
      long now = System.Diagnostics.Stopwatch.GetTimestamp(); bool soon = LastKey != 0 && (now - LastKey) * 1000 < 12 * System.Diagnostics.Stopwatch.Frequency; LastKey = now;
      if (w != null) { if (w.Hasty && soon && w.Text.Length > 0) w.Text = w.Text.Substring(0, w.Text.Length - 1) + (char)scan; w.Text += (char)scan; }
    } else Log.Add("key " + vk + " to " + Focus);
    if (++Keys == MoveAt) { Fg = MoveTo; Focus = MoveTo; }
    if (Keys == TouchAt) { if (Touch == "pointer") Cx += 2; else if (Touch == "key") HeldKey = 0x41; else IdleMs = 0; }   // pointer, key: in the same clock step as our own letter, so the time of the last input does not tell
  }
  public static bool Post(IntPtr h, uint m, IntPtr w) {
    FakeWin x = Get(h);
    if (m == 0x102) { if (!x.Deaf) x.Text += (char)w.ToInt64(); } else if (m == 0x201) Log.Add("post click " + x.H); else if (m == 0x100) Log.Add("post key " + w + " to " + x.H);
    return true;
  }
  public static IntPtr Ask(IntPtr h, uint m) { FakeWin w = Get(h); return (IntPtr)(m == 0xE ? w.Text.Length : 0); }
  public static string Program(int pid) { return pid == 40 ? "PickerHost" : pid == 50 ? "CredentialUIBroker" : pid == 30 ? "other" : "Notepad"; }
}
`;
/** What each user32 call of the two classes becomes, by name. A call that is not here fails the harness, it never reaches Windows. */
const OS_CALLS: Record<string, string> = {
  PostMessage: "return FakeOs.Post(h, msg, w);",
  ChildWindowFromPointEx: "FakeWin p = FakeOs.Get(parent); return (IntPtr)FakeOs.Child(parent, p.L + pt.X, p.T + pt.Y);",
  ScreenToClient: "FakeWin w = FakeOs.Get(h); pt.X -= w.L; pt.Y -= w.T; return true;",
  GetWindowRect: "FakeWin w = FakeOs.Get(h); r = new RECT(); if (w == null) return false; r.Left = w.L; r.Top = w.T; r.Right = w.R; r.Bottom = w.B; return true;",
  IsWindow: "return FakeOs.Get(h) != null;",
  IsIconic: "return FakeOs.Get(h).Iconic;",
  IsChild: "return FakeOs.Get(h) != null && FakeOs.Get(h).Parent != 0 && FakeOs.RootOf(h, 2) == (int)parent.ToInt64();",
  GetClassName: "FakeWin w = FakeOs.Get(h); if (w != null) s.Append(w.Cls); return s.Length;",
  GetWindowText: "FakeWin w = FakeOs.Get(h); if (w != null) s.Append(w.Title); return s.Length;",
  GetWindowTextLength: "return FakeOs.Get(h).Title.Length;",
  GetCursorPos: "p = new POINT(); p.X = FakeOs.Cx; p.Y = FakeOs.Cy; return true;",
  GetAsyncKeyState: "return vk == FakeOs.HeldKey ? unchecked((short)0x8000) : (short)0;",
  GetForegroundWindow: "return (IntPtr)FakeOs.Fg;",
  GetWindowThreadProcessId: "FakeWin w = FakeOs.Get(h); pid = w == null ? 0u : (uint)w.Pid; return pid;",
  GetGUIThreadInfo: "FakeWin f = FakeOs.Get((IntPtr)FakeOs.Focus); info.hwndFocus = f != null && f.Pid == tid ? (IntPtr)f.H : IntPtr.Zero; return true;",
  SendMessageTimeout: "result = FakeOs.Ask(h, msg); return (IntPtr)1;",
  GetTextTimeout: "text.Append(FakeOs.Get(h).Text); result = IntPtr.Zero; return (IntPtr)1;",
  GetWindowLong: "return index == -16 ? FakeOs.Get(h).Style : 0;",
  MapVirtualKey: "return 0;",
  SendInput: "foreach (INPUT x in inputs) { if (x.type == 0) FakeOs.Mouse(x.u.mi.dwFlags, x.u.mi.dx, x.u.mi.dy); else FakeOs.Kbd(x.u.ki.wVk, x.u.ki.wScan, x.u.ki.dwFlags); } return n;",
  GetLastInputInfo: "li.dwTime = unchecked((uint)(Environment.TickCount - FakeOs.IdleMs)); return true;",
  SetForegroundWindow: "return FakeOs.Front(h);",
  BringWindowToTop: "return true;",
  ShowWindow: "FakeOs.Get(h).Iconic = false; return true;",
  AttachThreadInput: "return true;",
  GetCurrentThreadId: "return 1;",
  WindowFromPoint: "return (IntPtr)FakeOs.At(p.X, p.Y);",
  GetAncestor: "return (IntPtr)FakeOs.RootOf(h, flags);",
  GetSystemMetrics: "return i >= 78 ? 2000 : 0;",
  OpenInputDesktop: "return (IntPtr)1;",
  GetUserObjectInformation: 'info.Append("Default"); needed = 0; return true;',
  CloseDesktop: "return true;",
  EnumWindows: "foreach (FakeWin w in FakeOs.Z.ToArray()) if (w.Parent == 0) f((IntPtr)w.H, l); return true;",
  GetWindow: 'if (cmd != 4) throw new Exception("only GW_OWNER"); FakeWin w = FakeOs.Get(h); return w == null ? IntPtr.Zero : (IntPtr)w.Owner;',
  GetLastActivePopup: "return (IntPtr)FakeOs.Popup(h);",
  IsWindowEnabled: "FakeWin w = FakeOs.Get(h); return w != null && !w.Disabled;",
  IsWindowVisible: "return FakeOs.Shown(FakeOs.Get(h));",
  DwmGetWindowAttribute: "value = 0; return 0;",
};
interface OsWin { h: number; parent?: number; owner?: number; pid?: number; rect: [number, number, number, number]; cls: string; title?: string; text?: string; style?: number; disabled?: boolean; hidden?: boolean; deaf?: boolean; hasty?: boolean }
interface OsCase { name: string; z: OsWin[]; fg: number; focus?: number; idle?: number; moveAt?: number; moveTo?: number; touchAt?: number; touch?: "pointer" | "key"; typeMs?: number; reqs: { m: string; p: Record<string, unknown> }[] }
import { DesktopDriver } from "./driver.ts";
import type { UiaErrorCode } from "./types.ts";
import { desktopTools, type DesktopToolHost } from "../../../tools/src/app_op.ts";
import type { RunContext } from "../../../tools/src/registry.ts";

interface OsAnswer { answers: { ok: boolean; r?: Record<string, unknown> & { delivered?: boolean }; code?: string; message?: string }[]; log: string[]; fg: number; texts: Record<string, string> }

// Notepad (100) with its text box; its Save As window (200, owned by it) with the File name box and Save; another program (300).
const NOTE: OsWin = { h: 100, rect: [0, 0, 800, 600], cls: "Notepad", title: "a.txt - Notepad" };
const NOTE_TEXT: OsWin = { h: 101, parent: 100, rect: [0, 50, 800, 600], cls: "RichEditD2DPT", text: "doc" };
const DLG: OsWin = { h: 200, owner: 100, rect: [100, 100, 900, 700], cls: "#32770", title: "Save as" };
const NAME_BOX: OsWin = { h: 201, parent: 200, rect: [200, 500, 600, 520], cls: "Edit", text: "a.txt" };
const SAVE: OsWin = { h: 202, parent: 200, rect: [820, 640, 880, 670], cls: "Button", title: "Save" }; // outside Notepad's own frame
const OTHER: OsWin = { h: 300, pid: 30, rect: [150, 450, 700, 560], cls: "Chrome_WidgetWin_1", title: "Mail" };
const saving = (over: Partial<OsWin> = {}, box: Partial<OsWin> = {}): OsWin[] => [{ ...DLG, ...over }, { ...NAME_BOX, ...box, pid: over.pid }, { ...SAVE, pid: over.pid }, { ...NOTE, disabled: true }, NOTE_TEXT];
const FRONT = { route: "foreground", system: true };
const inp = (verb: string, more: Record<string, unknown>, handle = 100) => ({ m: "input", p: { handle: String(handle), verb, ...more } });
const clickOn = (rid: number, more: Record<string, unknown> = FRONT, handle = 100) => inp("click", { at: { runtimeId: String(rid) }, button: "left", count: 1, ...more }, handle);
const typed = (text: string, more: Record<string, unknown> = FRONT, handle = 100) => inp("type", { text, ...more }, handle);
const enter = (more: Record<string, unknown> = FRONT) => inp("key", { key: { mods: [], vk: 13 }, ...more });

const EMPTY_BOX: OsWin = { ...NOTE_TEXT, text: "" };
const HASTY_BOX: OsWin = { ...EMPTY_BOX, hasty: true };
const LINES = "first line\nsecond \u{1F600} line\nlast";

const OS_CASES: OsCase[] = [
  { name: "ref", z: saving(), fg: 200, focus: 202, reqs: [clickOn(201), typed("x"), enter()] },
  { name: "by handle", z: saving(), fg: 200, focus: 202, reqs: [clickOn(201, FRONT, 200), typed("x", FRONT, 200)] },
  { name: "point", z: saving(), fg: 200, focus: 202, reqs: [inp("click", { at: { x: 300, y: 510 }, button: "left", count: 1, ...FRONT })] },
  { name: "windows", z: [{ ...OTHER }, ...saving(), { h: 400, owner: 100, rect: [0, 0, 9, 9], cls: "tooltips_class32", title: "Close" }, { h: 401, owner: 100, rect: [0, 0, 9, 9], cls: "#32770", hidden: true }], fg: 300, reqs: [{ m: "windows", p: {} }, { m: "isElevated", p: { handle: "200" } }] },
  { name: "behind", z: [OTHER, ...saving()], fg: 300, focus: 300, reqs: [typed("x")] },
  { name: "covered", z: [OTHER, ...saving()], fg: 200, focus: 201, reqs: [clickOn(201)] },
  { name: "covered same program", z: [{ ...OTHER, pid: 10 }, ...saving()], fg: 200, focus: 201, reqs: [clickOn(201)] },
  { name: "picker process", z: saving({ pid: 40 }), fg: 200, focus: 202, reqs: [clickOn(201), typed("x")] },
  { name: "security prompt", z: saving({ pid: 50 }), fg: 200, focus: 201, reqs: [clickOn(201), typed("x"), enter(), typed("x", {}), clickOn(201, {}), { m: "act", p: { handle: "100", runtimeId: "201", verb: "focus" } }, { m: "windows", p: {} }] },
  { name: "administrator", z: saving({ pid: 66 }), fg: 200, focus: 201, reqs: [clickOn(201), typed("x"), enter()] },
  { name: "password", z: saving({}, { style: 0x20 }), fg: 200, focus: 201, reqs: [typed("x"), enter(), typed("x", {}), typed("x", { at: { runtimeId: "201" } }), enter({ at: { runtimeId: "201" } })] },
  { name: "owner active", z: saving(), fg: 200, focus: 201, idle: 300, reqs: [typed("x")] },
  { name: "owner takes the front", z: [...saving(), OTHER], fg: 200, focus: 201, moveAt: 2, moveTo: 300, reqs: [typed("wxyz")] },
  { name: "own question comes up", z: [{ h: 210, owner: 200, rect: [300, 300, 500, 400], cls: "#32770", title: "Confirm" }, ...saving()], fg: 200, focus: 201, moveAt: 2, moveTo: 210, reqs: [typed("wxyz")] },
  { name: "nested", z: [{ h: 210, owner: 200, rect: [300, 300, 500, 400], cls: "#32770", title: "Confirm" }, { h: 211, parent: 210, rect: [310, 350, 350, 370], cls: "Button", title: "No" }, ...saving({ disabled: true }), OTHER], fg: 300, focus: 300, reqs: [clickOn(211), enter()] },
  { name: "background", z: [OTHER, ...saving()], fg: 300, focus: 201, reqs: [clickOn(202, {}), typed("x", { at: { runtimeId: "201" } }), typed("y", {})] },
  { name: "deaf box", z: saving({}, { deaf: true }), fg: 200, focus: 201, reqs: [typed("x", {}), typed("x\n", {})] },
  { name: "no dialog", z: [{ ...OTHER, rect: [900, 0, 1200, 300] }, NOTE, NOTE_TEXT], fg: 300, focus: 300, reqs: [clickOn(101), typed("x"), typed("y", {})] },
  { name: "hasty box", z: [NOTE, HASTY_BOX], fg: 100, focus: 101, reqs: [typed("cu47 live proof")] },
  { name: "owner touches", z: [NOTE, EMPTY_BOX], fg: 100, focus: 101, touchAt: 2, reqs: [typed("wxyz")] },
  { name: "owner touches, pointer", z: [NOTE, EMPTY_BOX], fg: 100, focus: 101, touchAt: 2, touch: "pointer", reqs: [typed("wxyz")] },
  { name: "owner touches, key", z: [NOTE, EMPTY_BOX], fg: 100, focus: 101, touchAt: 2, touch: "key", reqs: [typed("wxyz")] },
  { name: "too long", z: [NOTE, EMPTY_BOX], fg: 100, focus: 101, typeMs: 100, reqs: [typed("a".repeat(300))] },
  { name: "hasty lines", z: [NOTE, HASTY_BOX], fg: 100, focus: 101, reqs: [typed(LINES)] },
];
const OS_RUN = String.raw`
function TopWindows { foreach ($w in [FakeOs]::Z) { if (-not $w.Parent -and -not $w.Owner -and -not $w.Hidden) { $AE::new($w) } } }
function Get-Process { [CmdletBinding()] param([int]$Id) [pscustomobject]@{ ProcessName = [FakeOs]::Program($Id) } }
$f = [TrellisUiaFront].GetField('TypeMs'); $ownTypeMs = if ($f) { $f.GetValue($null) } # the helper's own limit, for cases without one
foreach ($c in (ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('@@CASES@@'))))) {
  [FakeOs]::Z.Clear(); [FakeOs]::Log.Clear(); $map = @{}
  foreach ($x in $c.z) {
    $w = New-Object FakeWin; $w.H = $x.h; $w.Parent = [int]$x.parent; $w.Owner = [int]$x.owner; $w.Pid = $(if ($x.pid) { $x.pid } else { 10 }); $w.L, $w.T, $w.R, $w.B = $x.rect
    $w.Cls = $x.cls; $w.Title = [string]$x.title; $w.Text = [string]$x.text; $w.Style = [int]$x.style; $w.Disabled = [bool]$x.disabled; $w.Hidden = [bool]$x.hidden; $w.Deaf = [bool]$x.deaf; $w.Hasty = [bool]$x.hasty
    [FakeOs]::Z.Add($w); $map[[string]$x.h] = $AE::new($w)
  }
  $script:cache = @{ '100' = $map; '200' = $map }
  [FakeOs]::Fg = $c.fg; [FakeOs]::Focus = [int]$c.focus; [FakeOs]::Keys = 0; [FakeOs]::MoveAt = [int]$c.moveAt; [FakeOs]::MoveTo = [int]$c.moveTo; [FakeOs]::Touch = [string]$c.touch; [FakeOs]::HeldKey = 0; [FakeOs]::TouchAt = [int]$c.touchAt; [FakeOs]::LastKey = 0
  if ($f) { $f.SetValue($null, [int]$(if ($c.typeMs) { $c.typeMs } else { $ownTypeMs })) }
  $answers = @(foreach ($q in $c.reqs) {
    [FakeOs]::IdleMs = $(if ($c.idle) { $c.idle } else { 600000 })
    try { [ordered]@{ ok = $true; r = (Handle $q) } } catch {
      $ex = $_.Exception; while (-not $ex.Data['code'] -and $ex.InnerException) { $ex = $ex.InnerException }
      [ordered]@{ ok = $false; code = [string]$ex.Data['code']; message = $ex.Message }
    }
  })
  $texts = [ordered]@{}; foreach ($w in [FakeOs]::Z) { if ($w.Text) { $texts[[string]$w.H] = $w.Text } }
  $json = ConvertTo-Json -Compress -Depth 8 -InputObject ([ordered]@{ name = $c.name; answers = $answers; log = [string[]][FakeOs]::Log.ToArray(); fg = [FakeOs]::Fg; texts = $texts })
  # the console's code page would lose an emoji on the way back: send it as JSON escapes
  [Console]::Out.WriteLine([regex]::Replace($json, '[^\x00-\x7F]', [System.Text.RegularExpressions.MatchEvaluator]{ param($m) '\u{0:x4}' -f [int][char]$m.Value }))
}
`;

let osAnswers: Map<string, OsAnswer> | undefined;
function osRun(): Map<string, OsAnswer> {
  if (osAnswers) return osAnswers;
  const ps = fs.readFileSync(new URL("./helper/uia-helper.ps1", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const classOf = (name: string): string => {
    const at = ps.indexOf(`public class ${name} {`);
    const code = ps.slice(at, ps.indexOf("\n'@", at)).replace(/\[DllImport\([^\n]*?\)\] ((?:public )?static) extern ([^;(]+?)(\w+)\(([^;]*)\);/g, (_all, mods: string, type: string, fn: string, args: string) => {
      assert.ok(OS_CALLS[fn], `the fake desktop has no ${fn}`);
      return `${mods} ${type}${fn}(${args}) { ${OS_CALLS[fn]} }`;
    });
    assert.doesNotMatch(code, /DllImport|\bextern\b/, "nothing left that calls Windows");
    return code.replaceAll("Process.GetProcessById((int)pid)", "Process.GetCurrentProcess()").replaceAll("return p.ProcessName;", "return FakeOs.Program((int)pid);");
  };
  const usings = "using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text; using System.Threading;";
  const functions = ps.slice(ps.indexOf("\n$script:cache = @{}"), ps.indexOf("\n$client = New-Object"));
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `Add-Type -TypeDefinition @'\n${usings}\n${OS_TYPES}\n${classOf("TrellisUiaInput")}\n${classOf("TrellisUiaFront")}\n'@`,
    "$AE = [System.Windows.Automation.AutomationElement]",
    functions,
    OS_RUN.replace("@@CASES@@", Buffer.from(JSON.stringify(OS_CASES)).toString("base64")),
  ].join("\n");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$s=[Console]::In.ReadToEnd(); & ([scriptblock]::Create($s))"], { input: script, encoding: "utf8", timeout: 120_000, ...PS_WHERE });
  const lines = (r.stdout ?? "").trim().split(/\r?\n/).filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as OsAnswer & { name: string });
  assert.equal(lines.length, OS_CASES.length, `the harness itself failed (${r.status} ${r.error ?? ""}): ${r.stdout}\n${r.stderr}`);
  return (osAnswers = new Map(lines.map((l) => [l.name, l])));
}
const osTest = (name: string, fn: (of: (c: string) => OsAnswer) => void | Promise<void>, unit = "cu45"): void => {
  test(`${unit}: ${name}`, (t) => (launchShell() === "powershell.exe" ? fn((c) => osRun().get(c)!) : t.skip("no Windows PowerShell on this machine, so the helper's input code cannot run")));
};
const allSent = (a: OsAnswer): void => assert.deepEqual(a.answers.map((x) => x.r?.delivered ?? `${x.code}: ${x.message}`), a.answers.map(() => true));
const allRefused = (a: OsAnswer, code: string): void => assert.deepEqual(a.answers.map((x) => (x.ok ? "sent" : x.code)), a.answers.map(() => code), JSON.stringify(a.answers));

osTest("with a Save As window open, click, type and Enter at its File name box go through on route foreground", (of) => {
  const a = of("ref");
  allSent(a);
  assert.deepEqual([a.log, a.texts["201"], a.texts["101"]], [["click 201", "key 13 to 201"], "a.txtx", "doc"], "the box got it, the document behind did not");
  const h = of("by handle");
  allSent(h);
  assert.deepEqual([h.log, h.texts["201"]], [["click 201"], "a.txtx"]);
  const p = of("point");
  allSent(p);
  assert.deepEqual(p.log, ["click 201"], "a point of the app's window that its dialog covers is the dialog's");
});
osTest("the dialog is on the window list with its owner, and is found by its handle; tooltips and hidden windows are not", (of) => {
  const [list, elevated] = of("windows").answers;
  const wins = list!.r as unknown as Record<string, unknown>[];
  assert.deepEqual(wins.map((w) => [w["handle"], w["owner"]]), [["300", undefined], ["100", undefined], ["200", "100"]], JSON.stringify(list));
  assert.deepEqual(wins[2], { handle: "200", title: "Save as", className: "#32770", pid: 10, process: "Notepad", owner: "100" });
  assert.deepEqual(elevated, { ok: true, r: false }, "asking for the dialog itself no longer answers uia_no_window");
});
osTest("the open dialog comes to the front, not the window it has disabled", (of) => {
  const a = of("behind");
  allSent(a);
  assert.deepEqual([a.log, a.fg, a.texts["201"] ?? "", a.texts["101"]], [["front 200"], 200, "a.txtx", "doc"]);
});
osTest("a window the app does not own that covers the point is still refused, also one of the same program", (of) => {
  for (const c of ["covered", "covered same program"]) {
    allRefused(of(c), "background_unavailable");
    assert.match(of(c).answers[0]!.message!, /another window covers that point/);
    assert.deepEqual(of(c).log, [], "nothing was clicked");
  }
});
osTest("the owner chain decides, not the program: a picker in another process is the app's window", (of) => {
  allSent(of("picker process"));
  assert.equal(of("picker process").texts["201"], "a.txtx");
});
osTest("a Windows security prompt and an administrator's window stay refused although the app owns them", (of) => {
  const s = of("security prompt");
  const list = s.answers.pop()!;
  allRefused(s, "secure_desktop");
  assert.deepEqual([s.log, s.texts["201"]], [[], "a.txt"]);
  assert.deepEqual((list.r as unknown as { handle: string }[]).map((w) => w.handle), ["100"], "nor is it listed");
  allRefused(of("administrator"), "uia_elevated");
  assert.deepEqual([of("administrator").log, of("administrator").texts["201"]], [[], "a.txt"]);
});
osTest("a password box in a dialog is refused on every way of typing, although UI Automation shows it as a plain Pane", (of) => {
  allRefused(of("password"), "uia_not_supported");
  for (const x of of("password").answers) assert.match(x.message!, /a password field is never written by an agent/);
  assert.deepEqual([of("password").log, of("password").texts["201"]], [[], "a.txt"]);
});
osTest("the owner's own mouse, keyboard or another window in front still stops the act, and so does the app's own next question", (of) => {
  allRefused(of("owner active"), "user_active");
  assert.equal(of("owner active").texts["201"], "a.txt");
  for (const [c, w] of [["owner takes the front", "300"], ["own question comes up", "210"]] as const) {
    allRefused(of(c), "user_active");
    assert.deepEqual([of(c).texts["201"], of(c).texts[w]], ["a.txtwx", undefined], `${c}: the rest of the text went nowhere`);
  }
});
osTest("a question a dialog asks (dialog of a dialog) is the app's window too", (of) => {
  const a = of("nested");
  allSent(a);
  assert.deepEqual(a.log, ["front 210", "click 211", "key 13 to 211"]);
});
osTest("in the background a dialog's button is clicked and its box typed into, without coming to the front", (of) => {
  const a = of("background");
  allSent(a);
  assert.deepEqual([a.log, a.texts["201"], a.fg], [["post click 202"], "a.txtxy", 300]);
});
osTest("text that did not arrive in a box that can be read is not called sent: the answer says click it, then type on route foreground", (of) => {
  const [plain, line] = of("deaf box").answers;
  assert.equal(plain!.code, "background_unavailable", JSON.stringify(plain));
  assert.match(plain!.message!, /did not arrive.*Click the box with route foreground, then type with route foreground/);
  assert.equal(line!.r?.delivered, true, "a new line may have sent the text and emptied the box, so it is not called failed");
  assert.match(String(line!.r?.["focusWarning"]), /look again before you type it a second time/);
});
osTest("an app without a dialog works as before", (of) => {
  const a = of("no dialog");
  allSent(a);
  assert.deepEqual([a.log, a.texts["101"], a.texts["300"]], [["front 100", "click 101"], "docxy", undefined]);
});

// cu47: letters sent with no gap came out wrong in Notepad while it checked spelling (docs/v1.4.0/cu47/README.md).
osTest("text typed on route foreground arrives letter for letter in a box that cannot take them too fast", (of) => {
  const a = of("hasty box");
  allSent(a);
  assert.equal(a.texts["101"], "cu47 live proof");
}, "cu47");
osTest("the owner touching mouse or keyboard while it types stops it, and the answer says how far it got", (of) => {
  // the last two: noticed by the pointer or the key itself. By time alone 2 of 7 real key presses went unnoticed (docs/v1.4.0/cu47/live/18-touch.txt)
  for (const c of ["owner touches", "owner touches, pointer", "owner touches, key"]) {
    allRefused(of(c), "user_active");
    assert.equal(of(c).texts["101"], "wx", c);
    assert.match(of(c).answers[0]!.message!, /first 2 of 4/);
  }
}, "cu47");
osTest("a text too long for one go stops at the time limit and says how many characters were typed", (of) => {
  const a = of("too long");
  allRefused(a, "uia_timeout");
  const said = /only the first (\d+) of 300 characters were typed/.exec(a.answers[0]!.message!);
  assert.ok(said, a.answers[0]!.message);
  const n = (a.texts["101"] ?? "").length;
  assert.equal(Number(said[1]), n, "the number in the message is what the box holds");
  assert.ok(n > 0 && n < 300, `${n}`);
}, "cu47");

// The helper's "too long" answer is of use only if it arrives before the caller stops waiting for the input request.
test("cu47: typing stops at least 5 s before the caller gives up on an input request", () => {
  const read = (file: string): string => fs.readFileSync(new URL(file, import.meta.url), "utf8");
  const waits = /this\.request<[^>]*>\("input",[^\n]*,\s*([\d_]+)\);/.exec(read("./helper.ts"));
  const types = /\bTypeMs\s*=\s*([\d_]+)\s*;/.exec(read("./helper/uia-helper.ps1"));
  assert.ok(waits, "the input request's timeout was found in helper.ts");
  assert.ok(types, "TypeMs was found in uia-helper.ps1");
  const [inputTimeout, typeMs] = [waits[1]!, types[1]!].map((n) => Number(n.replaceAll("_", ""))) as [number, number];
  assert.ok(typeMs <= inputTimeout - 5000, `the helper types for up to TypeMs = ${typeMs} ms, the caller gives up after ${inputTimeout} ms; TypeMs must be at most ${inputTimeout - 5000}`);
});

osTest("the model is told how many characters were typed and to type the rest from there", async (of) => {
  const said = of("too long").answers[0]!;
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const note = { handle: "100", title: "a.txt - Notepad", className: "Notepad", pid: 10, process: "Notepad" };
  const s = standIn(port, "t", (m) => {
    if (m === "input") throw new UiaError(said.code as UiaErrorCode, said.message!);
    if (m === "windows") return [note];
    if (m === "isElevated") return false;
    if (m === "release") return 0;
    return null;
  });
  try {
    const client = await hub.helper(2000);
    const driver = new DesktopDriver({ layer: () => client, gate: () => ({ decision: "allow", rule: "mode-allow", mode: "operator" }), sleep: async () => undefined });
    const host: DesktopToolHost = { snapshot: (w, o) => driver.snapshot(w, o), act: (req) => driver.act(req) };
    const act = desktopTools(() => host, { toolset: "pane", policy: undefined, parallelSafe: false }).find((t) => t.name === "desktop_act")!.computerUse!;
    const ctx = { agentId: "a1", sessionId: "s1", workspace: "." } as RunContext;
    const out = await act.run({ window: { process: "Notepad" }, verb: "type", text: "a".repeat(300), route: "foreground" }, ctx, new AbortController().signal);
    assert.ok(typeof out !== "string");
    assert.equal(out.isError, true, out.text);
    assert.ok(out.text.includes(said.message!), out.text);
    assert.match(out.text, /only the first \d+ of 300 characters were typed\. Type the rest from there, not the whole text again/);
  } finally {
    s.destroy();
    await hub.close();
  }
}, "cu47");
osTest("several lines with an emoji arrive complete", (of) => {
  const a = of("hasty lines");
  allSent(a);
  assert.deepEqual([a.log, a.texts["101"]], [["key 13 to 101", "key 13 to 101"], LINES.replaceAll("\n", "")]);
}, "cu47");

// --- v1.4.7 nc4: a click or typing whose answer got lost is looked at before it is tried again ----------------------------

function nc4StandIn(
  port: number,
  token: string,
  onReq: (req: { id: number; m: string; p: Record<string, unknown> }, sock: net.Socket) => void,
): net.Socket {
  const s = net.connect(port, "127.0.0.1");
  s.setEncoding("utf8");
  s.write(JSON.stringify({ hello: true, token, pid: 77, session: 1, user: "winuser", elevated: false }) + "\n");
  let buf = "";
  s.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const req = JSON.parse(buf.slice(0, i)) as { id: number; m: string; p: Record<string, unknown> };
      buf = buf.slice(i + 1);
      onReq(req, s);
    }
  });
  s.on("error", () => undefined);
  return s;
}

const isOutcomeUnknown = (e: unknown): boolean => {
  assert.ok(e instanceof UiaError, `expected UiaError, got ${String(e)}`);
  assert.equal(e.code, "uia_outcome_unknown");
  assert.match(e.message, /may have happened/i);
  assert.match(e.message, /desktop_snapshot/);
  assert.match(e.message, /before doing it again/i);
  return true;
};

test("nc4: a click whose helper never answers rejects with uia_outcome_unknown and asks to check first", async (t) => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  let gotInput!: () => void;
  const inputSeen = new Promise<void>((r) => {
    gotInput = r;
  });
  const s = nc4StandIn(port, "t", (req, sock) => {
    seen.push(req.m);
    if (req.m === "input") {
      gotInput();
      return;
    }
    if (req.m === "release") sock.write(JSON.stringify({ id: req.id, ok: true, r: 0 }) + "\n");
  });
  t.after(async () => {
    t.mock.timers.reset();
    s.destroy();
    await hub.close();
  });
  const c = await hub.helper(2000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const check = assert.rejects(c.click(W5, { x: 1, y: 1 }), isOutcomeUnknown);
  await inputSeen;
  t.mock.timers.tick(30_000);
  await check;
  assert.deepEqual(seen, ["input", "release"], "input was sent once (no retry) and release was still sent");
});

test("nc4: a control action (act) or typing (typeText) whose helper never answers rejects with uia_outcome_unknown", async (t) => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  let gotInput!: () => void;
  const inputSeen = new Promise<void>((r) => {
    gotInput = r;
  });
  const s = nc4StandIn(port, "t", (req, sock) => {
    seen.push(req.m);
    if (req.m === "act") return;
    if (req.m === "input") {
      gotInput();
      return;
    }
    if (req.m === "release") sock.write(JSON.stringify({ id: req.id, ok: true, r: 0 }) + "\n");
  });
  t.after(async () => {
    t.mock.timers.reset();
    s.destroy();
    await hub.close();
  });
  const c = await hub.helper(2000);
  c.timeoutMs = 60;
  await assert.rejects(c.act(W5, "1.2", "invoke"), isOutcomeUnknown);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const check = assert.rejects(c.typeText(W5, "hi"), isOutcomeUnknown);
  await inputSeen;
  t.mock.timers.tick(30_000);
  await check;
  assert.deepEqual(seen, ["act", "input", "release"]);
});

test("nc4: closing the link after a click or act request was written rejects with uia_outcome_unknown", async (t) => {
  for (const kind of ["click", "act"] as const) {
    const hub = new UiaHelperHub("t");
    const port = await hub.listen();
    const s = nc4StandIn(port, "t", (req, sock) => {
      if (req.m === "input" || req.m === "act") sock.destroy();
    });
    t.after(async () => {
      s.destroy();
      await hub.close();
    });
    const c = await hub.helper(2000);
    const call = kind === "click" ? c.click(W5, { x: 1, y: 1 }) : c.act(W5, "1.2", "invoke");
    await assert.rejects(call, isOutcomeUnknown, `${kind}: dropped link after send`);
  }
});

test("nc4: refusing before sending stays uia_unavailable", async (t) => {
  // (a) link already closed
  {
    const hub = new UiaHelperHub("t");
    const port = await hub.listen();
    const s = standIn(port, "t", () => null);
    t.after(async () => {
      s.destroy();
      await hub.close();
    });
    const c = await hub.helper(2000);
    s.destroy();
    await new Promise<void>((r) => {
      if (!c.alive) return r();
      c.onClose(r);
    });
    assert.equal(c.alive, false);
    await assert.rejects(c.click(W5, { x: 1, y: 1 }), (e: unknown) => e instanceof UiaError && e.code === "uia_unavailable");
    await assert.rejects(c.act(W5, "1.2", "invoke"), (e: unknown) => e instanceof UiaError && e.code === "uia_unavailable");
  }
  // (b) socket destroyed synchronously right before sending (write fails before close event runs)
  {
    const hub = new UiaHelperHub("t");
    const port = await hub.listen();
    const s = standIn(port, "t", () => null);
    t.after(async () => {
      s.destroy();
      await hub.close();
    });
    const c = await hub.helper(2000);
    assert.equal(c.alive, true);
    (c as unknown as { socket: net.Socket }).socket.destroy();
    await assert.rejects(c.click(W5, { x: 1, y: 1 }), (e: unknown) => e instanceof UiaError && e.code === "uia_unavailable");
  }
});

test("nc4: a silent snapshot, read or capture stays uia_timeout; a dropped link after snapshot stays uia_unavailable", async (t) => {
  // silent snapshot, read and capture
  {
    const hub = new UiaHelperHub("t");
    const port = await hub.listen();
    let gotCapture!: () => void;
    const captureSeen = new Promise<void>((r) => {
      gotCapture = r;
    });
    const s = nc4StandIn(port, "t", (req) => {
      if (req.m === "capture") gotCapture();
    });
    t.after(async () => {
      t.mock.timers.reset();
      s.destroy();
      await hub.close();
    });
    const c = await hub.helper(2000);
    c.timeoutMs = 60;
    await assert.rejects(c.snapshot(W5), (e: unknown) => e instanceof UiaError && e.code === "uia_timeout");
    await assert.rejects(c.read(W5, "1.2", "Name"), (e: unknown) => e instanceof UiaError && e.code === "uia_timeout");

    t.mock.timers.enable({ apis: ["setTimeout"] });
    const check = assert.rejects(c.capture(W5), (e: unknown) => e instanceof UiaError && e.code === "uia_timeout");
    await captureSeen;
    t.mock.timers.tick(30_000);
    await check;
  }
  // dropped link after snapshot
  {
    const hub = new UiaHelperHub("t");
    const port = await hub.listen();
    const s = nc4StandIn(port, "t", (req, sock) => {
      if (req.m === "snapshot") sock.destroy();
    });
    t.after(async () => {
      s.destroy();
      await hub.close();
    });
    const c = await hub.helper(2000);
    await assert.rejects(c.snapshot(W5), (e: unknown) => e instanceof UiaError && e.code === "uia_unavailable");
  }
});

test("nc4: an explicit uia_timeout answer from the helper stays uia_timeout", async (t) => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const msg = "only the first 2 of 4 characters were typed";
  const s = standIn(port, "t", (m) => {
    if (m === "input") throw new UiaError("uia_timeout", msg);
    if (m === "release") return 0;
    return null;
  });
  t.after(async () => {
    s.destroy();
    await hub.close();
  });
  const c = await hub.helper(2000);
  await assert.rejects(c.typeText(W5, "abcd"), (e: unknown) => e instanceof UiaError && e.code === "uia_timeout" && e.message === msg);
});

test("nc4: a silent act rejects with uia_outcome_unknown at 30 s under the default 60 s client timeout (before the 60 s tool limit)", async (t) => {
  const hub = new UiaHelperHub("t");
  const port = await hub.listen();
  const seen: string[] = [];
  let gotAct!: () => void;
  const actSeen = new Promise<void>((r) => {
    gotAct = r;
  });
  const s = nc4StandIn(port, "t", (req) => {
    seen.push(req.m);
    if (req.m === "act") gotAct();
  });
  t.after(async () => {
    t.mock.timers.reset();
    s.destroy();
    await hub.close();
  });
  const c = await hub.helper(2000);
  assert.equal(c.timeoutMs, 60_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const state: { done: boolean; err?: unknown } = { done: false };
  c.act(W5, "1.2", "invoke").then(
    () => {
      state.done = true;
    },
    (err: unknown) => {
      state.done = true;
      state.err = err;
    },
  );
  await actSeen;
  t.mock.timers.tick(30_000);
  await new Promise<void>((r) => setImmediate(r));
  assert.equal(state.done, true, "act() must time out as uia_outcome_unknown at 30 s, before desktop_act/app_op's 60 s tool limit");
  isOutcomeUnknown(state.err);
  assert.deepEqual(seen, ["act"]);
});
