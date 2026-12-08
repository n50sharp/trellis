// R158 (3) in the runner: a step whose task body carries a learned state (steps_meta done_shows) is confirmed when the page shows it
// ("Live Flights: FALLBACK" with any aircraft count), and every end of a once step rides its chat line as step_try for the overlord's
// planner journal (refused on the paused question, skipped on the owner's Skip, confirmed). The step words and page lines are the Changi
// run's. Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge (as r146_stop_and_page_steps).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { minion } from "@trellis/fleet";

import { PlanJournalStore, stepTryFrom } from "../learn/plan_journal.ts";
import { pageLinesFor } from "../learn/plan_journal_words.ts";
import { APP, APP_NAME, LIVE, LIVE_PAGE_69, LIVE_PAGE_76 } from "../learn/r158_changi.test-util.ts";
import { createMissionRunner } from "./run.ts";
import { specsOf, type StepPort } from "./steps.ts";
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
const PAGE = ['page "God\'s Eye View"', 'heading "Data layers"', ...LIVE_PAGE_69];
const LEARNED = [{ want: LIVE.done_when, shows: LIVE_PAGE_76 }];
// R159: a FALLBACK page with a count is accepted on the agent's word (r159_fast_lenient_check.test.ts); the refusal tests below put the node's own
// smarter check in front (StepPort.confirm is final), the way aux-node's journal tests do: only "Live Flights: ON" counts for it
const ONLY_ON: StepPort["confirm"] = async (_step, p) => p.some((l) => /Live Flights: ON/.test(l));
const liveStep = (extra: Record<string, unknown> = {}) => ({ instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, kind: "once", way_hint: "agent", ...extra });

async function until(what: string, ok: () => boolean, ms = 3000): Promise<void> {
  for (let t = 0; t < ms && !ok(); t += 10) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), `timed out waiting for ${what}`);
}

test("R158 (3): the page lines a Live Flights step sends keep the aircraft count, so the learned state is FALLBACK + count", () => {
  // R153 / CHANGELOG R158: "Live Flights: FALLBACK" with a live count is on. The runner sends pageLinesFor(spec, page) as step_try.page and
  // that is what an accepted lesson learns; the count line must be among them, or a FALLBACK page with no aircraft would pass as on.
  const lines = pageLinesFor(LIVE, PAGE);
  assert.ok(lines.includes('switch "Live Flights: FALLBACK"'), JSON.stringify(lines));
  assert.ok(lines.includes('text "69 aircraft"'), `the aircraft count line is left out: ${JSON.stringify(lines)}`);
});

test("R158 (3): specsOf reads steps_meta done_shows (cleaned); a step without it has none", () => {
  const specs = specsOf({
    steps_meta: [
      liveStep({ done_shows: [...LEARNED, { want: "x", shows: ["", 3] }, { shows: "no" }, null] }),
      liveStep({ done_shows: [] }),
      liveStep(),
    ],
  });
  assert.deepEqual(specs[0]!.done_shows, LEARNED);
  assert.equal(specs[1]!.done_shows, undefined);
  assert.equal(specs[2]!.done_shows, undefined);
});

test("R158 (3): a step with the learned state is confirmed when the page shows 'Live Flights: FALLBACK' and a (new) count; its chat line carries step_try confirmed", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE] } });
  await r.assign([liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  const line = r.lines().find((l) => /^Step 1 of 1 confirmed/.test(l));
  assert.ok(line, r.lines().join("\n"));
  assert.match(line, /the app shows it done the way it did before: switch "Live Flights: FALLBACK"; text "69 aircraft"/);
  assert.equal(r.blocked(), undefined);
  const tries = r.tries();
  assert.equal(tries.length, 1, JSON.stringify(tries));
  const t = tries[0]!;
  assert.equal(t["outcome"], "confirmed");
  assert.equal(t["step"], 1);
  assert.equal(t["seq"], 1);
  assert.equal(t["app"], APP);
  assert.equal(t["app_name"], APP_NAME);
  assert.equal(t["instruction"], LIVE.instruction);
  assert.equal(t["goal"], LIVE.goal);
  assert.equal(t["done_when"], LIVE.done_when);
  assert.deepEqual(t["way"], { kind: "agent" });
  assert.match(String(t["evidence"]), /^the app shows it done the way it did before/);
  // the step_try rides the same chat line as the confirmed text
  const carrier = r.progress().find((s) => s.payload["step_try"])!;
  assert.equal(carrier.payload["text"], line);
  assert.equal(carrier.payload["mission_id"], "mis-1");
  assert.equal(carrier.payload["task_id"], "t1");
});

