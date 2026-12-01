// R75-8b: the node's desktop pieces: the package export, one runner and one driver over one layer, the lazy helper layer.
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
  assert.equal(helperMode({ USERNAME: "SERVER$" }), undefined);
});

// D46 (v0.11.1): a SYSTEM aux must not leave the one-use token in C:\Windows\Temp, where the signed-in user cannot read it.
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

// R81 (v0.11.2): a Windows node can start an app by name; any other node has no launch.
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
