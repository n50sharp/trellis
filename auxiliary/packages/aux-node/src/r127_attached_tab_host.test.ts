// R127 (Kheira v1.0.9 effibit01, 6 Dec 2026): the app host and the owner's attached tab. The step's app is the attached tab, the hidden
// pane an earlier step opened is not offered to the agent beside it, and a mission's end never closes (detaches) an x- tab, even while
// the add-on reconnects and its tab list is empty for a moment. The host is the real paneAppHost; the pane controller and the add-on's
// tab list are fakes (closing an x- id on the real controller detaches the tab: browser_ext.ts close -> releasePane).
import assert from "node:assert/strict";
import { test } from "node:test";
import { paneAppHost, type PaneOpener } from "./wire_services.ts";

const origin = "http://127.0.0.1:42003";
const tab = { pane_id: "x-128650724-b85548", app: origin, url: `${origin}/#v=2&lat=1.35&lon=104.00&alt=120000`, title: "God's Eye View" };
const openArgs = (task_id: string, mission_id = "mis-1") => ({ agentId: "agent", sessionId: "s1", mission_id, task_id, source: "web", url: origin }) as never;

function fakePanes(rows: Array<{ pane_id: string; stamp?: Record<string, string> }> = []) {
  const closed: string[] = [];
  const alive = new Set<string>(rows.map((r) => r.pane_id));
  let n = 0;
  const panes: PaneOpener = {
    async open() {
      const id = `p-hidden-${++n}`;
      alive.add(id);
      rows.push({ pane_id: id, stamp: { mission_id: "mis-1" } });
      return { pane: { pane_id: id } };
    },
    async close(id) {
      alive.delete(id);
      closed.push(id);
    },
    isOpen: (id) => alive.has(id),
    list: () => rows.filter((r) => alive.has(r.pane_id)).map((r) => ({ pane_id: r.pane_id, url: origin })),
    get: (id) => {
      const r = rows.find((x) => x.pane_id === id);
      return r ? { ev: { agentId: "agent", sessionId: "s1", stamp: r.stamp ?? {} } } : undefined;
    },
  };
  return { panes, closed };
}

test("attachedTab names the owner's tab of the app; the agent is offered the tab, not the hidden pane of the same app", async () => {
  let tabs: Array<typeof tab> = [];
  const f = fakePanes();
  const host = paneAppHost(f.panes, { attachedTabs: () => tabs });
  const first = await host.open(openArgs("t1"));
  assert.equal(first.pane_id, "p-hidden-1", "no tab attached yet: the step's own pane");
  assert.equal(host.attachedTab!(origin), undefined);
  tabs = [tab];
  assert.equal(host.attachedTab!(`${origin}/whatever`), tab.pane_id);
  const second = await host.open(openArgs("t2"));
  assert.equal(second.pane_id, tab.pane_id);
  assert.equal(second.attached, true);
  assert.deepEqual(host.openPanes!({ mission_id: "mis-1", sessions: [{ agent: "agent", session_id: "s1" }] }), [{ pane_id: tab.pane_id, app: origin }], "only the tab the owner sees");
});

test("the mission's end never closes an x- tab, even while the add-on reconnects (its tab list empty for a moment)", async () => {
  const f = fakePanes([{ pane_id: tab.pane_id, stamp: { mission_id: "mis-1" } }]);
  let tabs: Array<typeof tab> = [tab];
  const host = paneAppHost(f.panes, { attachedTabs: () => tabs });
  await host.open(openArgs("t1"));
  await host.open(openArgs("t1", "mis-2")); // another mission's step on the same tab
  tabs = []; // the add-on link drops for a moment
  const closed = await host.closeMission!({ mission_id: "mis-1", sessions: [{ agent: "agent", session_id: "s1" }] });
  assert.deepEqual(closed, []);
  await host.close(tab.pane_id);
  // a fresh host (aux restarted: it never used the tab) is told to close it
  const fresh = paneAppHost(f.panes, { attachedTabs: () => [] });
  await fresh.close(tab.pane_id);
  assert.deepEqual(await fresh.closeMission!({ mission_id: "mis-1", sessions: [{ agent: "agent", session_id: "s1" }] }), []);
  assert.deepEqual(f.closed, [], "the owner's tab is never closed or detached by a mission");
});

test("the mission's end still closes the hidden pane it opened", async () => {
  const f = fakePanes();
  const host = paneAppHost(f.panes, { attachedTabs: () => [] });
  const r = await host.open(openArgs("t1"));
  assert.deepEqual(await host.closeMission!({ mission_id: "mis-1", sessions: [] }), [r.pane_id]);
  assert.deepEqual(f.closed, [r.pane_id]);
});
