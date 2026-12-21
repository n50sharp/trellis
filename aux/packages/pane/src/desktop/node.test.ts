// The node's desktop pieces: the package export, one runner and one driver over one layer, the lazy helper layer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeUia, fakeCalculator } from "./fake.ts";
import { createNodeDesktop, desktopSupported, helperLayer, helperMode } from "./node.ts";
import type { UiaOpLike } from "./replay.ts";

const calcRead: UiaOpLike = { name: "read_display", description: "Read the calculator display", params: {}, uia: { window: { name: "Calculator" }, steps: [{ verb: "readname", id: "CalculatorResults" }] } };

test("@trellis/pane exports ./desktop with the runner, the driver and the node factory", async () => {
  const m = await import("@trellis/pane/desktop");
  for (const k of ["DesktopOpRunner", "DesktopDriver", "isDesktopApp", "createNodeDesktop", "desktopSupported", "helperLayer", "UiaHelperHub"]) assert.equal(typeof (m as Record<string, unknown>)[k], "function", k);
});

test("one node desktop: the runner and the driver share the layer and the refresh hook", async () => {
  const uia = new FakeUia();
  uia.addWindow(fakeCalculator());
  let refreshed = 0;
  let closed = 0;
  const d = createNodeDesktop({ layer: () => uia, ops: () => [calcRead], sleep: async () => undefined, refresh: async () => void refreshed++, close: async () => void closed++ });
  await d.refresh?.();
  const r = await d.runner.asAppOpHost().call({ agentId: "a", app: "desktop:calculator", op: "read_display", args: {} });
  assert.equal(r.ok, true);
  const s = await d.driver.snapshot({ name: "Calculator" });
  assert.match(s.text, /num7Button/);
  await d.close();
  assert.deepEqual([refreshed, closed], [1, 1]);
});

test("helperLayer starts the helper once, on first use, and again after a failed start", async () => {
  const uia = new FakeUia() as unknown as { alive: boolean };
  uia.alive = true;
  let starts = 0;
  let stops = 0;
  let fail = true;
  const h = helperLayer({
    mode: "direct",
    start: async () => {
      starts++;
      if (fail) throw new Error("no console user");
      return { client: uia as never, stop: async () => void stops++ };
    },
  });
  assert.equal(starts, 0, "nothing starts until a desktop call");
  assert.equal(await h.layer(), undefined, "a failed start is a clean no desktop");
  fail = false;
  assert.equal(await h.layer(), uia);
  assert.equal(await h.layer(), uia);
  assert.equal(starts, 2);
  await h.close();
  assert.equal(stops, 1);
  assert.equal(desktopSupported("linux"), false);
  assert.deepEqual(helperMode({ USERNAME: "SERVER$" }), { reason: "nobody is signed in on this machine" });
});

// A SYSTEM aux must not leave the one-use token in C:\Windows\Temp, where the signed-in user cannot read it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("task mode with a named user: the token goes to a folder the user can read, and the user is granted read", async () => {
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-pd-"));
  const scripts: string[] = [];
  let tokenPath = "";
  let tokenSeenBeforeStart = "";
  const h = helperLayer({
    mode: "task",
    user: "EFFIBIT\\heng",
    env: { ProgramData: pd },
    exec: { powershell: async (s) => (scripts.push(s), { code: 0, stdout: "", stderr: "" }), spawnHelper: () => ({ kill() {} }) },
    start: async (o) => {
      tokenPath = await o.writeTokenFile("tok-123");
      tokenSeenBeforeStart = fs.readFileSync(tokenPath, "utf8");
      await o.exec.powershell("x");
      throw new Error("stop here");
    },
  });
  await h.layer();
  assert.equal(tokenSeenBeforeStart, "tok-123");
  assert.ok(tokenPath.startsWith(path.join(pd, "Trellis", "uiatmp")), tokenPath);
  assert.ok(!tokenPath.startsWith(os.tmpdir() + path.sep) || pd.startsWith(os.tmpdir()), "not the machine temp folder");
  const grant = scripts.find((s) => /icacls/i.test(s));
  assert.ok(grant, "an access command ran");
  assert.ok(grant!.includes("EFFIBIT\\heng"), "it names the user");
  assert.ok(grant!.includes(tokenPath), "it names the token file");
  assert.ok(!grant!.includes("tok-123"), "never the token itself");
  fs.rmSync(pd, { recursive: true, force: true });
});

