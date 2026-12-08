// R180 part B review regressions (card t_4275cac2): the overlord's exploring run is bound to its agent, a read (pane_snapshot) opens no
// tab and claims none, the mission holds its tab until it ends or is stopped, and two chat sessions of one agent are two sessions.
// Real TabHolds, scope gate, explore chat and mission runner; the pane controller, host, agent and sender are fakes at the edge.
import assert from "node:assert/strict";
import { test } from "node:test";

import { minion } from "@trellis/fleet";
import { HOLD_STALE_MS, TabHolds } from "./holds.ts";
import { scopePanesToMission } from "./scope.ts";
import { createExploreChat, type ExplorePaneRow, type ExploreSessionPort } from "../assist/explore_chat.ts";
import { createMissionRunner } from "../runner/run.ts";
import type { AppHost, MissionAgentPort, MissionTurnRequest } from "../runner/types.ts";

const APP = "https://gev.example.com";

function rig() {
  const clock = { t: 0 };
  const holds = new TabHolds({ now: () => clock.t });
  const panes: Array<Record<string, unknown> & { pane_id: string }> = [{ pane_id: "p-1", app: APP, url: `${APP}/`, source: "mission_task" }];
  const calls: string[] = [];
  let n = 0;
  const base = {
    list: (_a?: string) => panes.map((p) => ({ ...p })),
    snapshot: async (id: string) => (calls.push(`snap ${id}`), { text: "t", url: "u" }),
    act: async (id: string, agent: string) => (calls.push(`act ${id} ${agent}`), { ok: true }),
    open: async (p: Record<string, unknown>) => {
      const pane_id = `p-own-${++n}`;
      calls.push(`open ${String(p.url)} ${String(p.agentId)}`);
      panes.push({ pane_id, app: APP, url: String(p.url), source: "agent" });
      return { pane: { pane_id } };
    },
  };
  const scoped = scopePanesToMission(base, { missionOfAgent: (a) => (a === "m1" ? "m-a" : undefined), isExtId: (id) => id.startsWith("x-"), holds });
  return { scoped, holds, calls };
}

const opens = (calls: string[]) => calls.filter((c) => c.startsWith("open"));
const rejects = async (p: Promise<unknown>): Promise<Error & { code?: string; own_pane_id?: string }> => {
  try {
    await p;
  } catch (e) {
    return e as never;
  }
  throw new Error("expected a rejection");
};

// ---------------------------------------------------------------- finding 1: the explore run is bound to its agent
function exploreRig() {
  const holds = new TabHolds();
  const app = "God's Eye View";
  const row: ExplorePaneRow = { pane_id: "p-1", app: APP, title: app, owner_opened: true, in_canvas: true };
  const session: ExploreSessionPort = {
    panes: () => [row],
    async start(p) {
      return { session_id: "s1", pane_id: p.pane_id, app, ends_at: new Date(Date.now() + 60_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active: true, steps: 0 }),
    async finish() {
      return { saved: [], steps: 0, refused: 0 };
    },
  };
  return { holds, session };
}

test("the minion's explore chat passes its agent: that agent may act in the pane the exploring run holds", async () => {
  const { holds, session } = exploreRig();
  let during: { holder?: string; agentAllowed?: boolean } = {};
  const chat = createExploreChat({
    session,
    holds,
    setTimer: () => () => undefined,
    maxRounds: 1,
    turn: async () => {
      during = { holder: holds.holderOf("p-1")?.kind, agentAllowed: holds.freeFor("p-1", holds.sessionOfAgent("overlord", undefined)) };
      return { text: "mapped", stop_reason: "end" };
    },
  });
  await chat({ text: "explore this app for 3 minutes", session_id: "chat-9", agent: "overlord" });
  assert.equal(during.holder, "explore");
  assert.equal(during.agentAllowed, true);
});

// ---------------------------------------------------------------- finding 2: a read opens no tab
test("pane_snapshot of another session's tab is refused with no tab opened; the own tab opens on the first act", async () => {
  const r = rig();
  await r.scoped.act("p-1", "m1", { kind: "click" });
  assert.equal(r.holds.holderOf("p-1")?.id, "m-a");

  const read = await rejects(r.scoped.snapshot("p-1", "assistant"));
  assert.equal(read.code, "E_FORBIDDEN");
  assert.deepEqual(opens(r.calls), [], "a read opens no tab");
  assert.equal(read.own_pane_id, undefined);
  assert.ok(!r.calls.includes("snap p-1"), "the read never reached the tab");

  const act = await rejects(r.scoped.act("p-1", "assistant", { kind: "click" }));
  assert.equal(act.code, "E_FORBIDDEN");
  assert.equal(act.own_pane_id, "p-own-1");
  assert.equal(opens(r.calls).length, 1, "the own tab opens on the act");

  const again = await rejects(r.scoped.snapshot("p-1", "assistant"));
  assert.equal(again.code, "E_FORBIDDEN");
  assert.match(again.message, /Use pane p-own-1/, "the refused read names the session's own tab");
  assert.equal(opens(r.calls).length, 1, "still one tab");
});

test("a snapshot of a free pane claims nothing", async () => {
  const r = rig();
  await r.scoped.snapshot("p-1", "assistant");
  assert.ok(r.calls.includes("snap p-1"));
  assert.equal(r.holds.holderOf("p-1"), undefined);
});

// ---------------------------------------------------------------- finding 3: the mission holds its tab to the end
const origin = "http://127.0.0.1:42003";
const task = (task_id: string, mission_id: string) =>
  ({
    task_id,
    run_id: `run-${task_id}`,
    mission_id,
    app_id: "gev",
    app: { app_id: "gev", source: "web", origin, name: "God's Eye View" },
    body: JSON.stringify({ mission_id, app_origin: origin, instruction: "work on the map" }),
  }) as never;

function runnerRig(holds: TabHolds, agent: MissionAgentPort, cancelTurn: () => Promise<void> = async () => {}) {
  let n = 0;
  const host: AppHost = {
    // like paneAppHost (wire_services.ts): every open path takes the pane for the mission
    open: async (p) => {
      const pane_id = `p-${++n}`;
      holds.claim(pane_id, { kind: "mission", id: p.mission_id });
      return { pane_id };
    },
    close: async () => {},
    isOpen: () => true,
    hold: ({ pane_id, mission_id }) => holds.claim(pane_id, { kind: "mission", id: mission_id }).ok,
    release: ({ mission_id }) => void holds.releaseSession({ kind: "mission", id: mission_id }),
  };
  const mr = createMissionRunner({ host, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender: { send: async () => {} } });
  holds.setLiveness((s) => (s.kind === "mission" ? mr.missionLive(s.id) : undefined)); // as bindBrowserTabMission wires it
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async () => {} }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  return { r, mr };
}

