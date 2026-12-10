// v1.1.1 D19 (R195, Cheng 10 Dec: "I should be able to say the mission is successful thru the chat agent and not always saying cannot
// confirm mission objectives which will not learn"). Design 05-v1.1.1-design.md D19, the runner side: while a step waits for the owner,
// "step 4 worked" confirms it (way: the owner), the step's live recording is ended confirmed (the skill is kept, wire_learn marks it
// working) and the planner journal hears a confirmed try; a step the owner skipped stays not done whatever is said later; "go to step 5"
// moves the run. The words: assist/mission_words.ts missionWordOf (shared with the chat) and runner/steps.ts replyOf.
// Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge (as r122_learn.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { replyOf, stepNamedIn, type StepPort, type StepSpec } from "./steps.ts";
import { missionWordOf, missionWordReply } from "../assist/mission_words.ts";
import type { MissionAgentPort } from "./types.ts";

const origin = "http://app.test:4173";
const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];

interface Calls {
  begin: string[];
  end: Array<{ token: string; step: number; confirmed: boolean }>;
  used: Array<{ name: string; confirmed: boolean }>;
  turns: string[];
}

/** Five steps "Turn on <Name>"; each is done when the page shows `switch "<Name>: ON"`. `broken` steps never show it. */
function rig(o: { broken: number[] }) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const blobs: string[] = [];
  const calls: Calls = { begin: [], end: [], used: [], turns: [] };
  const page = { lines: ['text "Panel"'] };
  let seq = 0;
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      const text = JSON.stringify(req);
      const k = NAMES.findIndex((n) => text.includes(`Turn on ${n}`));
      calls.turns.push(NAMES[k] ?? "?");
      if (k >= 0 && !o.broken.includes(k + 1)) page.lines.push(`switch "${NAMES[k]}: ON"`);
      return { stop_reason: "end", text: "Worked on the page." };
    },
  };
  const steps: StepPort = {
    look: async () => [...page.lines],
    learnBegin: async (p: { pane_id: string; step: StepSpec }) => {
      const t = `tok-${p.step.n}-${++seq}`;
      calls.begin.push(t);
      return t;
    },
    learnEnd: async (p: { token: string; step: StepSpec; confirmed: boolean }) => {
      calls.end.push({ token: p.token, step: p.step.n, confirmed: p.confirmed });
      return p.confirmed ? { skill: p.step.instruction } : undefined;
    },
    skillResult: async (p: { name: string; confirmed: boolean }) => void calls.used.push({ name: p.name, confirmed: p.confirmed }),
  };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    holdLearnForOwner: true, // R195: the live wiring (aux-node missions.ts) holds an unconfirmed step's recording until the owner answers
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const steps_meta = NAMES.map((n, i) => ({ step_no: i + 1, instruction: `Turn on ${n}`, goal: `${n} on`, done_when: `the ${n} switch says ON`, kind: "once", way_hint: "agent" }));
  const start = (): Promise<void> =>
    runner.assign({
      task_id: "t1",
      run_id: "run-t1",
      mission_id: "mis-1",
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin, name: "Panel" },
      body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps_meta }),
    } as never);
  const lines = (): string[] => sent.filter((x) => x.kind === "task.progress").map((x) => String(x.payload["text"]));
  /** Waits until the runner asks the owner about step n (the paused question). */
  const asked = async (n: number, times = 1): Promise<void> => {
    for (let i = 0; i < 400; i++) {
      if (lines().filter((l) => l.startsWith(`I stopped at step ${n} of 5`)).length >= times) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail(`step ${n} never asked: ${JSON.stringify(lines())}`);
  };
  const say = (text: string) => mr.steer({ task_id: "t1", text, by: "human:cheng" } as never);
  const results = (): Array<Record<string, unknown>> => (JSON.parse(blobs.at(-1)!) as { step_results: Array<Record<string, unknown>> }).step_results;
  const tries = (): Array<Record<string, unknown>> =>
    sent.filter((x) => x.kind === "task.progress" && x.payload["step_try"]).map((x) => x.payload["step_try"] as Record<string, unknown>);
  return { calls, runner, start, asked, say, results, tries, lines };
}

test("R195: the owner's words: mission done, step N worked / is done, go to step N (and never a sentence or a 'did not work')", () => {
  assert.equal(missionWordOf("the mission is done"), "done");
  assert.equal(missionWordOf("Mission successful!"), "done");
  assert.equal(missionWordOf("it worked"), "done");
  assert.equal(missionWordOf("step 4 worked"), "worked:4");
  assert.equal(missionWordOf("Step 4 is done."), "worked:4");
  assert.equal(missionWordOf("go to step 5"), "goto:5");
  assert.equal(missionWordOf("it did not work"), undefined);
  assert.equal(missionWordOf("step 4 did not work"), undefined);
  assert.equal(missionWordOf("is the mission done?"), undefined);
  assert.equal(missionWordOf("try again"), "retry", "D14's words still answer");
  assert.equal(replyOf("step 4 worked"), "worked");
  assert.equal(replyOf("go to step 5"), "goto");
  assert.equal(replyOf("the mission is done"), "worked", "said to a waiting step, the mission's done words confirm that step");
  assert.equal(stepNamedIn("go to step 5"), 5);
  assert.equal(stepNamedIn("it worked"), undefined);
  assert.equal(missionWordReply("worked:4", { step: 4, machine: "effibit01" }), "Marking step 4 as done on effibit01: you said it worked.");
  assert.equal(missionWordReply("goto:5", { step: 4, machine: "effibit01" }), "Going to step 5 on effibit01, as you said.");
});