test("direct mode (a plain user-level aux) keeps writing to the temp folder, with no access command", async () => {
  const scripts: string[] = [];
  let tokenPath = "";
  const h = helperLayer({
    mode: "direct",
    exec: { powershell: async (s) => (scripts.push(s), { code: 0, stdout: "", stderr: "" }), spawnHelper: () => ({ kill() {} }) },
    start: async (o) => {
      tokenPath = await o.writeTokenFile("tok-9");
      throw new Error("stop here");
    },
    onError: () => undefined,
  });
  await h.layer();
  assert.equal(path.dirname(tokenPath), os.tmpdir());
  assert.deepEqual(scripts, []);
  fs.rmSync(tokenPath, { force: true });
});

test("a failed helper start is logged once, with the reason and without the token", async () => {
  const logged: string[] = [];
  const h = helperLayer({
    mode: "direct",
    onError: (m) => void logged.push(m),
    start: async (o) => {
      void o;
      throw new Error("could not start the helper in the owner's session: no console user");
    },
  });
  assert.equal(await h.layer(), undefined);
  assert.equal(await h.layer(), undefined);
  assert.equal(logged.length, 1, "once, not on every call");
  assert.match(logged[0]!, /no console user/);
  assert.match(logged[0]!, /desktop/i);
});

// A Windows node can start an app by name; any other node has no launch.
import { fakeNotepad } from "./fake.ts";

test("a Windows node desktop starts an app through the layer; the driver then finds its window", async () => {
  const uia = new FakeUia();
  uia.launchable["notepad.exe"] = () => fakeNotepad();
  const d = createNodeDesktop({ platform: "win32", layer: () => uia, ops: () => [], sleep: async () => undefined });
  assert.equal(typeof d.launch, "function");
  const r = await d.launch!("notepad");
  assert.equal(r.app, "Notepad");
  const s = await d.driver.snapshot({ name: r.window.title });
  assert.equal(s.window.handle, r.window.handle);
  await assert.rejects(d.launch!("cmd"), /shells and system tools are not allowed/);
});

test("a node that is not Windows has no launch; a Windows node with no helper says why", async () => {
  const uia = new FakeUia();
  for (const platform of ["linux", "darwin"]) assert.equal(createNodeDesktop({ platform, layer: () => uia, ops: () => [] }).launch, undefined, platform);
  const none = createNodeDesktop({ platform: "win32", layer: () => undefined, ops: () => [] });
  await assert.rejects(none.launch!("notepad"), (e: Error & { code?: string }) => e.code === "uia_unavailable" && /no Windows desktop session/.test(e.message));
});

test("@trellis/pane/desktop exports the launch helpers", async () => {
  const m = await import("@trellis/pane/desktop");
  for (const k of ["launchDesktopApp", "resolveDesktopApp"]) assert.equal(typeof (m as Record<string, unknown>)[k], "function", k);
});

// The windows Open app started are panes of the node, with a picture.
import { FAKE_JPEG_B64 } from "./fake.ts";
import { UiaError } from "./types.ts";

function notepadNode(extra: Partial<Parameters<typeof createNodeDesktop>[0]> = {}) {
  const uia = new FakeUia();
  uia.launchable["notepad.exe"] = () => fakeNotepad();
  let t = Date.parse("2026-12-02T10:00:00Z");
  const d = createNodeDesktop({ layer: () => uia, platform: "win32", sleep: async () => undefined, now: () => t, ...extra });
  return { uia, d, tick: (ms: number) => void (t += ms) };
}

test("R100a: a window Open app started is a pane row (desktop:<handle>, source desktop); the row drops out when the owner closes the window", async () => {
  const { uia, d } = notepadNode();
  assert.deepEqual(await d.panes(), [], "nothing started, no rows");
  const r = await d.launch!("notepad");
  const rows = await d.panes();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    pane_id: `desktop:${r.window.handle}`,
    title: "owner-notes.txt - Notepad",
    app: "desktop:notepad",
    source: "desktop",
    window_query: { name: "owner-notes.txt - Notepad", process: "Notepad" },
    opened_at: "2026-12-02T10:00:00.000Z",
  });
  // the owner closes it on the machine
  uia.wins.length = 0;
  assert.deepEqual(await d.panes(), [], "a window that is gone drops out on the next look");
  await assert.rejects(d.shot(rows[0]!.pane_id), (e: UiaError) => e.code === "uia_no_window");
});

