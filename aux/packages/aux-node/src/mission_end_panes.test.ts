// v0.11.1 D48 + D49 (Cheng 30 Nov, testrun 6): a mission's panes close when the mission ends; one pane per app per mission.
// Overlord: a mission going done / failed / archived pushes the O2M mission.mode kind with `ended: true` to every machine that ran
// its tasks (no new core kind), and on start the same push goes out for missions that ended earlier. Minion: the push calls
// AppHost.closeMission for THAT mission only. AppHost reuses a mission's pane for the same app and never takes an owner's pane.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createMissionRunner } from "../../mission/src/runner/index.ts";
import { onMissionEnded, wireTrustMinion } from "./wire_trust_minion.ts";
import { createMissionEndPush, endedMissionOf, wireTrustOverlord } from "./wire_trust_overlord.ts";
import { paneAppHost, type PaneOpener } from "./wire_services.ts";

test("endedMissionOf: a mission that goes done or failed, or is archived, ends; anything else does not", () => {
  assert.equal(endedMissionOf({ kind: "mission_state_change", payload: { mission_id: "m1", from: "judging", to: "done" } }), "m1");
  assert.equal(endedMissionOf({ kind: "mission_state_change", payload: { mission_id: "m2", to: "failed" } }), "m2");
  assert.equal(endedMissionOf({ kind: "mission_archived", payload: { mission_id: "m3" } }), "m3");
  assert.equal(endedMissionOf({ kind: "mission_state_change", payload: { mission_id: "m4", to: "judging" } }), undefined);
  assert.equal(endedMissionOf({ kind: "mission_state_change", payload: { mission_id: "m5", to: "running" } }), undefined);
  assert.equal(endedMissionOf({ kind: "task_result", payload: { mission_id: "m6", to: "done" } }), undefined);
  assert.equal(endedMissionOf({ kind: "mission_archived" }), undefined);
});

test("a mission going done pushes `ended` to each machine that ran its tasks, once", async () => {
  const pushed: Array<{ node: string; payload: Record<string, unknown> }> = [];
  const p = createMissionEndPush({
    machines: (id) => (id === "m1" ? ["n1", "n2", "n1"] : ["n3"]),
    push: async (node, payload) => void pushed.push({ node, payload }),
    onError: (e) => assert.fail(String(e)),
    now: () => new Date("2026-11-30T10:00:00Z"),
  });
  assert.deepEqual(await p.ended("m1"), ["n1", "n2"]);
  assert.deepEqual(pushed.map((x) => x.node), ["n1", "n2"]);
  for (const x of pushed) {
    assert.equal(x.payload.mission_id, "m1");
    assert.equal(x.payload.ended, true);
    assert.equal(x.payload.minion, x.node);
    // the shape the core's mission.mode payload schema requires, so the push passes as the existing kind
    for (const k of ["mission_id", "minion", "mode", "sop_names", "sop_allow", "set_by", "at", "seq"]) assert.ok(k in x.payload, `${k} is in the payload`);
  }
  assert.deepEqual(await p.ended("m1"), [], "once per mission");
  assert.equal(pushed.length, 2);
});

function fakeOverlordPort(self = "n-self") {
  const sent: Array<{ kind: string; to: string; payload: Record<string, unknown> }> = [];
  const port = {
    async call(m: string, params: Record<string, unknown> = {}) {
      if (m === "fleet.send") sent.push({ kind: String(params.kind), to: String(params.to), payload: params.payload as Record<string, unknown> });
      if (m === "fleet.status") return { node_id: self, nodes: [] };
      return {};
    },
    subscribe: () => () => {},
  };
  return { port, sent };
}

function overlordWith(missionRows: Array<{ mission_id: string; state: string; archived?: boolean }>, tasks: Record<string, Array<{ task_id: string; assignee: string; claimed?: string }>>, self = "n-self") {
  const { port, sent } = fakeOverlordPort(self);
  const router: { trust?: any } = {};
  const missions = {
    store: { get: () => null, tasks: () => [], minionModes: () => [] },
    record: async () => ({}),
    get: () => ({ mission: {} }),
    list: () => ({ missions: missionRows }),
  };
  const taskDeps = {
    store: {
      list: ({ mission_id }: { mission_id: string }) => tasks[mission_id] ?? [],
      runs: (task_id: string) => {
        const t = Object.values(tasks).flat().find((x) => x.task_id === task_id);
        return t?.claimed ? [{ claimed_by: t.claimed }] : [];
      },
    },
  };
  const w = wireTrustOverlord({ port: port as never, append: async () => ({}), router, missions, tasks: taskDeps, chat: {}, config: { default_mode: "operator", default_sops: [] }, onError: (e) => assert.fail(String(e)) });
  return { w, sent };
}

