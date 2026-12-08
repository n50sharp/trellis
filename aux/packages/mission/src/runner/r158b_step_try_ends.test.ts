// R158b in the runner (Reach's findings on the R158 planner journal): a step the owner stops, or whose paused question times out (blocked),
// sends step_try too (stopped / blocked, on its own chat line), and an owner Retry that then confirms the step reaches the journal as
// refused + confirmed, which the journal balances (worked 1, failed 0). Real mission runner on the real TaskRunner; a fake host, sender, agent
// and step port at the edge (as r158_step_try.test.ts). The tries are read back through stepTryFrom into a real PlanJournalStore.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { minion } from "@trellis/fleet";

import { PlanJournalStore, stepTryFrom } from "../learn/plan_journal.ts";
import type { WayLesson } from "../learn/plan_journal_words.ts";
import { APP, APP_NAME, LIVE, LIVE_PAGE_69 } from "../learn/r158_changi.test-util.ts";
import { createMissionRunner } from "./run.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

type Sent = { kind: string; payload: Record<string, unknown> };

function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort; pauseWaitMs?: number }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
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
    pauseWaitMs: o.pauseWaitMs ?? 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (steps_meta: unknown[]) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin: APP, name: APP_NAME }, body: JSON.stringify({ mission_id: "mis-1", app_origin: APP, instruction: "do the steps", steps: steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta }) } as never);
  const progress = (): Sent[] => sent.filter((s) => s.kind === "task.progress");
  const lines = (): string[] => progress().map((s) => String(s.payload["text"] ?? ""));
  const tries = (): Array<Record<string, unknown>> => progress().flatMap((s) => (s.payload["step_try"] ? [s.payload["step_try"] as Record<string, unknown>] : []));
  const blocked = (): Record<string, unknown> | undefined => sent.find((s) => s.kind === "task.blocked")?.payload;
  return { mr, runner, sent, turns, assign, progress, lines, tries, blocked };
}

const SAID = "I switched the Live Flights layer: the data layers panel shows Live Flights: FALLBACK with 69 aircraft. Step done: yes";
// R159: a FALLBACK page with a count is accepted on the agent's word; these tests need it refused, so the node's own smarter check (final) says only "Live Flights: ON" counts
const ONLY_ON: StepPort["confirm"] = async (_step, p) => p.some((l) => /Live Flights: ON/.test(l));
const OFF = ['page "God\'s Eye View"', 'heading "Data layers"', ...LIVE_PAGE_69];
const ON = ['page "God\'s Eye View"', 'heading "Data layers"', 'switch "Live Flights: ON"', 'text "69 aircraft"'];
const liveStep = () => ({ instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, kind: "once", way_hint: "agent" });

async function until(what: string, ok: () => boolean, ms = 3000): Promise<void> {
  for (let t = 0; t < ms && !ok(); t += 10) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), `timed out waiting for ${what}`);
}

/** What the overlord's journal makes of the chat lines the runner sent (the same path n-local's selfProgress and a remote bus use). */
function journalOf(r: ReturnType<typeof rig>, t: TestContext): PlanJournalStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r158b-runner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new PlanJournalStore(path.join(dir, "planner"));
  for (const s of r.progress()) {
    const x = stepTryFrom(s.payload, { nowIso: "2026-12-07T05:00:00.000Z" });
    if (x) store.record(x);
  }
  return store;
}
const agentWay = (store: PlanJournalStore): WayLesson | undefined => store.read(APP).lessons.find((l): l is WayLesson => l.kind === "way" && l.way.kind === "agent");