test("R100a: the row follows the window's title; a frame host (Calculator) is found by title, not by process", async () => {
  const { uia, d } = notepadNode();
  uia.launchable["calc.exe"] = () => fakeCalculator();
  await d.launch!("notepad");
  await d.launch!("calc");
  uia.wins.find((w) => w.win.process === "Notepad")!.win.title = "todo.txt - Notepad";
  const rows = await d.panes();
  assert.equal(rows.find((r) => r.app === "desktop:notepad")?.title, "todo.txt - Notepad");
  assert.deepEqual(rows.find((r) => r.app === "desktop:calc")?.window_query, { name: "Calculator" });
});

test("R100a: a program path shows its file name as the app, not the whole command line", async () => {
  const { uia, d } = notepadNode();
  uia.launchable["c:\\apps\\edge\\msedge_proxy.exe"] = () => fakeNotepad();
  await d.launch!('"C:\\Apps\\Edge\\msedge_proxy.exe" --app-id=abc');
  assert.equal((await d.panes())[0]!.app, "desktop:msedge_proxy");
});

test("R100a: shot takes one JPEG of a started window through the layer; only windows Open app started can be pictured", async () => {
  const { uia, d } = notepadNode();
  const r = await d.launch!("notepad");
  const id = `desktop:${r.window.handle}`;
  const s = await d.shot(id);
  assert.equal(s.jpeg, FAKE_JPEG_B64);
  assert.deepEqual([s.w, s.h], [1280, 720], "scaled to at most 1280 wide");
  const small = await d.shot(id, { maxW: 640, quality: 30 });
  assert.deepEqual([small.w, small.h], [640, 360]);
  assert.ok(uia.calls.some((c) => c === `capture ${r.window.handle} maxW=640 q=30`), uia.calls.join("|"));
  // the owner's other windows are not offered
  uia.addWindow(fakeCalculator());
  await assert.rejects(d.shot("desktop:100"), (e: UiaError) => e.code === "uia_no_window" && /Open app/.test(e.message));
  // a minimised window says so plainly and is not restored
  uia.wins.find((w) => w.win.handle === r.window.handle)!.minimised = true;
  await assert.rejects(d.shot(id), /minimised/);
});

test("R100a: a layer that cannot take pictures says it needs the newer helper; no helper session is a clean error", async () => {
  const { uia, d } = notepadNode();
  const r = await d.launch!("notepad");
  (uia as { capture?: unknown }).capture = undefined;
  await assert.rejects(d.shot(`desktop:${r.window.handle}`), (e: UiaError) => e.code === "uia_not_supported" && /newer helper/.test(e.message));
  const off = createNodeDesktop({ layer: () => undefined, platform: "win32" });
  assert.deepEqual(await off.panes(), []);
  assert.deepEqual(off.known(), []);
  await assert.rejects(off.shot("desktop:1"), (e: UiaError) => e.code === "uia_no_window");
});

test("R100a: known() answers at once with the last look and starts a new look when it is old; helper trouble keeps the rows", async () => {
  const { uia, d, tick } = notepadNode();
  await d.launch!("notepad");
  assert.equal(d.known().length, 1);
  uia.wins.length = 0;
  assert.equal(d.known().length, 1, "still the last look inside two seconds");
  tick(3_000);
  assert.equal(d.known().length, 1, "this call answers the old rows and starts the look");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(d.known().length, 0, "the next call sees the window gone");
  // a node whose windows() throws keeps what it knew
  const b = notepadNode();
  await b.d.launch!("notepad");
  b.uia.windows = async () => {
    throw new UiaError("uia_unavailable", "helper stopped");
  };
  assert.equal((await b.d.panes()).length, 1);
});

test("R100a: a node that is not Windows has no launch and no rows", async () => {
  const uia = new FakeUia();
  const d = createNodeDesktop({ layer: () => uia, platform: "linux" });
  assert.equal(d.launch, undefined);
  assert.deepEqual(await d.panes(), []);
  assert.deepEqual(d.known(), []);
});

test("D67: NodeDesktop.launch hands extra arguments (the address a browser starts on) to the layer", async () => {
  const { uia, d } = notepadNode();
  uia.launchable["c:\\apps\\edge\\msedge.exe"] = () => fakeNotepad();
  await d.launch!('"C:\\Apps\\Edge\\msedge.exe"', { args: ["https://example.com/"] });
  assert.deepEqual(uia.launches, [{ exe: "C:\\Apps\\Edge\\msedge.exe", args: ["https://example.com/"] }]);
});