test("wireTrustOverlord: missionEnded sends the O2M mission.mode kind with ended:true to the minions of the mission's tasks (a capability task: the node that claimed it)", async () => {
  const o = overlordWith([], { m1: [{ task_id: "t1", assignee: "minion:n1" }, { task_id: "t2", assignee: "capability:web", claimed: "n2" }, { task_id: "t3", assignee: "minion:n1" }], m2: [{ task_id: "t4", assignee: "minion:n9" }] });
  try {
    assert.deepEqual((await o.w.missionEnded("m1")).sort(), ["n1", "n2"]);
    assert.deepEqual(o.sent.map((s) => [s.kind, s.to, s.payload.mission_id, s.payload.ended]).sort(), [["mission.mode", "n1", "m1", true], ["mission.mode", "n2", "m1", true]]);
    assert.ok(o.sent.every((s) => s.payload.mission_id !== "m2"), "another mission is not told");
  } finally {
    await o.w();
  }
});

test("wireTrustOverlord: on start the same push goes for missions that already ended (done, failed, archived), not for running ones", async () => {
  const o = overlordWith(
    [{ mission_id: "old-done", state: "done" }, { mission_id: "old-failed", state: "failed" }, { mission_id: "old-arch", state: "running", archived: true }, { mission_id: "live", state: "running" }],
    { "old-done": [{ task_id: "a", assignee: "minion:n1" }], "old-failed": [{ task_id: "b", assignee: "minion:n1" }], "old-arch": [{ task_id: "c", assignee: "minion:n2" }], live: [{ task_id: "d", assignee: "minion:n1" }] },
  );
  try {
    await o.w.sweepEnded();
    assert.deepEqual(o.sent.map((s) => `${s.payload.mission_id}->${s.to}`).sort(), ["old-arch->n2", "old-done->n1", "old-failed->n1"]);
    await o.w.sweepEnded();
    assert.equal(o.sent.length, 3, "a second sweep sends nothing again");
  } finally {
    await o.w();
  }
});

test("the main machine's own panes close too: its push goes straight to its own runner (no fleet send to itself)", async () => {
  const o = overlordWith([], { m1: [{ task_id: "t1", assignee: "minion:n-self" }] }, "n-self");
  const seen: string[] = [];
  const off = onMissionEnded((id) => void seen.push(id));
  const { port } = { port: { subscribe: () => () => {} } };
  const un = wireTrustMinion({ port: port as never, paneController: null, onError: (e) => assert.fail(String(e)), local: true });
  try {
    await o.w.missionEnded("m1");
    assert.deepEqual(seen, ["m1"]);
    assert.equal(o.sent.length, 0);
  } finally {
    await un();
    await off();
    await o.w();
  }
});

function fakeMinionPort() {
  const cbs: Array<{ kinds: string[]; cb: (d: any) => void }> = [];
  const port = { subscribe: (kinds: string[], cb: (d: any) => void) => (cbs.push({ kinds, cb }), () => {}) };
  const emit = (kind: string, payload: unknown) => cbs.filter((c) => c.kinds.includes(kind)).forEach((c) => c.cb({ envelope: { kind, payload } }));
  return { port, emit };
}

test("minion: the ended push calls closeMission for THAT mission only, and forgets the approval", async () => {
  const closes: string[] = [];
  const opened: string[] = [];
  const runner = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: {
      open: async (p) => (opened.push(p.mission_id), { pane_id: `pane-${opened.length}` }),
      close: async () => {},
      closeMission: async (p) => (closes.push(p.mission_id), [`closed-of-${p.mission_id}`]),
    },
    agent: { runTurn: async () => ({ stop_reason: "end", text: "x" }) },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async () => ({}) } as never,
  });
  const { port, emit } = fakeMinionPort();
  const offEnd = onMissionEnded((id) => runner.endMission(id));
  const un = wireTrustMinion({ port: port as never, paneController: null, onError: (e) => assert.fail(String(e)) });
  try {
    emit("mission.mode", { mission_id: "m1", minion: "n1", mode: "operator", sop_names: [], sop_allow: [], set_by: "overlord", at: "2026-11-30T10:00:00Z", seq: 0, ended: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(closes, ["m1"], "only the ended mission's panes are closed");
    // an ordinary mode push (no ended flag) closes nothing
    emit("mission.mode", { mission_id: "m2", minion: "n1", mode: "advisor", sop_names: [], sop_allow: [], set_by: "o", at: "x", seq: 3 });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(closes, ["m1"]);
    // an unrelated kind never ends a mission
    emit("task.assign", { mission_id: "m3", body: JSON.stringify({ mode: "operator", ended: true }) });
    assert.deepEqual(closes, ["m1"]);
  } finally {
    await un();
    await offEnd();
  }
});

