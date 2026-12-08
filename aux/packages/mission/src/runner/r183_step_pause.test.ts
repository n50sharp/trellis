// R183 (Cheng, 8 Dec: "need a pause of 3 secs after each step of the planning as the agent will get confuse"): the mission runner waits
// stepPauseMs (default 3000) after a plan step ends before the next one starts; not after the last step; the owner's Stop ends the
// pause at once. Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner, DEFAULT_STEP_PAUSE_MS } from "./run.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown> };

function rig(pauseMs: number | undefined) {
  const sent: Sent[] = [];
  const starts: number[] = []; // when each agent turn (one per step) began
  const ends: number[] = []; // when each one ended
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = {
    runTurn: async (_req: MissionTurnRequest) => {
      starts.push(Date.now());
      const out = { stop_reason: "end" as const, text: "Done. Step done: yes" };
      ends.push(Date.now());
      return out;
    },
  };
  const mr = createMissionRunner({
    ...(pauseMs !== undefined ? { stepPauseMs: pauseMs } : {}),
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => ['page "App"', 'text "ready"'] },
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
  const steps = (n: number) => Array.from({ length: n }, (_, k) => ({ instruction: `Do thing ${k + 1}`, goal: `thing ${k + 1}`, done_when: "the page is ready", kind: "once", way_hint: "agent" }));
  const assign = (n: number) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "App" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps: steps(n).map((s) => s.instruction), steps_meta: steps(n) }) } as never);
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const blocked = (): Record<string, unknown> | undefined => sent.find((s) => s.kind === "task.blocked")?.payload;
  return { mr, runner, starts, ends, assign, progress, blocked };
}

test("R183: the default pause between plan steps is 3 seconds", () => {
  assert.equal(DEFAULT_STEP_PAUSE_MS, 3000);
});

test("R183: step 2 starts at least the pause after step 1 ended; nothing waits after the last step", async () => {
  const PAUSE = 250;
  const r = rig(PAUSE);
  const t0 = Date.now();
  await r.assign(2);
  await r.runner.idle();
  assert.equal(r.starts.length, 2, r.progress().join(" | "));
  assert.ok(r.starts[1]! - r.ends[0]! >= PAUSE - 5, `gap ${r.starts[1]! - r.ends[0]!} ms`);
  // one pause only (between the two steps), none after step 2
  assert.ok(Date.now() - t0 < PAUSE * 2, `total ${Date.now() - t0} ms: no pause after the last step`);
  assert.ok(r.progress().some((l) => /^Step 2 of 2 confirmed/.test(l)), r.progress().join("\n"));
});

test("R183: a one-step plan has no pause at all", async () => {
  const r = rig(5000);
  const t0 = Date.now();
  await r.assign(1);
  await r.runner.idle();
  assert.equal(r.starts.length, 1);
  assert.ok(Date.now() - t0 < 2000, "no pause for a single step");
});

test("R183: stepPauseMs 0 means no pause", async () => {
  const r = rig(0);
  const t0 = Date.now();
  await r.assign(3);
  await r.runner.idle();
  assert.equal(r.starts.length, 3);
  assert.ok(Date.now() - t0 < 2000);
});

test("R183: the owner's Stop during the pause ends the run at once, step 2 never starts", async () => {
  const r = rig(5000);
  void r.assign(2);
  for (let i = 0; i < 100 && !r.progress().some((l) => /^Step 1 of 2 confirmed/.test(l)); i++) await new Promise((res) => setTimeout(res, 10));
  assert.ok(r.progress().some((l) => /^Step 1 of 2 confirmed/.test(l)), r.progress().join(" | "));
  await new Promise((res) => setTimeout(res, 50)); // now inside the 5 s pause
  const t0 = Date.now();
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "steered");
  await r.runner.idle();
  assert.ok(Date.now() - t0 < 2000, "ends at once, not after the 5 s pause");
  assert.equal(r.starts.length, 1, "step 2's turn never started");
  assert.ok(!r.progress().some((l) => /^Step 2 of 2/.test(l)), r.progress().join("\n"));
  const b = r.blocked();
  assert.equal(b?.["block_reason"], "owner_stopped");
  assert.match(String(b?.["detail"]), /Stopped by the owner at step 2 of 2/);
});