test("helperMode uses runtime console-user lookup when USERNAME is a machine account", () => {
  let called = 0;
  const lookup = () => {
    called++;
    return "EFFIBIT\\alice";
  };
  assert.deepEqual(helperMode({ USERNAME: "SERVER$" }, lookup), { mode: "task", user: "EFFIBIT\\alice" });
  assert.equal(called, 1);
});

test("helperMode prefers runtime console user over TRELLIS_UIA_USER and falls back when lookup is undefined", () => {
  const env = { USERNAME: "SERVER$", TRELLIS_UIA_USER: "EFFIBIT\\fallback" };
  assert.deepEqual(helperMode(env, () => "EFFIBIT\\console"), { mode: "task", user: "EFFIBIT\\console" });
  assert.deepEqual(helperMode(env, () => undefined), { mode: "task", user: "EFFIBIT\\fallback" });
});

test("helperMode returns a plain reason when nobody is signed in and TRELLIS_UIA_USER is unset", () => {
  assert.deepEqual(helperMode({ USERNAME: "SERVER$" }, () => undefined), { reason: "nobody is signed in on this machine" });
});

test("helperLayer logs nobody is signed in on this machine once when consoleUser returns undefined", async () => {
  const logged: string[] = [];
  const h = helperLayer({
    env: { USERNAME: "SERVER$" },
    consoleUser: () => undefined,
    onError: (m) => void logged.push(m),
  });
  assert.equal(await h.layer(), undefined);
  assert.equal(await h.layer(), undefined);
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /nobody is signed in on this machine/);
});

// v1.4.0 cu9: the canvas overlay. A picture of a window Open app started carries the window's last act (cu7's driver keeps it)
// while the act is recent: what, where as a share of the window, how long ago, the window's size (for the poll rate). Design 3.
import type { UiaRect, UiaSnapshot, UiaWindow } from "./types.ts";
import { ACT_RECENT_MS } from "./node.ts";

class BoxUia extends FakeUia {
  readonly boxes = new Map<string, UiaRect>();
  override async snapshot(win: UiaWindow, opts: { maxNodes?: number } = {}): Promise<UiaSnapshot> {
    const s = await super.snapshot(win, opts);
    for (const n of s.nodes) {
      const b = this.boxes.get(n.runtimeId);
      if (b) n.rect = { ...b };
    }
    return s;
  }
}

test("cu9: a shot carries the window's last act while it is recent, once looked up per act; an old act or none gives a plain picture", async () => {
  const uia = new BoxUia();
  const np = fakeNotepad();
  uia.launchable["notepad.exe"] = () => np;
  let skew = 0;
  const d = createNodeDesktop({ layer: () => uia, platform: "win32", sleep: async () => undefined, now: () => Date.now() + skew });
  const r = await d.launch!("notepad");
  const id = `desktop:${r.window.handle}`;
  uia.boxes.set("42.0", { x: 100, y: 50, w: 1600, h: 900 });
  const add = np.nodes.find((n) => n.automationId === "AddButton")!;
  uia.boxes.set(add.runtimeId, { x: 900, y: 140, w: 40, h: 40 }); // window 800,90 40x40
  assert.equal((await d.shot(id)).act, undefined, "no act yet: a plain picture");

  const a = await d.driver.act({ agentId: "a1", window: { name: r.window.title }, verb: "invoke", locator: { id: "AddButton" } });
  assert.equal(a.ok, true, a.ok ? "" : `${a.code} ${a.message}`);
  const looks = uia.calls.filter((c) => c === "snapshot").length;
  const s = await d.shot(id, { maxW: 960, quality: 45 });
  assert.ok(s.act, "a recent act rides on the picture");
  const { age_ms, at, ...rest } = s.act!;
  assert.ok(age_ms >= 0 && age_ms < ACT_RECENT_MS, String(age_ms));
  assert.equal(at, d.driver.lastAct(r.window.handle)!.at);
  assert.deepEqual(rest, { verb: "invoke", label: 'invoke on Button "Add New Tab"', box: { x: 0.5, y: 0.1, w: 0.025, h: 0.0444 }, win_w: 1600, win_h: 900, app: "Notepad" });
  await d.shot(id);
  assert.equal(uia.calls.filter((c) => c === "snapshot").length, looks + 1, "the window's size is looked up once per act, not per picture");

  skew = ACT_RECENT_MS + 1000;
  assert.equal((await d.shot(id)).act, undefined, "an act older than a few seconds is not carried");
});

