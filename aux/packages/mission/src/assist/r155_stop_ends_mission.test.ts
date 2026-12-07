// R155 (Changi run on effibit01, 7 Dec 2026): "Stop" typed in the mission's Agent Chat (Talk to the machine, or to the Mission agent) was handed to the
// agent's model, which answered "Stopped - nothing was changed on screen" while the mission kept running until it was archived. A bare Stop in a
// mission's chat now ends the mission in code (stopMission), on the main machine and on a minion, and says what happened.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAssist as createAssistReal } from "./assist.ts";

const createAssist = (d: Parameters<typeof createAssistReal>[0]) =>
  createAssistReal({ agentName: () => "", stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "r155-assist-")), ...d });

const MACHINES = [
  { node: "n_eff", name: "effibit01 (Windows)", online: true },
  { node: "n-local", name: "main machine", online: true },
];
const NO_WORK = { take: async () => ({ task_id: "t", moved_to_running: false }), stop: async () => 0, status: () => "" };

function fixture(stop: (mission: string, by: string) => Promise<string | null>) {
  const turns: string[] = [];
  const stops: Array<[string, string]> = [];
  const assist = createAssist({
    runTurn: async (p: string) => (turns.push(p), JSON.stringify({ say: "Stopped - nothing was changed on screen.", patch: null })),
    machines: () => MACHINES,
    machineTurn: async (_node: string, text: string) => (turns.push(text), "Stopped - nothing was changed on screen."),
    work: NO_WORK as never,
    missionBrief: () => "brief",
    stopMission: async (mission: string, by: string) => (stops.push([mission, by]), stop(mission, by)),
  } as never);
  return { assist, turns, stops };
}

test("R155: Stop to a minion in a mission's chat ends the mission and the machine's agent is not asked", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop", to: "machine:n_eff", by: "human:cheng" });
  assert.deepEqual(f.stops, [["m1", "human:cheng"]]);
  assert.match(r.say, /stopped the mission/i);
  assert.doesNotMatch(r.say, /nothing was changed on screen/i);
  assert.deepEqual(f.turns, [], "no model turn ran");
});

test("R155: Stop to the main machine (n-local, Ryzen) ends the mission", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "stop", to: "machine:n-local", by: "human:cheng" });
  assert.equal(f.stops.length, 1);
  assert.match(r.say, /stopped the mission/i);
  assert.deepEqual(f.turns, []);
});

test("R155: Stop to the Mission agent ends the mission", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop.", to: "mission", by: "human:cheng" });
  assert.equal(f.stops.length, 1);
  assert.match(r.say, /stopped the mission/i);
  assert.deepEqual(f.turns, []);
});

test("R155: Stop in the chat helper's own chat (no `to`) of a running mission ends it too", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop", by: "human:cheng" });
  assert.equal(f.stops.length, 1);
  assert.match(r.say, /stopped the mission/i);
});

test("R155: a mission with nothing to stop (not running or blocked) leaves Stop to the agent as before; other words never stop it", async () => {
  const f = fixture(async () => null);
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop", to: "machine:n_eff", by: "human:cheng" });
  assert.equal(f.stops.length, 1, "asked once");
  assert.match(r.say, /nothing was changed on screen/i, "the agent answered");
  const g = fixture(async () => "I stopped the mission on every machine.");
  await g.assist.ask({ screen: "operate", mission_id: "m1", text: "how is it going", to: "machine:n_eff", by: "human:cheng" });
  await g.assist.ask({ screen: "operate", mission_id: "m1", text: "stop clicking the layers panel and read it", to: "machine:n_eff", by: "human:cheng" });
  assert.equal(g.stops.length, 0);
});

test("R155: a Stop with no mission selected is never a mission stop", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  await f.assist.ask({ screen: "operate", text: "Stop", by: "human:cheng" }).catch(() => undefined);
  assert.equal(f.stops.length, 0);
});
