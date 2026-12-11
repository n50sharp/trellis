// R160 (Cheng 7 Dec 2026, verbatim): "The agent did not using the skill learn at all, confirmed by asking the agent. Need to add in standing
// rules to use skill." The step prompt the mission runner sends the agent lists the app's WORKING skills and says: use one that fits, else do
// the step yourself, and say which. Real mission runner on the real TaskRunner; fakes only for the host, the agent and the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { skillPromptLines, SKILLS_IN_PROMPT, type StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";

async function run(steps: StepPort, agent: (req: MissionTurnRequest, io: TurnIO) => Promise<MissionTurnOutcome>) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agentPort: MissionAgentPort = { runTurn: (req, io) => agent(req, io) };
  const mr = createMissionRunner({ stepPauseMs: 0, host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] }, agent: agentPort, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender, steps, pauseWaitMs: 30 });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const meta = [{ instruction: "Type show live flights over Singapore and submit", done_when: "Live Flights shows ON", kind: "once", way_hint: "agent" }];
  await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "God's Eye View" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps: meta.map((s) => s.instruction), steps_meta: meta }) } as never);
  await runner.idle();
  return sent;
}
const done = async (): Promise<MissionTurnOutcome> => ({ stop_reason: "end", text: "Live Flights is ON. Step done: yes" });
const page = async () => ['page "God\'s Eye View"', 'switch "Live Flights: ON"'];

test("R160: the step prompt lists the app's working skills (the port is asked for this app's origin) and the use-a-skill instruction", async () => {
  const asked: string[] = [];
  const prompts: string[] = [];
  await run(
    {
      look: page,
      appSkills: async (p) => (
        asked.push(p.app),
        [
          { name: "Show in gods eye view", goal: "The map shows the given place in view", inputs: ["area.place"], command: true },
          { name: "Turn on live flights over the map view", goal: "The Live Flights layer switch says ON" },
        ]
      ),
    },
    async (req) => (prompts.push(req.text ?? ""), done()),
  );
  assert.deepEqual(asked, [origin]);
  assert.equal(prompts.length, 1);
  const p = prompts[0]!;
  assert.match(p, /Learned skills of this app that work \(use skills before working the page\):/);
  assert.match(p, /  - "Show in gods eye view" \(app command\) \[needs: area\.place\]: The map shows the given place in view/);
  assert.match(p, /  - "Turn on live flights over the map view": The Live Flights layer switch says ON/);
  assert.match(p, /If a skill fits this step, use it .* If none fits, do the step yourself on the page\. Say in your answer which skill you used, or that none fit\./);
  // the skills come before the done-when line, inside the step prompt (R205-A: after the brief, whose step list has each step's done-when)
  assert.ok(p.indexOf("Learned skills of this app") < p.lastIndexOf("Done when:"), p);
  assert.ok(p.indexOf("Learned skills of this app") > p.indexOf("Do ONLY this step now"), p);
  assert.match(p, /Do ONLY this step now: Type show live flights over Singapore and submit/);
});

test("R160: an app with no working skill, a port that cannot say, or one that fails: the step still runs, with no skill lines", async () => {
  for (const steps of [{ look: page }, { look: page, appSkills: async () => [] }, { look: page, appSkills: async (): Promise<never> => { throw new Error("service down"); } }] as StepPort[]) {
    const prompts: string[] = [];
    const sent = await run(steps, async (req) => (prompts.push(req.text ?? ""), done()));
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0]!, /Learned skills of this app/);
    assert.ok(sent.some((s) => s.kind === "task.progress"), "the step ran to its end");
  }
});

test("R160: skillPromptLines caps the list, skips unnamed skills and flattens long goals", () => {
  const many = Array.from({ length: SKILLS_IN_PROMPT + 5 }, (_, i) => ({ name: `Skill ${i}`, goal: "x".repeat(300) }));
  const lines = skillPromptLines([{ name: "  ", goal: "no name" }, ...many]);
  assert.equal(lines.length, SKILLS_IN_PROMPT + 2, "a head line, the capped list, the instruction");
  assert.ok(lines[1]!.length < 190);
  assert.deepEqual(skillPromptLines(undefined), []);
  assert.deepEqual(skillPromptLines([]), []);
});
