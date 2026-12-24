// v1.4.7 nc3: a task that goes out again because its machine dropped out starts at the step that was running, the agent is told to
// look first, and no skill or direct way replays that one step. Real mission runner on the real TaskRunner; fakes at the edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";
const YES = "I did it.\nStep done: yes";
type Sent = { kind: string; payload: Record<string, unknown> };
type TurnEnd = { stop_reason: string; text?: string };

const STEPS = [1, 2, 3, 4, 5].map((n) => `Fill part ${n} of the form`);
/** Five once steps, each done when its own quoted line is on the page; the named ones have a learned skill. */
const meta = (skills: number[] = []) =>
  STEPS.map((instruction, i) => ({
    step_no: i + 1,
    instruction,
    goal: instruction,
    done_when: `the page shows "Part ${i + 1} filled"`,
    kind: "once",
    way_hint: skills.includes(i + 1) ? { skill: `s${i + 1}`, inputs: {} } : "agent",
  }));

function rig(o: { hangAt?: number; noStepPort?: boolean } = {}) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const skillCalls: string[] = [];
  const stored: string[] = [];
  const cancels: string[] = [];
  const page: string[] = ['textbox "Name"'];
  let release: ((out: TurnEnd) => void) | undefined;
  let hangAt = o.hangAt;
  const fill = (n: string): void => void page.push(`text "Part ${n} filled"`);
  const sender: minion.FleetSender = {
    send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }),
  };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      const n = /Do ONLY this step now: Fill part (\d)/.exec(req.text)?.[1];
      if (n !== undefined && Number(n) === hangAt) {
        hangAt = undefined; // the next try of this step answers
        return new Promise<never>((ok) => (release = ok as never));
      }
      if (n !== undefined) fill(n);
      return { stop_reason: "end", text: YES };
    },
  };
  const steps: StepPort = {
    look: async () => [...page],
    runSkill: async (p) => {
      skillCalls.push(p.name);
      fill(p.name.slice(1));
      return { status: "done", message: "replayed", confirmed: `Part ${p.name.slice(1)} filled` };
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    pauseWaitMs: 200,
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (text) => (stored.push(text), "sha256:nc3"),
    sender,
    ...(o.noStepPort ? {} : { steps }),
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "m1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async (_agent: string, session_id: string) => {
        cancels.push(session_id);
        release?.({ stop_reason: "cancelled" });
        release = undefined;
      },
    }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const bounded = async (what: string, p: Promise<unknown>): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([p, new Promise<never>((_ok, fail) => (timer = setTimeout(() => fail(new Error(`timed out: ${what}`)), 1500)))]);
    } finally {
      clearTimeout(timer);
    }
  };
  const assign = async (run_id: string, extra: Record<string, unknown>, withMeta: Array<Record<string, unknown>> | null = meta()): Promise<void> => {
    await runner.assign({
      task_id: "t1",
      run_id,
      mission_id: "mis-nc3",
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin, name: "Form" },
      body: JSON.stringify({ mission_id: "mis-nc3", app_origin: origin, instruction: "fill the form", steps: STEPS, ...(withMeta ? { steps_meta: withMeta } : {}), ...extra }),
    } as never);
  };
  return {
    sent,
    turns,
    skillCalls,
    stored,
    cancels,
    assign,
    hung: (): boolean => release !== undefined,
    /** The part numbers the agent's step turns worked on, in order. */
    worked: (): number[] => turns.map((t) => /Do ONLY this step now: Fill part (\d)/.exec(t.text)?.[1]).filter((n): n is string => n !== undefined).map(Number),
    idle: (): Promise<void> => bounded("the run did not end", runner.idle()),
    until: async (cond: () => boolean, what: string): Promise<void> => {
      const end = Date.now() + 1500;
      while (!cond()) {
        assert.ok(Date.now() < end, `timed out: ${what}`);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
    end: (): Sent => {
      const e = sent.find((s) => s.kind === "task.result" || s.kind === "task.blocked");
      assert.ok(e, "the task ended");
      return e;
    },
    async close(): Promise<void> {
      release?.({ stop_reason: "cancelled" });
      release = undefined;
      await runner.cancelRunning();
      await bounded("close", runner.idle()).catch(() => undefined);
      runner.close();
    },
  };
}

const toldOf = (turns: MissionTurnRequest[]): number[] => turns.flatMap((t, i) => (/dropped out/.test(t.text) ? [i] : []));

test("nc3: a re-sent task starts at the running step: its skill is not replayed, the agent is told once, the next step's skill runs", async () => {
  const r = rig();
  try {
    await r.assign("run-2", { resume_from_step: 3, resume_after_drop: true }, meta([3, 4]));
    await r.idle();
    assert.deepEqual(r.skillCalls, ["s4"], "skill calls");
    assert.deepEqual(r.worked(), [3, 5], "agent step turns: steps 1 and 2 never run");
    assert.match(r.turns[0]!.text, /dropped out/);
    assert.match(r.turns[0]!.text, /Look at the app first/);
    assert.deepEqual(toldOf(r.turns), [0], "the drop is in the first turn only");
    assert.equal(r.end().kind, "task.result");
  } finally {
    await r.close();
  }
});

test("nc3: a drop during step 1 does not replay step 1's skill, and the agent is told", async () => {
  const r = rig();
  try {
    await r.assign("run-2", { resume_from_step: 1, resume_after_drop: true }, meta([1, 2]));
    await r.idle();
    assert.deepEqual(r.skillCalls, ["s2"], "skill calls");
    assert.deepEqual(r.worked(), [1, 3, 4, 5]);
    assert.match(r.turns[0]!.text, /dropped out/);
    assert.match(r.turns[0]!.text, /Look at the app first/);
    assert.deepEqual(toldOf(r.turns), [0]);
  } finally {
    await r.close();
  }
});

test("nc3: an older minion copes: resume_from_step with an unknown field starts at that step", async () => {
  const r = rig();
  try {
    await r.assign("run-2", { resume_from_step: 3, resume_after_drop: true });
    await r.idle();
    assert.deepEqual(r.worked(), [3, 4, 5]);
    assert.equal(r.end().kind, "task.result");
  } finally {
    await r.close();
  }
});

test("nc3: only the link was gone: the same machine goes on from its own later step, finished steps do not run again", async () => {
  const r = rig({ hangAt: 4 });
  try {
    await r.assign("run-1", {});
    await r.until(() => r.hung(), "step 4's turn runs");
    assert.deepEqual(r.worked(), [1, 2, 3, 4]);
    await r.assign("run-2", { resume_from_step: 2, resume_after_drop: true });
    await r.until(() => r.sent.some((s) => s.kind === "task.result" || s.kind === "task.blocked"), "the second run ends");
    await r.idle();
    assert.ok(r.cancels.length >= 1, "the hung turn was cancelled");
    assert.deepEqual(r.worked(), [1, 2, 3, 4, 4, 5], "steps 2 and 3 get no second agent turn");
    assert.match(r.turns[4]!.text, /dropped out/);
  } finally {
    await r.close();
  }
});

test("nc3: a drop after the last step leaves nothing to run", async () => {
  const r = rig();
  try {
    await r.assign("run-2", { resume_from_step: 6, resume_after_drop: true });
    await r.idle();
    assert.equal(r.end().kind, "task.result");
    assert.deepEqual(r.worked(), [], "no agent turn");
    assert.equal(r.turns.length, 0, "no agent turn at all");
    assert.match(r.stored.join("\n"), /already done/);
  } finally {
    await r.close();
  }
});

test("nc3: a task with steps and no planned steps is told the step and to look first", async () => {
  const r = rig({ noStepPort: true });
  try {
    await r.assign("run-2", { resume_from_step: 3, resume_after_drop: true }, null);
    await r.idle();
    assert.equal(r.turns.length, 1);
    assert.match(r.turns[0]!.text, /continue from step 3/);
    assert.match(r.turns[0]!.text, /Look at the app first/);
  } finally {
    await r.close();
  }
});

test("nc3: a first dispatch is unchanged: all steps from 1, skills run, nothing about a drop", async () => {
  const r = rig();
  try {
    await r.assign("run-1", {}, meta([3, 4]));
    await r.idle();
    assert.deepEqual(r.skillCalls, ["s3", "s4"]);
    assert.deepEqual(r.worked(), [1, 2, 5]);
    assert.deepEqual(toldOf(r.turns), []);
    assert.equal(r.end().kind, "task.result");
  } finally {
    await r.close();
  }
});

/** The step numbers of the results a message carries. */
const stepsOf = (m: Sent | undefined): number[] => ((m?.payload["step_results"] as Array<{ step: number }> | undefined) ?? []).map((r) => r.step);

test("nc3: every ended step's result rides once on a progress line, the last one too, and the end still carries all", async () => {
  const r = rig();
  try {
    await r.assign("run-1", { steps: STEPS.slice(0, 3) }, meta().slice(0, 3));
    await r.idle();
    assert.deepEqual(r.sent.filter((s) => s.kind === "task.progress").flatMap(stepsOf), [1, 2, 3], "results on the step lines");
    assert.deepEqual(stepsOf(r.sent.find((s) => s.kind === "task.result")), [1, 2, 3]);
  } finally {
    await r.close();
  }
});

test("nc3: only the link was gone: the end still carries the results of the steps finished in the first run", async () => {
  const r = rig({ hangAt: 4 });
  try {
    await r.assign("run-1", {});
    await r.until(() => r.hung(), "step 4's turn runs");
    await r.assign("run-2", { resume_from_step: 2, resume_after_drop: true });
    await r.until(() => r.sent.some((s) => s.kind === "task.result"), "the second run ends");
    await r.idle();
    assert.deepEqual(r.worked(), [1, 2, 3, 4, 4, 5], "no finished step runs twice");
    assert.deepEqual(stepsOf(r.sent.find((s) => s.kind === "task.result")), [1, 2, 3, 4, 5]);
  } finally {
    await r.close();
  }
});
