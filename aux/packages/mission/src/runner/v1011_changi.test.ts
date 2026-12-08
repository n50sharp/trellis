// v1.0.11 Changi acceptance (mission m-01M95QAPP52DPD32C9XE7SZW7V, Kheira v1.0.10): step 2 "run the Aircraft in area command ... and pick
// one ... Post the result in chat" carried way_hint command:Aircraft in area, but its chat words made it a chat-only step, so the command
// was skipped and an agent turn sat silent for 10 minutes; the cap line then said "after 50 minutes" (the whole task's limit).
// Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import type { StepPort, StepSpec } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://app.test:4173";
type Sent = { kind: string; payload: Record<string, unknown> };

function rig(o: {
  agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>;
  steps: StepPort;
  clock?: { now: number };
  idleMs?: number;
  beatMs?: number;
}) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const cancels: string[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: o.steps,
    pauseWaitMs: 30,
    ...(o.clock ? { watchClock: { now: () => o.clock!.now, sleep: async (ms: number) => void (o.clock!.now += ms) } } : {}),
    ...(o.idleMs !== undefined ? { stepIdleMs: o.idleMs } : {}),
    ...(o.beatMs !== undefined ? { stepHeartbeatMs: o.beatMs } : {}),
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async (_a, s) => void cancels.push(s) }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const run = async (steps_meta: unknown[]): Promise<void> => {
    await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "Map" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps: steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta }) } as never);
    await runner.idle();
  };
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const blocked = (): Record<string, unknown> | undefined => sent.find((s) => s.kind === "task.blocked")?.payload;
  return { sent, turns, cancels, run, progress, blocked };
}

const combined = {
  instruction: "In the Map app, run the Aircraft in area command for Singapore Changi Airport and pick one aircraft that is airborne and climbing. Post the result in chat, including the feed source, the observed time and the total count.",
  goal: "one departing aircraft is chosen and posted",
  done_when: "The chat shows the chosen aircraft's callsign, the feed source, the time and the count",
  kind: "once",
  way_hint: { skill: "command:Aircraft in area", inputs: { "area.place": "Singapore Changi Airport", pick: "on_ground=false; vertical_rate_mps>0; lowest altitude_m" } },
};

test("a step that runs a command AND posts in the chat runs the command (no agent turn) and is confirmed by its answer", async () => {
  const directs: StepSpec[] = [];
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "should not run" }),
    steps: {
      look: async () => ['page "Map"'],
      direct: async (p) => (directs.push(p.step), { status: "done", message: "x", confirmed: '"Aircraft in area" answered: TGW684 position 1.4079, 104.0178, altitude 853 m, climbing' }),
    },
  });
  const t0 = Date.now();
  await r.run([combined]);
  assert.equal(directs.length, 1, "the command ran");
  assert.equal(directs[0]!.command?.name, "Aircraft in area");
  assert.equal(r.turns.length, 0, "no agent turn");
  assert.ok(Date.now() - t0 < 2000);
  assert.ok(r.progress().some((l) => /^Step 1 of 1 confirmed \(direct\): .*TGW684/.test(l)), r.progress().join("\n"));
});

test("a step that only posts in the chat (no command, no skill) still goes to the agent's reply", async () => {
  let directs = 0;
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "TGW684 left Changi and climbed to 3962 m over ten minutes. Step done: yes" }),
    steps: { look: async () => [], direct: async () => (directs++, { status: "failed", message: "no" }) },
  });
  await r.run([{ instruction: "Post the result in the chat: the callsign and a track summary.", done_when: "the chat shows the result", kind: "once", way_hint: "direct" }]);
  assert.equal(directs, 0);
  assert.equal(r.turns.length, 1);
  assert.ok(r.progress().some((l) => /confirmed \(agent\): the agent posted it in the chat/.test(l)));
});

test("a step's agent turn that hangs posts chat lines while it works, is cut off when idle, and the owner is asked in bounded time", async () => {
  const r = rig({
    idleMs: 120,
    beatMs: 40,
    agent: async (_req, io) => {
      await io.step({ summary: "Step 1: Looking at the map", tools: ["pane_snapshot"] });
      return new Promise<MissionTurnOutcome>(() => undefined); // never comes back
    },
    steps: { look: async () => ['button "Off LIVE FLIGHTS"'] },
  });
  const t0 = Date.now();
  await r.run([{ instruction: "Select the chosen aircraft on the map", done_when: 'the "Selected aircraft" panel shows', kind: "once", way_hint: "agent" }]);
  const took = Date.now() - t0;
  assert.ok(took < 5000, `bounded: ${took} ms`);
  const lines = r.progress();
  assert.ok(lines.some((l) => /^Step 1 of 1: still working on it \(0:00 so far; last: Looking at the map \(?/.test(l) || /^Step 1 of 1: still working on it .*last: Looking at the map/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /^Step 1 of 1: the agent did nothing for 0:00, so I stopped its turn\./.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /trying a different way once/.test(l)), "the one extra try");
  assert.ok(lines.some((l) => /^I stopped at step 1 of 1/.test(l)), "then the owner's one question");
  assert.equal(r.turns.length, 2);
  assert.equal(r.cancels.length, 2, "each idle turn was cancelled");
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
  assert.match(String(r.blocked()?.["detail"]), /did nothing/);
});

test("a cap on a planned step says that step's own minutes, not the task's whole limit", async () => {
  const clock = { now: 1_000_000 };
  const steps = [1, 2, 3, 4, 5].map((n) => ({ instruction: `Do part ${n} on the map`, done_when: `"Part ${n}" shows`, kind: "once", way_hint: "agent" }));
  const page: string[] = [];
  const r = rig({
    clock,
    agent: async (_req, _io, n) => {
      if (n === 1) {
        page.push('heading "Part 1"');
        return { stop_reason: "end", text: "done" };
      }
      clock.now += 10 * 60_000; // the agent's step limit: 10 minutes on step 2
      return { stop_reason: "wall_cap", detail: "wall time cap (600s) reached" };
    },
    steps: { look: async () => [...page] },
  });
  await r.run(steps);
  const b = r.blocked()!;
  assert.equal(b["block_reason"], "wall_cap");
  assert.equal(b["detail"], "Ran out of time on step 2 of 5 (Do part 2 on the map) after 10 minutes");
  assert.equal(b["step"], 2);
});