test("R158 (3): without the learned state the same page is refused; the paused question carries step_try refused with the page lines", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], confirm: ONLY_ON } });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.ok(!r.lines().some((l) => /^Step 1 of 1 confirmed/.test(l)), r.lines().join("\n"));
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
  const tries = r.tries();
  // R158b: nobody answers the question (pauseWaitMs 30), so the task ends blocked: its own step_try blocked follows the refused one
  assert.deepEqual(tries.map((x) => x["outcome"]), ["refused", "blocked"], JSON.stringify(tries));
  const t = tries[0]!;
  assert.equal(t["outcome"], "refused");
  assert.equal(t["step"], 1);
  assert.equal(t["app"], APP);
  assert.deepEqual(t["way"], { kind: "agent" });
  assert.equal(t["used"], "agent");
  assert.ok((t["tried"] as string[]).includes("agent"));
  const page = t["page"] as string[];
  assert.ok(page.includes('switch "Live Flights: FALLBACK"'), JSON.stringify(page));
  assert.ok(!page.some((l) => /^page\b/.test(l)), "the page title is left out");
  assert.ok(page.length <= 5);
  assert.match(String(t["said"]), /Step done: yes/);
  const carrier = r.progress().find((s) => s.payload["step_try"])!;
  assert.match(String(carrier.payload["text"]), /^I stopped at step 1 of 1/, "on the paused question line");
  // the overlord reads it back as one try
  const back = stepTryFrom(carrier.payload, { nowIso: "2026-12-07T05:00:00.000Z" });
  assert.equal(back?.outcome, "refused");
  assert.equal(back?.mission_id, "mis-1");
  assert.equal(back?.task_id, "t1");
  assert.equal(back?.run_id, "run-t1");
});

test("R158 (3): the owner's Skip sends step_try skipped; recorded with the refusal, the next run's check accepts FALLBACK as on", async (t) => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], confirm: ONLY_ON }, pauseWaitMs: 5000 });
  const run = r.assign([liveStep()]);
  await until("the paused question", () => r.tries().some((x) => x["outcome"] === "refused"));
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Skip", by: "human:owner" } as never), "steered");
  await run;
  await r.runner.idle();
  assert.ok(r.lines().some((l) => l === "Skipping step 1 of 1 as you said."), r.lines().join("\n"));
  assert.deepEqual(r.tries().map((x) => [x["outcome"], x["seq"]]), [["refused", 1], ["skipped", 2]]);

  // the overlord's journal, fed what the chat lines carried
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-runner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new PlanJournalStore(path.join(dir, "planner"));
  for (const s of r.progress()) {
    const x = stepTryFrom(s.payload, { nowIso: "2026-12-07T05:00:00.000Z" });
    if (x) store.record(x);
  }
  const shows = store.learnedShows(APP, { instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when });
  assert.equal(shows.length, 1, JSON.stringify(store.lessonsFor([APP])));
  assert.ok(shows[0]!.shows.includes('switch "Live Flights: FALLBACK"'), JSON.stringify(shows));

  // the next run of the step, with what the journal sends (fan-out puts it in steps_meta done_shows): confirmed by the learned state
  const r2 = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => ['page "God\'s Eye View"', 'heading "Data layers"', 'switch "Live Flights: FALLBACK"', 'text "58 aircraft"'] } });
  await r2.assign([liveStep({ done_shows: shows })]);
  await r2.runner.idle();
  assert.ok(r2.lines().some((l) => /^Step 1 of 1 confirmed .*the app shows it done the way it did before/.test(l)), r2.lines().join("\n"));
  assert.equal(r2.blocked(), undefined);
});
