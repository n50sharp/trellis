// R122 (Kheira v1.0.6; CHANGELOG R122): when a mission's steps run, a step the agent worked out live is handed to the learning port
// to become a skill (only when the step was confirmed), and a step that used a skill tells the port whether it confirmed or failed
// (so its test result is kept, or the skill goes to repair). Each step result also keeps the seconds it took.
// Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import type { StepPort, StepSkillResult, StepSpec } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";

interface Calls {
  begin: Array<{ pane_id: string; step: number }>;
  end: Array<{ token: string; step: number; confirmed: boolean }>;
  used: Array<{ name: string; confirmed: boolean }>;
  order: string[];
}

function rig(o: { skill?: () => StepSkillResult; agentWorks?: (page: { lines: string[] }) => void; hooks?: boolean; learned?: string }) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const blobs: string[] = [];
  const calls: Calls = { begin: [], end: [], used: [], order: [] };
  const page = { lines: ['textbox "Place: Singapore"'] };
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async () => {
      calls.order.push("agent");
      o.agentWorks?.(page);
      return { stop_reason: "end", text: "Worked on the page." };
    },
  };
  const steps: StepPort = {
    ...(o.skill ? { runSkill: async () => (calls.order.push("skill"), o.skill!()) } : {}),
    look: async () => [...page.lines],
    ...(o.hooks === false
      ? {}
      : {
          learnBegin: async (p: { pane_id: string; step: StepSpec }) => {
            calls.order.push("begin");
            calls.begin.push({ pane_id: p.pane_id, step: p.step.n });
            return `tok-${p.step.n}`;
          },
          learnEnd: async (p: { token: string; step: StepSpec; confirmed: boolean }) => {
            calls.order.push("end");
            calls.end.push({ token: p.token, step: p.step.n, confirmed: p.confirmed });
            return p.confirmed && o.learned ? { skill: o.learned } : undefined;
          },
          skillResult: async (p: { name: string; confirmed: boolean }) => {
            calls.order.push("used");
            calls.used.push({ name: p.name, confirmed: p.confirmed });
          },
        }),
  };
  let clock = 1_000_000;
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
    watchClock: { now: () => (clock += 4000), sleep: async () => undefined },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (body: Record<string, unknown>): Promise<void> =>
    runner.assign({
      task_id: "t1",
      run_id: "run-t1",
      mission_id: "mis-1",
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin, name: "Map" },
      body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, ...body }),
    } as never);
  const results = (): Array<Record<string, unknown>> => (JSON.parse(blobs.at(-1)!) as { step_results: Array<Record<string, unknown>> }).step_results;
  return { calls, page, runner, assign, results, sent };
}

const liveStep = { step_no: 1, instruction: "Turn on Live Flights", goal: "Live Flights on", done_when: "the switch says ON", kind: "once", way_hint: "agent" };
const skillStep = { step_no: 1, instruction: "Go to Changi", goal: "Changi shows", done_when: "the map's place readout shows Changi", kind: "once", way_hint: { skill: "Go to [place]", inputs: { place: "Changi" } } };

test("a confirmed live step is handed to the learning port before and after the agent works, and the result names the skill it became", async () => {
  const r = rig({ agentWorks: (p) => (p.lines = ['switch "Live Flights: ON"']), learned: "Turn on Live Flights" });
  await r.assign({ instruction: "do the steps", steps_meta: [liveStep] });
  await r.runner.idle();
  assert.deepEqual(r.calls.order, ["begin", "agent", "end"], "recording starts before the agent works and ends after the check");
  assert.deepEqual(r.calls.begin, [{ pane_id: "pane-1", step: 1 }]);
  assert.deepEqual(r.calls.end, [{ token: "tok-1", step: 1, confirmed: true }]);
  const [s] = r.results();
  assert.equal(s!["way"], "agent");
  assert.equal(s!["confirmed"], true);
  assert.equal(s!["learned"], "Turn on Live Flights");
  assert.equal(typeof s!["secs"], "number");
  assert.ok((s!["secs"] as number) >= 0);
});

test("an unconfirmed live step is ended as not confirmed: nothing is saved", async () => {
  const r = rig({ learned: "should not appear" });
  await r.assign({ instruction: "do the steps", steps_meta: [liveStep] });
  await new Promise((res) => setTimeout(res, 150)); // the step is not confirmed: the task pauses and asks
  assert.deepEqual(r.calls.end, [{ token: "tok-1", step: 1, confirmed: false }]);
  assert.ok(r.sent.some((x) => x.kind === "task.progress" && /Retry/.test(String(x.payload["text"]))));
});

test("a step that used a skill and confirmed tells the port so (its test result is kept); the agent is not recorded", async () => {
  const r = rig({
    skill: () => {
      r.page.lines = ['text "Place readout: Changi Airport"'];
      return { status: "done", message: "Done." };
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [skillStep] });
  await r.runner.idle();
  assert.deepEqual(r.calls.order, ["skill", "used"]);
  assert.deepEqual(r.calls.used, [{ name: "Go to [place]", confirmed: true }]);
  assert.equal(r.calls.begin.length, 0);
  const [s] = r.results();
  assert.equal(s!["way"], "skill");
  assert.equal(s!["skill"], "Go to [place]");
});

test("a skill that failed is told as not confirmed (it goes to repair), then the agent does the step and it is recorded", async () => {
  const r = rig({ skill: () => ({ status: "needs_agent", message: "the page changed" }), agentWorks: (p) => (p.lines = ['text "Place readout: Changi Airport"']), learned: "Go to [place]" });
  await r.assign({ instruction: "do the steps", steps_meta: [skillStep] });
  await r.runner.idle();
  assert.deepEqual(r.calls.order, ["skill", "used", "begin", "agent", "end"]);
  assert.deepEqual(r.calls.used, [{ name: "Go to [place]", confirmed: false }]);
  const [s] = r.results();
  assert.equal(s!["way"], "agent");
  assert.deepEqual(s!["tried"], ["skill", "agent"]);
  assert.equal(s!["confirmed"], true);
});

test("a port without the learning hooks runs as before", async () => {
  const r = rig({ hooks: false, agentWorks: (p) => (p.lines = ['switch "Live Flights: ON"']) });
  await r.assign({ instruction: "do the steps", steps_meta: [liveStep] });
  await r.runner.idle();
  const [s] = r.results();
  assert.equal(s!["confirmed"], true);
  assert.equal(s!["learned"], undefined);
});