test("cu9: with no size for the window an act carries its words but no place; the act of another window never rides along", async () => {
  const uia = new BoxUia();
  const np = fakeNotepad();
  uia.launchable["notepad.exe"] = () => np;
  uia.launchable["calc.exe"] = () => fakeCalculator();
  const d = createNodeDesktop({ layer: () => uia, platform: "win32", sleep: async () => undefined });
  const r = await d.launch!("notepad");
  const c = await d.launch!("calc");
  const a = await d.driver.act({ agentId: "a1", window: { name: r.window.title }, verb: "invoke", locator: { id: "AddButton" } });
  assert.equal(a.ok, true, a.ok ? "" : `${a.code} ${a.message}`);
  const s = await d.shot(`desktop:${r.window.handle}`); // 1280 wide: scaled, and the window gave no box
  assert.equal(s.act?.label, 'invoke on Button "Add New Tab"');
  assert.equal(s.act?.box, undefined);
  assert.equal(s.act?.x, undefined);
  assert.equal(s.act?.win_w, undefined);
  assert.equal((await d.shot(`desktop:${c.window.handle}`)).act, undefined, "Calculator was not acted on");
});

// v1.4.0 cu22 (docs/v1.4.0/cu0-computer-use-design.md section 13): a one-copy app opened again answers the window it already has,
// flagged reused by the helper. For the node that is the same pane, not a new one.
import { FakeWindowState } from "./fake.ts";

const EARTH_ID = "{6D809377-6AF0-444B-8957-A3773F02200E}\\Google\\Google Earth Pro\\client\\googleearth.exe";
const EARTH_WIN: UiaWindow = { handle: "3737626", title: "Google Earth Pro", className: "Qt5QWindowIcon", pid: 3240, process: "googleearth" };
const reusedOf = (r: { window: UiaWindow }): boolean | undefined => (r.window as UiaWindow & { reused?: boolean }).reused;

/** A node where Google Earth is in the Start menu; `again()` makes the next launches answer the open window, as the helper does. */
function earthNode() {
  const n = notepadNode();
  n.uia.startApps = [{ name: "Google Earth Pro", appId: EARTH_ID }];
  n.uia.launchable[EARTH_ID] = () => new FakeWindowState({ ...EARTH_WIN });
  const again = () => {
    n.uia.launch = async () => {
      const answer: UiaWindow & { reused: boolean } = { ...EARTH_WIN, reused: true };
      return answer;
    };
  };
  return { ...n, again };
}

test("cu22: opening Google Earth again answers the same window as reused; it stays one pane row with its first opened_at", async () => {
  const { d, tick, again } = earthNode();
  const first = await d.launch!("google earth pro");
  assert.equal(reusedOf(first), undefined, "a new window is not reused");
  const [row] = await d.panes();
  assert.equal(row!.opened_at, "2026-12-02T10:00:00.000Z");
  tick(90_000);
  again();
  const second = await d.launch!("google earth pro");
  assert.equal(reusedOf(second), true);
  assert.equal(second.window.handle, first.window.handle);
  assert.deepEqual(await d.panes(), [row], "one row, opened when it was first opened");
});

test("cu22: a reused window this node has no row for (Kheira was restarted) becomes a row, opened now", async () => {
  const { uia, d, tick, again } = earthNode();
  uia.addWindow(new FakeWindowState({ ...EARTH_WIN }));
  tick(90_000);
  again();
  const r = await d.launch!("google earth pro");
  assert.equal(reusedOf(r), true);
  assert.deepEqual((await d.panes()).map((x) => [x.pane_id, x.app, x.opened_at]), [["desktop:3737626", "desktop:google earth pro", "2026-12-02T10:01:30.000Z"]]);
});

test("cu22: a shell is refused before the helper is asked to start anything", async () => {
  const { uia, d } = earthNode();
  let asked = 0;
  uia.launch = async () => (asked++, { ...EARTH_WIN });
  await assert.rejects(d.launch!("cmd"), (e: UiaError) => e.code === "uia_not_supported" && /shells and system tools are not allowed/.test(e.message));
  assert.equal(asked, 0);
  assert.deepEqual(await d.panes(), []);
});

