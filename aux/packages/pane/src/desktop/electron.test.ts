// R75-8: the Electron-as-CDP launch path: the plan (what is refused and why) and the pipe, with a fake app on the other end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { planElectronLaunch, launchElectronCdp, CdpPipe, type ElectronChild, type ElectronDeps } from "./electron.ts";

test("a normal Electron app gets a pipe and a throw-away profile, and our own debugging flags replace the app's", () => {
  const p = planElectronLaunch({ exe: "C:\\Users\\o\\AppData\\Local\\Obsidian\\Obsidian.exe", tempUserDataDir: "C:\\Temp\\trellis-ud1", args: ["--remote-debugging-port=9222", "--user-data-dir=C:\\owner"] });
  assert.equal(p.ok, true);
  if (p.ok) {
    assert.deepEqual(p.argv, ["--user-data-dir=C:\\Temp\\trellis-ud1", "--remote-debugging-pipe"]);
    assert.equal(p.userDataDir, "C:\\Temp\\trellis-ud1");
  }
});

test("packaged (MSIX) apps and WebView2 hosts go to UI Automation, with the reason", () => {
  const claude = planElectronLaunch({ exe: "C:\\Program Files\\WindowsApps\\Claude_1.0_x64__abc\\app\\Claude.exe", tempUserDataDir: "t" });
  assert.deepEqual([claude.ok, !claude.ok && claude.fallback], [false, "uia"]);
  assert.match(!claude.ok ? claude.reason : "", /packaged \(MSIX\)/);
  const outlook = planElectronLaunch({ exe: "C:\\x\\olk.exe", tempUserDataDir: "t" });
  assert.deepEqual([outlook.ok, !outlook.ok && outlook.fallback], [false, "uia"]);
  assert.match(!outlook.ok ? outlook.reason : "", /WebView2/);
});

test("the owner's profile needs the app closed first", () => {
  const running = planElectronLaunch({ exe: "C:\\a\\Discord.exe", profile: "owner", ownerUserDataDir: "C:\\Users\\o\\AppData\\Roaming\\discord", running: true });
  assert.deepEqual([running.ok, !running.ok && running.fallback], [false, "close_app"]);
  assert.match(!running.ok ? running.reason : "", /Close it first/);
  const closed = planElectronLaunch({ exe: "C:\\a\\Discord.exe", profile: "owner", ownerUserDataDir: "C:\\Users\\o\\AppData\\Roaming\\discord", running: false });
  assert.equal(closed.ok, true);
  if (closed.ok) assert.ok(closed.argv.includes("--user-data-dir=C:\\Users\\o\\AppData\\Roaming\\discord"));
});

function fakeApp(opts: { pages?: number; exitBefore?: boolean } = {}) {
  const toApp = new PassThrough();
  const fromApp = new PassThrough();
  let buf = "";
  const killed: number[] = [];
  const exits: ((c: number | null) => void)[] = [];
  toApp.setEncoding("utf8");
  toApp.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\0")) >= 0) {
      const m = JSON.parse(buf.slice(0, i)) as { id: number; method: string; params: Record<string, unknown>; sessionId?: string };
      buf = buf.slice(i + 1);
      const reply = (result: unknown) => fromApp.write(JSON.stringify({ id: m.id, result, ...(m.sessionId ? { sessionId: m.sessionId } : {}) }) + "\0");
      if (opts.exitBefore) return;
      if (m.method === "Browser.getVersion") reply({ product: "Chrome/150.0" });
      else if (m.method === "Target.getTargets") reply({ targetInfos: opts.pages === 0 ? [] : [{ targetId: "T1", type: "page", url: "app://obsidian.md" }] });
      else if (m.method === "Target.attachToTarget") reply({ sessionId: "S1" });
      else if (m.method === "Runtime.evaluate") reply({ result: { value: `S=${m.sessionId} ${String((m.params as { expression: string }).expression)}` } });
      else reply({});
    }
  });
  const child: ElectronChild = { pid: 4321, stdio: { 3: toApp, 4: fromApp }, once: (_e, f) => void exits.push(f) };
  const deps: ElectronDeps = { spawn: () => child, killTree: async (pid) => void killed.push(pid) };
  return { deps, killed, exit: (c: number) => exits.forEach((f) => f(c)) };
}

test("launch: the pipe answers, the first page is attached, calls carry its session, stop kills only our tree", async () => {
  const app = fakeApp();
  const plan = planElectronLaunch({ exe: "C:\\a\\Obsidian.exe", tempUserDataDir: "C:\\t" });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  const pane = await launchElectronCdp(app.deps, plan, 2000);
  assert.equal(pane.version, "Chrome/150.0");
  const r = (await pane.send("Runtime.evaluate", { expression: "1+1" })) as { result: { value: string } };
  assert.equal(r.result.value, "S=S1 1+1");
  await pane.stop();
  assert.deepEqual(app.killed, [4321]);
});

test("a page that never opens, or an app that exits at once, is a plain reason that names the fallback", async () => {
  const plan = planElectronLaunch({ exe: "C:\\a\\Discord.exe", tempUserDataDir: "C:\\t" });
  if (!plan.ok) throw new Error("plan");
  const none = fakeApp({ pages: 0 });
  await assert.rejects(launchElectronCdp(none.deps, plan, 300), /opened no page.*UI Automation/s);
  assert.deepEqual(none.killed, [4321]);
  const gone = fakeApp({ exitBefore: true });
  const p = launchElectronCdp(gone.deps, plan, 150);
  gone.exit(1);
  await assert.rejects(p, /exited with code 1 before the pipe answered/);
  assert.deepEqual(gone.killed, [4321]);
});

test("CdpPipe: NUL-framed messages split across chunks, events kept, close fails pending calls", async () => {
  const to = new PassThrough();
  const from = new PassThrough();
  const pipe = new CdpPipe(to, from);
  const p = pipe.send("A.b", {}, undefined, 1000);
  from.write('{"method":"Page.loadEventFired","params":{}}\0{"id":1,"res');
  from.write('ult":{"ok":true}}\0');
  assert.deepEqual(await p, { ok: true });
  assert.equal(pipe.events[0]!.method, "Page.loadEventFired");
  const q = pipe.send("C.d", {}, undefined, 1000);
  from.end();
  await assert.rejects(q, /closed its debugging pipe/);
});