// ---- AppHost: one pane per app per mission (D48) ----
function fakePanes() {
  const open = new Set<string>();
  const stamps = new Map<string, Record<string, string>>();
  const events = new Map<string, { agentId?: string; sessionId?: string; stamp?: Record<string, string> }>();
  const apps = new Map<string, string>();
  let n = 0;
  const opens: Array<{ url: string; stamp?: Record<string, string> }> = [];
  const closedIds: string[] = [];
  const panes: PaneOpener = {
    open: async (p) => {
      const id = `pane-${++n}`;
      open.add(id);
      opens.push({ url: p.url, ...(p.stamp ? { stamp: p.stamp } : {}) });
      events.set(id, { agentId: p.agentId, ...(p.sessionId ? { sessionId: p.sessionId } : {}), stamp: p.stamp ?? {} });
      apps.set(id, new URL(p.url).origin);
      return { pane: { pane_id: id } };
    },
    close: async (id) => void (open.delete(id), closedIds.push(id)),
    list: () => [...open].map((pane_id) => ({ pane_id, app: apps.get(pane_id)!, url: apps.get(pane_id)! })),
    get: (id) => ({ ev: events.get(id) }),
    isOpen: (id) => open.has(id),
  };
  const add = (id: string, o: { app: string; stamp?: Record<string, string>; agentId?: string; sessionId?: string }) => {
    open.add(id);
    apps.set(id, o.app);
    events.set(id, { ...(o.agentId ? { agentId: o.agentId } : {}), ...(o.sessionId ? { sessionId: o.sessionId } : {}), stamp: o.stamp ?? {} });
  };
  return { panes, opens, closedIds, add, open };
}
const base = { agentId: "a1", sessionId: "s1", source: "web" as const, url: "https://scribe.example/console" };

test("AppHost: a later task of the mission reuses the first task's pane on the same app; another mission or another app opens its own", async () => {
  const f = fakePanes();
  const host = paneAppHost(f.panes);
  const a = await host.open({ ...base, mission_id: "m1", task_id: "t1" });
  const b = await host.open({ ...base, mission_id: "m1", task_id: "t2" });
  assert.equal(a.pane_id, b.pane_id);
  assert.equal(f.opens.length, 1);
  const c = await host.open({ ...base, mission_id: "m2", task_id: "t3" });
  assert.notEqual(c.pane_id, a.pane_id, "another mission has its own pane");
  const d = await host.open({ ...base, url: "https://other.example/", mission_id: "m1", task_id: "t4" });
  assert.notEqual(d.pane_id, a.pane_id, "another app has its own pane");
  assert.equal(f.opens.length, 3);
});

test("AppHost: a reused pane the owner closed meanwhile is opened again", async () => {
  const f = fakePanes();
  const host = paneAppHost(f.panes);
  const a = await host.open({ ...base, mission_id: "m1", task_id: "t1" });
  f.open.delete(a.pane_id);
  const b = await host.open({ ...base, mission_id: "m1", task_id: "t2" });
  assert.notEqual(a.pane_id, b.pane_id);
  assert.equal(host.isOpen?.(a.pane_id), false);
  assert.equal(host.isOpen?.(b.pane_id), true);
});

test("AppHost: an owner-opened pane or an attached tab on the same app is never taken over (nor closed)", async () => {
  const f = fakePanes();
  f.add("owner-pane", { app: "https://scribe.example", stamp: { source: "owner_open_app" } });
  f.add("ext-tab", { app: "https://scribe.example", stamp: { opened_by: "browser_ext" } });
  const host = paneAppHost(f.panes);
  const a = await host.open({ ...base, mission_id: "m1", task_id: "t1" });
  assert.notEqual(a.pane_id, "owner-pane");
  assert.notEqual(a.pane_id, "ext-tab");
  const closed = await host.closeMission!({ mission_id: "m1", sessions: [{ agent: "a1", session_id: "s1" }] });
  assert.deepEqual(closed, [a.pane_id]);
  assert.ok(f.open.has("owner-pane") && f.open.has("ext-tab"));
});

test("AppHost: closeMission closes only that mission's panes (its own, stamped, or opened by its agent's turn); the next task opens a fresh pane", async () => {
  const f = fakePanes();
  f.add("other-mission", { app: "https://x.example", stamp: { mission_id: "m2" } });
  f.add("agent-pane", { app: "https://scribe.example", agentId: "a1", sessionId: "s1" }); // opened by the agent's own pane_open in m1's turn
  f.add("someone-else", { app: "https://y.example", agentId: "a9", sessionId: "s9" });
  const host = paneAppHost(f.panes);
  const a = await host.open({ ...base, mission_id: "m1", task_id: "t1" });
  assert.deepEqual((await host.closeMission!({ mission_id: "m1", sessions: [{ agent: "a1", session_id: "s1" }] })).sort(), [a.pane_id, "agent-pane"].sort());
  assert.ok(f.open.has("other-mission") && f.open.has("someone-else"));
  const b = await host.open({ ...base, mission_id: "m1", task_id: "t2" });
  assert.notEqual(b.pane_id, a.pane_id);
});

test("AppHost: openPanes lists the mission's open panes (what the agent is told to reuse in place of its own pane_open)", async () => {
  const f = fakePanes();
  f.add("owner-pane", { app: "https://scribe.example", stamp: { source: "owner_open_app" } });
  f.add("agent-pane", { app: "https://scribe.example", agentId: "a1", sessionId: "s1" });
  const host = paneAppHost(f.panes);
  const a = await host.open({ ...base, url: "https://other.example/", mission_id: "m1", task_id: "t1" });
  const list = host.openPanes!({ mission_id: "m1", sessions: [{ agent: "a1", session_id: "s1" }] });
  assert.deepEqual(list.map((x) => [x.pane_id, x.app]).sort(), [[a.pane_id, "https://other.example"], ["agent-pane", "https://scribe.example"]].sort());
});