// v1.4.0 cu25 (docs/v1.4.0/cu0-computer-use-design.md section 13): Kheira closes a window it opened, through the helper's close verb
// (cu24). Only a window this node's Open app started now: the owner's own windows and a reused window are refused.
test("cu25: closeWindow closes a window Open app started through the helper, and its row drops out", async () => {
  const { uia, d } = notepadNode();
  const r = await d.launch!("notepad");
  const pane = `desktop:${r.window.handle}`;
  assert.deepEqual(await d.closeWindow!(pane), { state: "closed" });
  assert.ok(uia.calls.includes(`close ${r.window.handle} pid=${r.window.pid}`), uia.calls.join(" | "));
  assert.equal(uia.wins.length, 0, "the window is gone");
  assert.deepEqual(await d.panes(), []);
});

test("cu25: a window Kheira did not open (the owner's own) is refused in plain words, and the helper is never asked to close it", async () => {
  const { uia, d } = notepadNode();
  uia.addWindow(new FakeWindowState({ handle: "555", title: "owner.txt - Notepad", className: "Notepad", pid: 77, process: "Notepad" }));
  await assert.rejects(d.closeWindow!("desktop:555"), (e: Error & { code?: string }) => e.code === "E_NOT_ALLOWED" && /^Kheira did not open that window/.test(e.message) && /Close it on the machine/.test(e.message));
  assert.equal(uia.calls.filter((c) => c.startsWith("close ")).length, 0);
  assert.equal(uia.wins.length, 1, "the owner's window is still open");
});

test("cu25: a window Open app answered as reused (it was open before Kheira) is refused too", async () => {
  const { uia, d, tick, again } = earthNode();
  uia.addWindow(new FakeWindowState({ ...EARTH_WIN }));
  tick(1_000);
  again();
  await d.launch!("google earth pro");
  assert.equal((await d.panes()).length, 1, "it is a pane row, so the agent can use it");
  await assert.rejects(d.closeWindow!("desktop:3737626"), (e: Error & { code?: string }) => e.code === "E_NOT_ALLOWED");
  assert.equal(uia.calls.filter((c) => c.startsWith("close ")).length, 0);
  assert.equal(uia.wins.length, 1);
});

test("cu25: a window Kheira opened that was reused again is still Kheira's to close", async () => {
  const { uia, d, again } = earthNode();
  await d.launch!("google earth pro");
  again();
  await d.launch!("google earth pro");
  assert.deepEqual(await d.closeWindow!("desktop:3737626"), { state: "closed" });
  assert.equal(uia.wins.length, 0);
});

test("cu25: an app that asks to save: the answer says so, the window and its row stay", async () => {
  const { uia, d } = notepadNode();
  const r = await d.launch!("notepad");
  uia.wins[0]!.asksToSave = true;
  assert.deepEqual(await d.closeWindow!(`desktop:${r.window.handle}`), { state: "asks_to_save" });
  assert.equal(uia.wins.length, 1);
  assert.equal((await d.panes()).length, 1, "still a pane: it is still open");
});

test("cu25: a window the owner already closed answers already_closed and the row drops out", async () => {
  const { uia, d } = notepadNode();
  const r = await d.launch!("notepad");
  uia.wins.length = 0;
  assert.deepEqual(await d.closeWindow!(`desktop:${r.window.handle}`), { state: "already_closed" });
  assert.deepEqual(await d.panes(), []);
});

test("cu25: an unknown pane is refused first; an old helper without close says so plainly; a node that is not Windows has no closeWindow", async () => {
  const none = createNodeDesktop({ platform: "win32", layer: () => undefined, ops: () => [] });
  await assert.rejects(none.closeWindow!("desktop:1"), (e: Error & { code?: string }) => e.code === "E_NOT_ALLOWED", "no row, so nothing to close, whatever the helper");
  const uia = new FakeUia();
  uia.launchable["notepad.exe"] = () => fakeNotepad();
  const old = createNodeDesktop({ platform: "win32", layer: () => uia, ops: () => [], sleep: async () => undefined });
  const r = await old.launch!("notepad");
  (uia as unknown as { closeWindow?: unknown }).closeWindow = undefined;
  await assert.rejects(old.closeWindow!(`desktop:${r.window.handle}`), (e: UiaError) => e.code === "uia_not_supported" && /needs the newer helper/.test(e.message));
  assert.equal(createNodeDesktop({ platform: "linux", layer: () => uia, ops: () => [] }).closeWindow, undefined);
});
