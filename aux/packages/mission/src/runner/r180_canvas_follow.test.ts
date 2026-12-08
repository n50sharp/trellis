// R180 item 1 (Kheira v1.0.20; CHANGELOG R180): the v1.0.19 Changi run on Ryzen acted 81 times in the owner's Ryzen Chrome tab while
// the canvas beside the chat showed an old saved choice. Now the runner says which pane a step works on: onPaneUse when the step
// starts on its pane, and every chat line of the run carries acting_pane (the pane the step's agent last acted on), so the main
// machine can put that pane on the mission's canvas even when the step ran on another machine.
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
    body: JSON.stringify({ mission_id, mission_name: "Changi", app_origin: origin, instruction: "work on the map" }),
  } as never;
}

test("R180: a step says the pane it starts on (onPaneUse) and its chat lines name the pane its agent acts on", async () => {
  const events: string[] = [];
  const uses: Array<{ mission_id: string; pane_id: string }> = [];
  const sent: Array<Record<string, unknown>> = [];
  let noted: string | undefined;
  const agent: MissionAgentPort = {
    runTurn: async (req: MissionTurnRequest, io) => {
      events.push("turn");
      await io.step({ summary: "looked at the map", action: "read the page", outcome: "ok", ok: true });
      // the agent acts in another pane (it opened one itself): the node tells the runner, which answers the agent's mission
      noted = mr.notePaneUse(req.agent, "p-other");
      await io.step({ summary: "clicked", action: "clicked Live Flights", outcome: "ok", ok: true });
      return { stop_reason: "end", text: "done" };
    },
  };
  const host: AppHost = { open: async () => ({ pane_id: "x-225253689-cc5072", attached: true }), close: async () => {} };
  const mr = createMissionRunner({
    host,
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender: { send: async (kind: string, p: Record<string, unknown>) => { if (kind === "task.progress") sent.push(p); return {}; } } as never,
    onPaneUse: (e) => {
      events.push("use");
      uses.push(e);
    },
  });
  const r = new minion.TaskRunner({
    sender: mr.sender({ send: async () => ({}) } as never),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "x" }), cancelTurn: async () => {} }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => {},
  });
  mr.install(r);
  await r.assign(task("t1", "mis-1"));
  await r.idle();

  assert.deepEqual(uses[0], { mission_id: "mis-1", pane_id: "x-225253689-cc5072" }, "the step's own pane, said when the step starts");
  assert.equal(events.indexOf("use") < events.indexOf("turn"), true, "said before the agent's first turn");
  assert.equal(noted, "mis-1", "the agent's pane use is matched to its running mission");
  const lines = sent.filter((p) => typeof p["text"] === "string" && p["mission_id"] === "mis-1");
  assert.ok(lines.length >= 2, "the run posted chat lines");
  assert.equal(lines[0]!["acting_pane"], "x-225253689-cc5072", "a line names the pane the step works on");
  assert.equal(lines.at(-1)!["acting_pane"], "p-other", "after the agent acted elsewhere, its lines name that pane");
  assert.equal(mr.notePaneUse("nobody", "p-x"), undefined, "an agent with no running mission step matches nothing");
});
