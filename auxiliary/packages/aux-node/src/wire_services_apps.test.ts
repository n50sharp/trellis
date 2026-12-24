// R113l (docs/69-mission-apps.md): a mission step can use a desktop app and the tab the owner attached, not only a web app of its own.
// The host is the real paneAppHost and the runner is the real mission runner; the pane controller, the desktop and the add-on's tab
// list are fakes (no browser, no Windows, no network).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as minion from "../../fleet/src/minion/index.ts";

import { createMissionRunner, type MissionTurnRequest } from "../../mission/src/runner/index.ts";
import { paneAppHost, type PaneOpener } from "./wire_services.ts";

type Tab = { pane_id: string; app: string; url: string; title: string };

function fakePanes() {
  const openedUrls: string[] = [];
  const closed: Array<{ id: string; reason: string }> = [];
  const alive = new Set<string>();
  const panes: PaneOpener = {
    async open(p) {
      openedUrls.push(p.url);
      const id = `pane-${openedUrls.length}`;
      alive.add(id);
      return { pane: { pane_id: id } };
    },
    async close(id, reason) {
      alive.delete(id);
      closed.push({ id, reason });
    },
    isOpen: (id) => alive.has(id),
  };
  return { panes, openedUrls, closed, alive };
}

/** A Windows desktop that starts windows by name; a second launch of the same app would make a second window. */
function fakeDesktop(known: Array<{ pane_id: string; app: string }> = []) {
  const launched: string[] = [];
  const rows = [...known];
  const desktop = {
    async launch(name: string) {
      launched.push(name);
      const handle = String(0x100 + launched.length);
      rows.push({ pane_id: `desktop:${handle}`, app: `desktop:${name}` });
      return { app: name[0]!.toUpperCase() + name.slice(1), window: { handle, title: `Untitled - ${name}`, pid: 40 + launched.length, process: `${name}.exe` } };
    },
    async panes() {
      return rows;
    },
  };
  return { desktop, launched, rows };
}

const openArgs = (task_id: string, over: Record<string, unknown>) => ({ agentId: "m1", sessionId: "s1", mission_id: "mis-1", task_id, ...over }) as never;

describe("R113l: desktop apps through the app host", () => {
  test("a desktop step starts the app by name and gets its window; a later step of the mission uses the same window", async () => {
    const f = fakePanes();
    const d = fakeDesktop();
    const host = paneAppHost(f.panes, { desktop: () => d.desktop });
    const a = await host.open(openArgs("t1", { source: "desktop", command: "notepad" }));
    assert.equal(a.pane_id, "desktop:257");
    assert.deepEqual(a.window_query, { name: "Untitled - notepad", process: "notepad.exe" });
    const b = await host.open(openArgs("t2", { source: "desktop", command: "Notepad" }));
    assert.equal(b.pane_id, a.pane_id, "D48: one window per app per mission");
    assert.deepEqual(d.launched, ["notepad"], "started once");
    assert.deepEqual(f.openedUrls, [], "no web pane for a desktop app");
  });

  test("a window the mission already started is found again by the app host after a restart of the task, not started twice", async () => {
    const f = fakePanes();
    const d = fakeDesktop([{ pane_id: "desktop:9", app: "desktop:calc" }]);
    const host = paneAppHost(f.panes, { desktop: () => d.desktop });
    const r = await host.open(openArgs("t1", { source: "desktop", command: "calc" }));
    assert.equal(r.pane_id, "desktop:9");
    assert.deepEqual(d.launched, []);
  });

  test("another mission gets its own window", async () => {
    const f = fakePanes();
    const d = fakeDesktop();
    const host = paneAppHost(f.panes, { desktop: () => d.desktop });
    const a = await host.open(openArgs("t1", { source: "desktop", command: "notepad" }));
    const b = await host.open(openArgs("t9", { source: "desktop", command: "notepad", mission_id: "mis-2" }));
    assert.notEqual(a.pane_id, b.pane_id);
  });

  test("a machine without desktop support says so in plain words", async () => {
    const host = paneAppHost(fakePanes().panes, { desktop: () => null });
    await assert.rejects(host.open(openArgs("t1", { source: "desktop", command: "notepad" })), /Windows/);
    const bare = paneAppHost(fakePanes().panes);
    await assert.rejects(bare.open(openArgs("t1", { source: "desktop", command: "notepad" })), /Windows/);
  });

  test("the mission's clean-up leaves a desktop window alone (Kheira cannot close desktop apps yet) and does not fail", async () => {
    const f = fakePanes();
    const d = fakeDesktop();
    const host = paneAppHost(f.panes, { desktop: () => d.desktop });
    await host.open(openArgs("t1", { source: "desktop", command: "notepad" }));
    const closed = await host.closeMission!({ mission_id: "mis-1", sessions: [{ agent: "m1", session_id: "s1" }] });
    assert.deepEqual(closed, []);
    assert.deepEqual(f.closed, []);
  });
});

