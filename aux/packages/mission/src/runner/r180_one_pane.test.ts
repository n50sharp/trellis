// R180 (3): the pane is chosen once, when the mission first opens its app on the machine, and kept for the whole mission: no switch to a
// tab attached later (R127's switch put a mission's steps on two panes, one of them hidden). Step text and the agent's default pane name
// that one pane. R180 (5): the mission's hold on its pane ends when its work here ends, stops or fails, or the mission ends.
// Real mission runner on the real TaskRunner; host, agent and sender are fakes at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import type { AppHost, MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://127.0.0.1:42003";

function task(task_id: string, mission_id: string) {
  return {
    task_id,
    run_id: `run-${task_id}`,
    mission_id,
    app_id: "gev",
    app: { app_id: "gev", source: "web", origin, name: "God's Eye View" },
    body: JSON.stringify({ mission_id, app_origin: origin, instruction: "work on the map" }),
  } as never;
}

function rig(host: AppHost, agent: MissionAgentPort) {
  const mr = createMissionRunner({ host, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender: { send: async () => {} } });
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async (kind, payload) => void sent.push({ kind, payload }) }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  return { mr, r, sent };
}

test("the mission keeps the pane it chose at its start for every step, even when the owner attaches a tab of the app meanwhile", async () => {
  let attached: string | undefined;
  const opened: string[] = [];
  const turns: MissionTurnRequest[] = [];
  const host: AppHost = {
    open: async () => {
      const id = attached ?? "p-first";
      opened.push(id);
      return attached ? { pane_id: id, attached: true } : { pane_id: id };
    },
    close: async () => {},
    isOpen: () => true,
    attachedTab: (url) => (new URL(url).origin === origin ? attached : undefined),
    hold: () => true,
  };
  const { r } = rig(host, { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: "done" }) });
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  attached = "x-128650724-b85548"; // the owner attaches the app's tab in Edge mid-mission
  await r.assign(task("t2", "mis-1"));
  await r.idle();
  await r.assign(task("t3", "mis-1"));
  await r.idle();
  assert.deepEqual(opened, ["p-first"], "the pane was chosen once, at the mission's start");
  assert.deepEqual(turns.map((t) => t.pane_id), ["p-first", "p-first", "p-first"], "every step works in that one pane (the agent's default pane)");
  for (const t of turns) assert.match(t.text, /pane p-first\b/, "the step text names that pane");
  for (const t of turns) assert.doesNotMatch(t.text, /x-128650724-b85548/, "the later tab is not offered to the mission");
});

test("a pane another live session took (the mission's hold went stale) is given up: the step opens its own", async () => {
  let free = true;
  let n = 0;
  const turns: MissionTurnRequest[] = [];
  const host: AppHost = { open: async () => ({ pane_id: `p-${++n}` }), close: async () => {}, isOpen: () => true, hold: () => free };
  const { r } = rig(host, { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: "done" }) });
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  free = false;
  await r.assign(task("t2", "mis-1"));
  await r.idle();
  assert.deepEqual(turns.map((t) => t.pane_id), ["p-1", "p-2"]);
});

test("the mission's tabs are freed when its work here ends, fails or is stopped, and when the mission ends", async () => {
  const released: string[] = [];
  let outcome: "end" | "error" = "end";
  const host: AppHost = { open: async () => ({ pane_id: "p-1" }), close: async () => {}, isOpen: () => true, hold: () => true, release: ({ mission_id }) => void released.push(mission_id) };
  const { mr, r, sent } = rig(host, { runTurn: async () => ({ stop_reason: outcome, text: "done" }) });
  await r.assign(task("t1", "mis-1"));
  await r.idle();
  assert.ok(sent.some((s) => s.kind === "task.result"));
  assert.deepEqual(released, ["mis-1"], "done: freed");
  assert.equal(mr.missionLive("mis-1"), undefined, "no task of it here: its hold is no longer kept live");
  outcome = "error";
  await r.assign(task("t2", "mis-2"));
  await r.idle();
  assert.ok(sent.some((s) => s.kind === "task.blocked"));
  assert.deepEqual(released, ["mis-1", "mis-2"], "failed: freed");
  await mr.endMission("mis-3");
  assert.deepEqual(released, ["mis-1", "mis-2", "mis-3"], "ended: freed");
  assert.equal(mr.missionLive("mis-3"), false);
});

test("a stopped step frees the mission's tab", async () => {
  const released: string[] = [];
  let started!: () => void;
  const begun = new Promise<void>((res) => (started = res));
  let cancel!: () => void;
  const cancelled = new Promise<void>((res) => (cancel = res));
  const host: AppHost = { open: async () => ({ pane_id: "p-1" }), close: async () => {}, isOpen: () => true, hold: () => true, release: ({ mission_id }) => void released.push(mission_id) };
  const agent: MissionAgentPort = { runTurn: async () => (started(), await cancelled, { stop_reason: "cancelled" }) };
  const mr = createMissionRunner({ host, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender: { send: async () => {} } });
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async () => {} }),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => void cancel() }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  await r.assign(task("t1", "mis-1"));
  await begun;
  assert.equal(mr.missionLive("mis-1"), true, "live while its step runs");
  assert.equal(mr.stopTask("t1"), true);
  cancel();
  await r.idle();
  assert.deepEqual(released, ["mis-1"]);
});