const doneAgent = (turns: MissionTurnRequest[]): MissionAgentPort => ({ runTurn: async (req: MissionTurnRequest) => (turns.push(req), { stop_reason: "end", text: "done" }) });

test("the mission still holds its tab after a task finished, and is live", async () => {
  const holds = new TabHolds();
  const { r, mr } = runnerRig(holds, doneAgent([]));
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  assert.equal(holds.holderOf("p-1")?.id, "mis-1");
  assert.equal(mr.missionLive("mis-1"), true);
});

test("between two tasks nobody else can take the mission's tab, and both steps work in it", async () => {
  const holds = new TabHolds();
  const turns: MissionTurnRequest[] = [];
  const { r } = runnerRig(holds, doneAgent(turns));
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  assert.equal(holds.claim("p-1", { kind: "chat", id: "assistant" }).ok, false, "the gap: the chat cannot take the mission's tab");
  await r.assign(task("t2", "mis-1"));
  await r.idle();
  assert.deepEqual(turns.map((t) => t.pane_id), ["p-1", "p-1"]);
});

test("the stale time never frees a live mission's tab between its tasks", async () => {
  const clock = { t: 0 };
  const holds = new TabHolds({ now: () => clock.t });
  const { r } = runnerRig(holds, doneAgent([]));
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  clock.t += 5 * HOLD_STALE_MS;
  assert.equal(holds.holderOf("p-1")?.id, "mis-1");
  assert.equal(holds.holderOf("p-1")?.kind, "mission");
});

test("endMission frees the mission's tab", async () => {
  const holds = new TabHolds();
  const { r, mr } = runnerRig(holds, doneAgent([]));
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  await mr.endMission("mis-1");
  assert.equal(holds.holderOf("p-1"), undefined);
  assert.equal(mr.missionLive("mis-1"), false);
});

test("a stopped task frees the mission's tab and the mission is no longer live", async () => {
  const holds = new TabHolds();
  let started!: () => void;
  const begun = new Promise<void>((res) => (started = res));
  let cancel!: () => void;
  const cancelled = new Promise<void>((res) => (cancel = res));
  const agent: MissionAgentPort = { runTurn: async () => (started(), await cancelled, { stop_reason: "cancelled" }) };
  const { r, mr } = runnerRig(holds, agent, async () => void cancel());
  await r.assign(task("t1", "mis-1"));
  await begun;
  assert.equal(holds.holderOf("p-1")?.id, "mis-1");
  assert.equal(mr.stopTask("t1"), true);
  cancel();
  await r.idle();
  assert.equal(holds.holderOf("p-1"), undefined);
  assert.equal(mr.missionLive("mis-1"), false);
});

// ---------------------------------------------------------------- item 4: two chat sessions of one agent are two sessions
test("two chat sessions of one agent are two sessions: the second is refused and gets its own tab", async () => {
  const r = rig();
  await r.scoped.act("p-1", "assistant", { kind: "click" }, { sessionId: "s1" });
  const h = r.holds.holderOf("p-1");
  assert.equal(h?.kind, "chat");
  assert.equal(h?.id, "assistant#s1");
  assert.equal(h?.label, "chat with assistant");

  // a call naming no chat session (pane_snapshot, an older tool path) is the agent's own chat: not refused
  await r.scoped.snapshot("p-1", "assistant");
  await r.scoped.act("p-1", "assistant", { kind: "click" });
  assert.deepEqual(opens(r.calls), []);

  const second = await rejects(r.scoped.act("p-1", "assistant", { kind: "click" }, { sessionId: "s2" }));
  assert.equal(second.code, "E_FORBIDDEN");
  assert.equal(opens(r.calls).length, 1, "its own tab opened");
  assert.equal(second.own_pane_id, "p-own-1");
  assert.equal(r.holds.holderOf("p-1")?.id, "assistant#s1", "the first chat keeps its tab");
});