test("R195: 'step 4 worked' while step 4 waits confirms it by the owner, keeps the learned skill (recording ended confirmed) and journals a confirmed try", async () => {
  const r = rig({ broken: [4] });
  await r.start();
  await r.asked(4);
  // the step's recording is held, not ended unconfirmed: it goes on through the one extra try (which records nothing of its own) and waits
  // for the owner's word
  const fourth = r.calls.begin.filter((t) => t.startsWith("tok-4-"));
  assert.equal(fourth.length, 1, "one recording for the step (the extra try is agent-only)");
  assert.deepEqual(r.calls.end.filter((e) => e.step === 4), [], "not ended before the owner answers");
  assert.equal(await r.say("step 4 worked"), "steered");
  await r.runner.idle();
  assert.deepEqual(r.calls.end.filter((e) => e.step === 4), [{ token: fourth[0], step: 4, confirmed: true }], "the held recording is ended confirmed: the skill is kept");
  const s4 = r.results().find((s) => s["step"] === 4)!;
  assert.equal(s4["confirmed"], true);
  assert.equal(s4["by_owner"], true);
  assert.match(String(s4["evidence"]), /confirmed by the owner/);
  assert.equal(s4["learned"], "Turn on Delta");
  assert.equal(r.results().find((s) => s["step"] === 5)?.["confirmed"], true, "the run goes on to step 5");
  const t4 = r.tries().filter((t) => t["step"] === 4);
  assert.deepEqual(t4.map((t) => t["outcome"]), ["refused", "confirmed"], "the journal hears the refusal, then the owner's confirmed try");
  assert.ok(r.lines().some((l) => /Step 4 of 5 confirmed by you/.test(l)), JSON.stringify(r.lines()));
  assert.ok(!r.lines().slice(r.lines().findIndex((l) => /confirmed by you/.test(l))).some((l) => /cannot confirm/.test(l)), "no 'cannot confirm' after the owner's word");
});

test("R195: a step the owner said failed (Skip) stays failed: a later 'step 4 worked' does not make it done", async () => {
  const r = rig({ broken: [4, 5] });
  await r.start();
  await r.asked(4);
  await r.say("skip");
  await r.asked(5);
  assert.equal(await r.say("step 4 worked"), "steered");
  await new Promise((res) => setTimeout(res, 20));
  assert.ok(r.lines().some((l) => /Step 4 stays not done: you said Skip for it/.test(l)), JSON.stringify(r.lines()));
  await r.say("stop");
  await r.runner.idle();
  assert.ok(r.calls.end.filter((e) => e.step === 4).every((e) => !e.confirmed), "step 4's recording was never kept");
  assert.ok(!r.calls.end.some((e) => e.confirmed && (e.step === 4 || e.step === 5)));
  const confirmed4 = r.tries().filter((t) => t["step"] === 4 && t["outcome"] === "confirmed");
  assert.equal(confirmed4.length, 0, "the journal never hears step 4 as confirmed");
});

test("R195: 'go to step 5' while step 4 waits moves the run to step 5 (step 4 is left as skipped by the owner)", async () => {
  const r = rig({ broken: [4] });
  await r.start();
  await r.asked(4);
  assert.equal(await r.say("go to step 5"), "steered");
  await r.runner.idle();
  assert.deepEqual(r.calls.turns.filter((n) => n === "Echo").length, 1, "step 5 ran");
  const s4 = r.results().find((s) => s["step"] === 4)!;
  assert.equal(s4["confirmed"], false);
  assert.equal(s4["skipped"], true);
  assert.equal(r.results().find((s) => s["step"] === 5)?.["confirmed"], true);
  assert.ok(r.calls.end.filter((e) => e.step === 4).every((e) => !e.confirmed), "the held recording of step 4 ends not confirmed");
  assert.ok(r.lines().some((l) => /Going to step 5 of 5 as you said/.test(l)), JSON.stringify(r.lines()));
});

test("R195: 'go to step 2' while step 4 waits runs step 2 again", async () => {
  const r = rig({ broken: [4] });
  await r.start();
  await r.asked(4);
  await r.say("go to step 2");
  await r.asked(4, 2); // steps 2 and 3 run again (the page already shows them done); step 4 still fails and asks again
  assert.equal(r.lines().filter((l) => l.startsWith("Step 2 of 5: Turn on Bravo")).length, 2, "step 2 began a second time");
  await r.say("stop");
  await r.runner.idle();
});
