// Review t99bb8177 re-check of v1.0.14 (ChiefEngineer). Each test asserts the CORRECT behaviour, so it fails while a bug is there.
// (1) no new false refusal of a real success: a turn-on step whose switch says [on] / ON with a side note holding a negation word;
// (2) the before-page after the owner's Retry; (3) R161: a literal identity value given under another identity key is kept.
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";

import { LIVE, SEARCH } from "../learn/r158_changi.test-util.ts";
import { readsEarlierAnswer } from "../plan/command_step.ts";
import { createMissionRunner } from "./run.ts";
import { lenientVerdict } from "./step_check.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const said = "I did the step. Step done: yes";
const liveStep = { instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when };

test("recheck A: switch [on] with a status note 'not limited' is a real ON, accepted", () => {
  const page = ['switch "Live Flights" [on]', 'status "Live Flights: ON (live feed, not limited)"'];
  const v = lenientVerdict({ step: liveStep, page, said, readable: true });
  assert.equal(v.accept, true, `refused: ${v.failure ?? v.evidence}`);
});

test("recheck B: 'ON, no error' (singular) is accepted like 'ON, no errors'", () => {
  const v = lenientVerdict({ step: liveStep, page: ['status "Live Flights: ON, no error"'], said, readable: true });
  assert.equal(v.accept, true, `refused: ${v.failure ?? v.evidence}`);
});

test("recheck C: FALLBACK with a count and a reason '(no live feed)' is accepted like plain FALLBACK with a count", () => {
  const v = lenientVerdict({ step: liveStep, page: ['switch "Live Flights: FALLBACK (no live feed)"', 'text "69 aircraft"'], said, readable: true });
  assert.equal(v.accept, true, `refused: ${v.failure ?? v.evidence}`);
});

test("recheck D: readsEarlierAnswer: a literal icao24 is enough when the skill also takes callsign (commandArgs namedOne)", () => {
  assert.equal(readsEarlierAnswer({ icao24: "7c6b2d" }, ["icao24", "callsign"]), false);
});

// (2) the owner's Retry: the page before the step, not the page the refused try left
test("recheck E: after the owner's Retry, a map already moved during the refused tries is not called 'unmoved'", async () => {
  const london = ['textbox "Search"', 'text "51.50N 0.12W"'];
  const moved = ['textbox "Search"', 'text "1.35N 103.99E"'];
  let page = [...london];
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      const n = turns.length;
      if (n === 1) return { stop_reason: "end", text: "Typed it. Step done: yes" };
      if (n === 2) page = [...moved];
      // tries 1 and 2 of step 2: the map moved but the agent was unsure; the owner's Retry: the agent says done
      return { stop_reason: "end", text: n <= 3 ? "Not sure it is the airport. Step done: no" : "The map is on the airport. Step done: yes" };
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => [...page] },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const origin = "http://127.0.0.1:42003";
  const typeStep = { step_no: 1, instruction: "Type a place into the search box", goal: "the search box has text", done_when: 'the "Search" textbox shows', kind: "once", way_hint: "agent" };
  const searchStep = { step_no: 2, instruction: SEARCH.instruction, goal: SEARCH.goal, done_when: SEARCH.done_when, kind: "once", way_hint: "agent" };
  await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "Map" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps: [typeStep.instruction, searchStep.instruction], steps_meta: [typeStep, searchStep] }) } as never);
  const lines = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const until = async (f: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(f(), `${what}\n${lines().join("\n")}`);
  };
  await until(() => lines().some((l) => /^Step 1 of 2 confirmed/.test(l)), "step 1 confirmed");
  await until(() => lines().filter((l) => /^I stopped at step 2 of 2/.test(l)).length === 1, "the owner's question for step 2");
  await mr.steer({ task_id: "t1", text: "retry", by: "owner" });
  await until(() => turns.length === 4 && (lines().some((l) => /^Step 2 of 2 confirmed/.test(l)) || lines().filter((l) => /^I stopped at step 2 of 2/.test(l)).length === 2), "the retry ended");
  const ok = lines().some((l) => /^Step 2 of 2 confirmed/.test(l));
  if (!ok) await mr.steer({ task_id: "t1", text: "stop", by: "owner" });
  await runner.idle();
  assert.ok(ok, `the retry's done map move (51.50N 0.12W before the step, 1.35N 103.99E now) was refused:\n${lines().join("\n")}`);
});