test("R158b (1): the owner's Stop to the paused question sends step_try stopped after the refused one; the journal keeps the refusal and adds no count", async (t) => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...OFF], confirm: ONLY_ON }, pauseWaitMs: 5000 });
  const run = r.assign([liveStep()]);
  await until("the paused question", () => r.tries().some((x) => x["outcome"] === "refused"));
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "steered");
  await run;
  await r.runner.idle();
  assert.equal(r.blocked()?.["block_reason"], "owner_stopped");
  assert.deepEqual(r.tries().map((x) => [x["outcome"], x["seq"]]), [["refused", 1], ["stopped", 2]], JSON.stringify(r.tries()));
  const stopped = r.tries()[1]!;
  assert.equal(stopped["step"], 1);
  assert.equal(stopped["app"], APP);
  assert.equal(stopped["instruction"], LIVE.instruction);
  assert.ok((stopped["page"] as string[]).includes('switch "Live Flights: FALLBACK"'), `what the page showed: ${JSON.stringify(stopped["page"])}`);
  const carrier = r.progress().find((s) => (s.payload["step_try"] as { outcome?: string } | undefined)?.outcome === "stopped")!;
  assert.match(String(carrier.payload["text"]), /^Step 1 of 1 stopped by you/);
  const back = stepTryFrom(carrier.payload, { nowIso: "2026-12-07T05:00:00.000Z" });
  assert.equal(back?.outcome, "stopped");
  assert.equal(back?.run_id, "run-t1");
  const store = journalOf(r, t);
  assert.deepEqual(store.read(APP).entries.map((e) => e.outcome), ["refused", "stopped"]);
  assert.equal(agentWay(store)?.failed, 1, "the refusal counts once; the Stop adds nothing");
});

test("R158b (1): the owner's Stop while the step's agent turn is busy sends step_try stopped (no worked, no failed)", async (t) => {
  let release: (() => void) | undefined;
  const r = rig({
    agent: async (_req, io) => {
      await io.step({ summary: "Step 1: opening the DATA LIBRARY panel", tools: ["pane_act"] });
      return new Promise<MissionTurnOutcome>((res) => (release = () => res({ stop_reason: "cancelled" })));
    },
    steps: { look: async () => [...OFF], confirm: ONLY_ON },
  });
  void r.assign([liveStep()]);
  await until("the agent's turn", () => r.turns.length === 1);
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "steered");
  await r.runner.idle();
  release?.();
  assert.equal(r.blocked()?.["block_reason"], "owner_stopped");
  assert.deepEqual(r.tries().map((x) => x["outcome"]), ["stopped"], JSON.stringify(r.tries()));
  assert.equal(r.tries()[0]!["step"], 1);
  const store = journalOf(r, t);
  assert.equal(store.read(APP).entries.length, 1);
  assert.deepEqual(store.read(APP).lessons, [], "a stopped step teaches no way and no words");
});

test("R158b (1): a Stop before any step began sends no step_try (nothing was tried)", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: "should not run" }), steps: { look: async () => [] } });
  const p = r.assign([liveStep()]);
  await r.mr.steer({ task_id: "t1", text: "stop", by: "human:owner" } as never);
  await p;
  await r.runner.idle();
  assert.deepEqual(r.tries(), []);
});

test("R158b (1): a paused question nobody answers ends the task blocked and sends step_try blocked after the refused one; the journal counts one refusal", async (t) => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...OFF], confirm: ONLY_ON }, pauseWaitMs: 30 });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
  assert.deepEqual(r.tries().map((x) => [x["outcome"], x["seq"]]), [["refused", 1], ["blocked", 2]], JSON.stringify(r.tries()));
  const blocked = r.tries()[1]!;
  assert.ok((blocked["page"] as string[]).includes('switch "Live Flights: FALLBACK"'), JSON.stringify(blocked["page"]));
  assert.equal(blocked["done_when"], LIVE.done_when);
  const store = journalOf(r, t);
  assert.deepEqual(store.read(APP).entries.map((e) => e.outcome), ["refused", "blocked"]);
  assert.equal(agentWay(store)?.failed, 1, "one refusal, however many lines tell it");
});

test("R158b (2): the owner's Retry, then the step confirms the same way: step_try refused + confirmed; the journal reads worked 1, failed 0", async (t) => {
  let page = [...OFF];
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...page], confirm: async (_step, p) => p.some((l) => /Live Flights: ON/.test(l)) }, pauseWaitMs: 5000 });
  const run = r.assign([liveStep()]);
  await until("the paused question", () => r.tries().some((x) => x["outcome"] === "refused"));
  page = [...ON]; // the owner fixed the page, or the layer came on; Retry runs the step again
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Retry", by: "human:owner" } as never), "steered");
  await run;
  await r.runner.idle();
  assert.equal(r.blocked(), undefined);
  assert.deepEqual(r.tries().map((x) => [x["outcome"], x["seq"]]), [["refused", 1], ["confirmed", 2]], JSON.stringify(r.tries()));
  const store = journalOf(r, t);
  const way = agentWay(store);
  assert.deepEqual([way?.worked, way?.failed, way?.fails_in_row], [1, 0, 0], JSON.stringify(store.read(APP).lessons));
});