describe("R113l: the owner's attached tab through the app host", () => {
  const tab: Tab = { pane_id: "ext:7", app: "https://mail.test", url: "https://mail.test/inbox?x=1", title: "Inbox" };

  test("the step uses the attached tab of its app instead of opening a copy", async () => {
    const f = fakePanes();
    const host = paneAppHost(f.panes, { attachedTabs: () => [tab] });
    const r = await host.open(openArgs("t1", { source: "web", url: "https://mail.test" }));
    assert.equal(r.pane_id, "ext:7");
    assert.equal(r.attached, true);
    assert.deepEqual(f.openedUrls, [], "no second copy");
    assert.deepEqual(host.openPanes!({ mission_id: "mis-1", sessions: [] }), [{ pane_id: "ext:7", app: "https://mail.test" }], "the agent is told the tab is open");
  });

  test("the mission never closes the owner's tab: not the task's end, not the clean-up", async () => {
    const f = fakePanes();
    const host = paneAppHost(f.panes, { attachedTabs: () => [tab] });
    await host.open(openArgs("t1", { source: "web", url: "https://mail.test" }));
    await host.close("ext:7");
    const closed = await host.closeMission!({ mission_id: "mis-1", sessions: [] });
    assert.deepEqual(closed, []);
    assert.deepEqual(f.closed, []);
  });

  test("a tab the add-on stamped with the mission is still never closed by the clean-up", async () => {
    const f = fakePanes();
    f.alive.add("ext:7");
    const stamped: PaneOpener = {
      ...f.panes,
      list: () => [{ pane_id: "ext:7", app: "https://mail.test", url: tab.url }],
      get: () => ({ ev: { agentId: "m1", sessionId: "s1", stamp: { mission_id: "mis-1" } } }),
    };
    const host = paneAppHost(stamped, { attachedTabs: () => [tab] });
    const closed = await host.closeMission!({ mission_id: "mis-1", sessions: [{ agent: "m1", session_id: "s1" }] });
    assert.deepEqual(closed, []);
    assert.deepEqual(f.closed, []);
  });

  test("another app, or no attached tab, opens the step's own pane as before", async () => {
    const f = fakePanes();
    const host = paneAppHost(f.panes, { attachedTabs: () => [tab] });
    const r = await host.open(openArgs("t1", { source: "web", url: "https://maps.test" }));
    assert.equal(r.pane_id, "pane-1");
    assert.equal(r.attached, undefined);
    const f2 = fakePanes();
    const host2 = paneAppHost(f2.panes, { attachedTabs: () => [] });
    assert.equal((await host2.open(openArgs("t1", { source: "web", url: "https://mail.test" }))).pane_id, "pane-1");
  });

  test("a tab the owner closed meanwhile is no longer open, so the step opens its own", async () => {
    const f = fakePanes();
    let tabs: Tab[] = [tab];
    const host = paneAppHost(f.panes, { attachedTabs: () => tabs });
    await host.open(openArgs("t1", { source: "web", url: "https://mail.test" }));
    tabs = [];
    assert.equal(host.isOpen!("ext:7"), false);
    const r = await host.open(openArgs("t2", { source: "web", url: "https://mail.test" }));
    assert.equal(r.pane_id, "pane-1");
  });
});

describe("R113l: a mission with a desktop step and an attached-tab step", () => {
  test("the runner runs both: the tab is used and left open, the desktop window is handed to the agent, the clean-up closes only what the mission opened", async () => {
    const f = fakePanes();
    const d = fakeDesktop();
    const tab: Tab = { pane_id: "ext:7", app: "https://mail.test", url: "https://mail.test/inbox", title: "Inbox" };
    const host = paneAppHost(f.panes, { desktop: () => d.desktop, attachedTabs: () => [tab] });
    const turns: MissionTurnRequest[] = [];
    const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
    const mr = createMissionRunner({
      stepPauseMs: 0, // R183: no 3 s pause between steps in tests
      host,
      agent: { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: "done" }) },
      allowOrigin: () => true,
      storeBlob: async (t) => `sha256:${Buffer.from(t).toString("hex").slice(0, 8)}`,
      sender,
    });
    const runner = new minion.TaskRunner({
      sender: mr.sender(sender),
      agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
      defaultAgent: "m1",
      storeResult: mr.storeResult(async () => "sha256:plain"),
      scheduleEvery: () => () => {},
    });
    mr.install(runner);
    await runner.assign({
      task_id: "d1",
      run_id: "r-d1",
      mission_id: "mis-1",
      app: { app_id: "notepad", source: "desktop", command: "notepad", name: "Notepad" },
      body: JSON.stringify({ mission_id: "mis-1", instruction: "type the flight number" }),
    } as never);
    await runner.idle();
    await runner.assign({
      task_id: "w1",
      run_id: "r-w1",
      mission_id: "mis-1",
      app_id: "mail",
      app: { app_id: "mail", source: "web", origin: "https://mail.test", name: "Mail" },
      body: JSON.stringify({ mission_id: "mis-1", app_origin: "https://mail.test", instruction: "read the newest mail" }),
    } as never);
    await runner.idle();

    assert.equal(turns.length, 2);
    assert.equal(turns[0]!.pane_id, "desktop:257");
    assert.ok(turns[0]!.tools.includes("desktop_snapshot") && turns[0]!.tools.includes("desktop_act"), "the desktop step's agent gets the desktop tools");
    assert.match(turns[0]!.text, /Untitled - notepad/, "the agent is told which window is its app");
    assert.equal(turns[1]!.pane_id, "ext:7", "the attached tab is the step's pane");
    assert.ok(!turns[1]!.tools.includes("desktop_act"));
    assert.match(turns[1]!.text, /attached/i);
    assert.deepEqual(f.openedUrls, [], "no copy of the owner's tab was opened");
    assert.deepEqual(d.launched, ["notepad"]);
    assert.deepEqual(f.closed, [], "nothing closed at the end of the steps");

    const gone = await host.closeMission!({ mission_id: "mis-1", sessions: [{ agent: "m1", session_id: turns[1]!.session_id }] });
    assert.deepEqual(gone, [], "the owner's tab and the desktop window stay");
  });
});
