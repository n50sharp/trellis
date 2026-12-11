// R148a (Cheng, 7 Dec 2026): "i still don't see the verbose i wanted from the agent on the step he is taking and the outcome. I need to
// see the result in the chat." For every planned step the mission chat shows each action the agent or skill takes, in plain words, with
// its outcome, and the step's result (the data it got), not only "Step n of m" / "confirmed". Real mission runner on the real TaskRunner,
// its task.progress lines fed to the real MissionChat projection; fakes only for the host, the agent and the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { Alerts, memoryNotifications } from "../chat/alerts.ts";
import { MissionChat } from "../chat/api.ts";
import { createMissionRunner } from "./run.ts";
import { actionWords, outcomeWords } from "./progress.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown> };

async function runAndProject(o: { agent: (req: MissionTurnRequest, io: TurnIO) => Promise<MissionTurnOutcome>; steps: StepPort; steps_meta: unknown[] }) {
  const sent: Sent[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: (req, io) => o.agent(req, io) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: o.steps,
    pauseWaitMs: 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "God's Eye View" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps: o.steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta: o.steps_meta }) } as never);
  await runner.idle();
  // the overlord's chat projection of the same lines (ledger task_progress events)
  let n = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map(() => ({ event_id: `L${++n}`, seq: 1000 + n, hash: "h" })),
    fleet: { send: async () => undefined },
    tasks: { get: () => ({ task_id: "t1", mission_id: "mis-1", assignee: "minion:n-eff", state: "running" }), list: () => [], create: async () => ({ task: { task_id: "x" } }) },
    approvals: { decide: async () => undefined },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
  });
  let seq = 0;
  for (const s of sent) if (s.kind === "task.progress") await chat.apply({ seq: ++seq, event_id: `e${seq}`, kind: "task_progress", payload: s.payload });
  return { sent, chat: chat.list("mis-1").map((m) => m.text) };
}

const STEP3 = { instruction: "In the DATA LAYERS part of the DATA LIBRARY panel, switch the Live Flights layer ON", done_when: "the Live Flights layer is ON", kind: "once", way_hint: "agent" };
const STEP4 = { instruction: "Read the aircraft markers around WSSS and pick out the departures, and post the list plus the count in the chat.", done_when: "the list of departures and their count is posted in the chat", kind: "once", way_hint: "agent" };

test("R148a: the mission chat shows each action of a step, its outcome, and the step's result data", async () => {
  const page = ['page "God\'s Eye View"', 'switch "Live Flights: OFF"'];
  const { chat } = await runAndProject({
    steps_meta: [STEP3, STEP4],
    steps: { look: async () => [...page] },
    agent: async (req, io) => {
      if (/Do ONLY this step now: [^\n]*Live Flights/.test(req.text ?? "")) { // R205-A: the step being done (the brief lists every step)
        // as the node's agent port reports a tool call (wire_turns.ts missionAgentPort): what it did and what came of it
        await io.step({ tools: ["pane_act"], summary: 'step 4 click: click "Live Flights" (result ok)\n\n<untrusted source="pane">switch "Live Flights: ON" ...</untrusted>', action: actionWords("pane_act", { kind: "click", text: "Live Flights", pane_id: "pane-1" }), outcome: 'ok: click "Live Flights" (result ok)', ok: true });
        page[1] = 'switch "Live Flights: ON"';
        return { stop_reason: "end", text: "Live Flights is ON (live feed, not limited). Step done: yes" };
      }
      await io.step({ tools: ["pane_snapshot"], summary: 'page "God\'s Eye View" ... 412 lines', action: actionWords("pane_snapshot", {}), outcome: outcomeWords("pane_snapshot", true, "page ..."), ok: true });
      return { stop_reason: "end", text: "3 departures from WSSS: SQ321 (Singapore Airlines) 1,850 m heading 050; TR12 2,400 m heading 340; 3K685 900 m heading 020. Count: 3.\nStep done: yes" };
    },
  });
  const all = chat.join("\n");
  assert.ok(chat.some((l) => l === 'Step 1 of 2 · clicked "Live Flights" -> ok: click "Live Flights" (result ok)'), all);
  assert.ok(chat.some((l) => /^Step 1 of 2 · result: Live Flights is ON \(live feed, not limited\)\.$/.test(l)), all);
  assert.ok(chat.some((l) => /^Step 1 of 2 confirmed \(agent\): .*Live Flights: ON/.test(l)), all);
  assert.ok(chat.some((l) => l === "Step 2 of 2 · read the page -> ok"), all);
  assert.ok(chat.some((l) => /^Step 2 of 2 · result: 3 departures from WSSS: SQ321 \(Singapore Airlines\) 1,850 m heading 050; .*Count: 3\.$/.test(l)), all);
  // readable: no pane dump, no untrusted wrapper, no "Step done" line, no JSON
  assert.ok(!/untrusted|Step done|[{}]/.test(all), all);
});

test("R148a: a skill's run shows in the chat with its inputs and what it saw", async () => {
  const { chat } = await runAndProject({
    steps_meta: [{ instruction: "Search for Changi in the app's place search", done_when: "the map shows Singapore Changi Airport", kind: "once", way_hint: { skill: "go to place", inputs: { place: "Singapore Changi Airport", zoom: "12" } } }],
    steps: {
      look: async () => ['text "Singapore Changi Airport"'],
      runSkill: async () => ({ status: "done", message: "replayed 3 steps", confirmed: 'text "Singapore Changi Airport" at lat 1.3500 lon 103.9900' }),
    },
    agent: async () => ({ stop_reason: "end", text: "should not run" }),
  });
  const all = chat.join("\n");
  assert.ok(chat.some((l) => l === 'Step 1 of 1 · ran the skill "go to place" with place="Singapore Changi Airport", zoom="12" -> done: text "Singapore Changi Airport" at lat 1.3500 lon 103.9900'), all);
  assert.ok(chat.some((l) => /^Step 1 of 1 confirmed \(skill\)/.test(l)), all);
});

test("R148a: plain words for actions and outcomes; a failed action says why; long text is capped", () => {
  assert.equal(actionWords("pane_act", { kind: "type", text: "Changi", ref: "e12", submit: true }), 'typed "Changi" into e12 and submitted');
  assert.equal(actionWords("pane_act", { kind: "click", ref: "e121", intent: "open the DATA LIBRARY panel" }), "open the DATA LIBRARY panel (clicked e121)");
  assert.equal(actionWords("app_op", { app: origin, op: "Aircraft in area", args: { "area.place": "Singapore Changi Airport", radius_km: 20 } }), 'ran the app command "Aircraft in area" with area.place="Singapore Changi Airport", radius_km=20');
  assert.equal(outcomeWords("pane_act", false, "step 7 click: click e9\nerror E_NOT_FOUND: no element e9"), "failed: error E_NOT_FOUND: no element e9");
  assert.equal(outcomeWords("pane_act", true, "step 8 click: click e3 (result ok)\n\nnothing happened: the page of p1 looks the same as before this click\n...page..."), "nothing happened: the page of p1 looks the same as before this click");
  assert.equal(outcomeWords("pane_snapshot", true, "x".repeat(5000)), "ok");
  assert.ok(outcomeWords("app_op", true, "y".repeat(5000)).length <= 145);
});
