// N22 (v1.2.0 thermo-nuclear): the mission runner's step loop has ONE step-end path (step_loop.ts finishStep) and ONE answer
// resolver (resolveAnswer) for both places the owner answers a paused step: an unconfirmed once step, and a watch step that did not
// start because nothing was chosen to follow. The end-to-end tests below were written on the old loop (run.ts #runSteps) and pin what
// each step end gives: the step results, the runner notes the next turn carries, the chat lines (with the journal's step_try) and the
// next step. Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { resolveAnswer } from "./step_loop.ts";
import * as loop from "./step_loop.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import { actionWords, outcomeWords } from "./progress.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";
type Sent = { kind: string; payload: Record<string, unknown> };
type Page = { lines: string[] };

const NO = "I could not finish it.\nStep done: no";
const YES = "I did it.\nStep done: yes";
const livePage = ['switch "Live Flights: ON"', 'img "aircraft"'];

const goStep = { step_no: 1, instruction: "Go to Changi Airport", goal: "Show Changi Airport on the map", done_when: "the map's place readout shows Changi", kind: "once", way_hint: "agent" };
const liveStep = { step_no: 2, instruction: "Turn on Live Flights", goal: "Live Flights on", done_when: "the switch says ON and aircraft show", kind: "once", way_hint: "agent" };
const pickStep = { step_no: 1, instruction: "Pick an aircraft", goal: "One aircraft selected", done_when: "the aircraft panel shows a callsign", kind: "once", way_hint: "agent" };
const followStep = { step_no: 2, instruction: "Follow that same aircraft", goal: "Keep following the chosen aircraft", done_when: "the aircraft stays in view", kind: "watch", every_s: 30, for_min: 1, way_hint: "agent" };

/**
 * One mission task on a real runner. `answers` are the owner's words, one per question the run asks (a question is a line that
 * names the owner's answers); an answer of undefined leaves that question unanswered (the wait runs out after pauseWaitMs), a function
 * is called instead of answering.
 */
function rig(o: { steps: Array<Record<string, unknown>>; answers: Array<string | undefined | (() => void)>; pauseWaitMs?: number; mission?: string; mode?: string; noAppName?: boolean; pageLines?: string[]; said?: string }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const page: Page = { lines: o.pageLines ?? ['textbox "Place: Singapore"'] };
  const mission = o.mission ?? "mis-n22";
  const answers = [...o.answers];
  let asked = 0;
  let mr: ReturnType<typeof createMissionRunner>;
  const sender: minion.FleetSender = {
    send: async (kind, payload) => {
      sent.push({ kind, payload: payload as Record<string, unknown> });
      const text = String((payload as Record<string, unknown>)["text"] ?? "");
      if (kind === "task.progress" && /^I (stopped at|did not start) step/.test(text)) {
        asked++;
        const a = answers.shift();
        // after the question's own send: the pause takes the answer once it waits
        if (typeof a === "function") a();
        else if (a !== undefined) setTimeout(() => void mr.steer({ task_id: "t1", text: a, by: "owner" }), 5);
      }
    },
  };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      if (/Do ONLY this step now: Turn on Live Flights/.test(req.text)) {
        page.lines = [...livePage];
        return { stop_reason: "end", text: YES };
      }
      return { stop_reason: "end", text: o.said ?? NO };
    },
  };
  const steps: StepPort = { look: async () => [...page.lines] };
  mr = createMissionRunner({
    stepPauseMs: 0,
    pauseWaitMs: o.pauseWaitMs ?? 5000,
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:n22",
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
  const progress = (): Sent[] => sent.filter((s) => s.kind === "task.progress");
  return {
    sent,
    turns,
    page,
    asked: () => asked,
    lines: (): string[] => progress().map((s) => String(s.payload["text"] ?? "")),
    /** The journal outcome the chat line that starts with `head` carries (undefined: the line carries no step_try). */
    journal: (head: string): string | undefined => {
      const s = progress().find((p) => String(p.payload["text"] ?? "").startsWith(head));
      assert.ok(s, `no chat line "${head}"`);
      return (s.payload["step_try"] as { outcome?: string } | undefined)?.outcome;
    },
    end: (): Sent => {
      const e = sent.find((s) => s.kind === "task.result" || s.kind === "task.blocked");
      assert.ok(e, "the task ended");
      return e;
    },
    results: (): Array<Record<string, unknown>> => (sent.find((s) => s.kind === "task.result" || s.kind === "task.blocked")?.payload["step_results"] as Array<Record<string, unknown>>) ?? [],
    /** The text of the turns that worked on the step whose instruction is `instruction`. */
    turnsOf: (instruction: string): string[] => turns.map((t) => t.text).filter((t) => t.includes(`Do ONLY this step now: ${instruction}`)),
    run: async (): Promise<void> => {
      await runner.assign({
        task_id: "t1",
        run_id: "run-t1",
        mission_id: mission,
        app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin, ...(o.noAppName ? {} : { name: "Map" }) },
        body: JSON.stringify({ mission_id: mission, app_origin: origin, instruction: "do the steps", steps_meta: o.steps, ...(o.mode ? { mode: o.mode } : {}) }),
      } as never);
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([runner.idle(), new Promise<never>((_ok, fail) => (timer = setTimeout(() => fail(new Error(`the run did not end; asked ${asked} times`)), 3000)))]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

const view = (r: Record<string, unknown>) => ({ step: r["step"], confirmed: r["confirmed"], ...(r["skipped"] ? { skipped: true } : {}), ...(r["by_owner"] ? { by_owner: true } : {}) });

// ---- the unconfirmed once step: one try, its one extra try, then the owner's question ----

test("N22 unconfirmed step, 'step 1 worked': confirmed by the owner, noted, journal confirmed, step 2 runs", async () => {
  const r = rig({ steps: [goStep, liveStep], answers: ["step 1 worked"] });
  await r.run();
  assert.equal(r.end().kind, "task.result");
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: true, by_owner: true }, { step: 2, confirmed: true }]);
  assert.match(String(r.results()[0]!["evidence"]), /^confirmed by the owner; the page showed: /);
  assert.equal(r.journal("Step 1 of 2 confirmed by you: you said it worked."), "confirmed");
  assert.equal(r.turnsOf("Go to Changi Airport").length, 2, "one try and its one extra try");
  assert.ok(r.turnsOf("Turn on Live Flights")[0]!.includes("The owner said step 1 worked."), "the note rides step 2's turn");
});

test("N22 unconfirmed step, 'retry' then 'skip': the same step once more (no second extra try), then skipped and noted", async () => {
  const r = rig({ steps: [goStep, liveStep], answers: ["retry", "skip"] });
  await r.run();
  assert.equal(r.asked(), 2);
  const tries = r.turnsOf("Go to Changi Airport");
  assert.equal(tries.length, 3, "try, extra try, the owner's retry");
  assert.ok(tries[2]!.includes("the owner asked to try it again"), "the retry turn carries the note");
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: false, skipped: true }, { step: 2, confirmed: true }]);
  assert.equal(r.journal("Skipping step 1 of 2 as you said."), "skipped");
  assert.ok(r.turnsOf("Turn on Live Flights")[0]!.includes("Step 1 was not confirmed; the owner skipped it."));
  assert.equal(r.end().kind, "task.result");
});

test("N22 unconfirmed step, 'go to step 2': step 1 left as skipped with its try, journal skipped, step 2 runs", async () => {
  const r = rig({ steps: [goStep, liveStep], answers: ["go to step 2"] });
  await r.run();
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: false, skipped: true }, { step: 2, confirmed: true }]);
  assert.notEqual(r.results()[0]!["evidence"], undefined);
  assert.doesNotMatch(String(r.results()[0]!["evidence"]), /they went to step/, "the waiting step keeps its own try's evidence");
  assert.equal(r.journal("Going to step 2 of 2 as you said."), "skipped");
  assert.ok(r.turnsOf("Turn on Live Flights")[0]!.includes("The owner moved the run to step 2."));
  assert.equal(r.end().kind, "task.result");
});

test("N22 unconfirmed step, 'go to step 1' from step 2: back to step 1, its old result leaves the list, no journal on the line", async () => {
  const r = rig({ steps: [{ ...liveStep, step_no: 1 }, { ...goStep, step_no: 2 }], answers: ["go to step 1", "skip"] });
  await r.run();
  assert.equal(r.turnsOf("Turn on Live Flights").length, 2, "step 1 ran again");
  assert.equal(r.turnsOf("Go to Changi Airport").length, 4, "step 2: try and extra try, then after step 1 ran again a fresh try and its extra try");
  assert.equal(r.journal("Going to step 1 of 2 as you said."), undefined);
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: true }, { step: 2, confirmed: false, skipped: true }]);
});

test("N22 unconfirmed step, 'stop': ends owner_stopped with a stopped line and journal", async () => {
  const r = rig({ steps: [goStep, liveStep], answers: ["stop"] });
  await r.run();
  const end = r.end();
  assert.equal(end.kind, "task.blocked");
  assert.equal(end.payload["block_reason"], "owner_stopped");
  assert.equal(end.payload["detail"], "Stopped by the owner at step 1 of 2: Go to Changi Airport");
  assert.equal(r.journal("Step 1 of 2 stopped by you."), "stopped");
  assert.equal(r.turnsOf("Turn on Live Flights").length, 0);
});

test("N22 unconfirmed step, no answer: ends step_unconfirmed on the question, a no-answer line with journal blocked", async () => {
  const r = rig({ steps: [goStep, liveStep], answers: [undefined], pauseWaitMs: 30 });
  await r.run();
  const end = r.end();
  assert.equal(end.payload["block_reason"], "step_unconfirmed");
  assert.match(String(end.payload["detail"]), /^I stopped at step 1 of 2/);
  assert.deepEqual([end.payload["step"], end.payload["steps"]], [1, 2]);
  assert.equal(r.journal("Step 1 of 2: no answer, so this task ends here, blocked on this step."), "blocked");
});

test("N22 unconfirmed step, the mode turns Supervisor while the question waits: no answer still says so, with journal blocked", async () => {
  const mission = "mis-n22-mid";
  const r = rig({ steps: [goStep, liveStep], answers: [() => runApprovals.setMissionMode(mission, "supervisor")], pauseWaitMs: 60, mission });
  await r.run();
  assert.equal(r.end().payload["block_reason"], "step_unconfirmed");
  assert.equal(r.journal("Step 1 of 2: no answer, so this task ends here, blocked on this step."), "blocked");
});

// ---- the watch that did not start: nothing was chosen to follow ----

const watchPlan = [pickStep, followStep, { ...liveStep, step_no: 3 }];
const NOT_STARTED = "Skipping step 2 of 3: nothing was chosen to follow.";

test("N22 watch with nothing chosen, 'skip': not started, skipped without a note; step 3 runs", async () => {
  const r = rig({ steps: watchPlan, answers: ["skip", "skip"] });
  await r.run();
  assert.match(r.lines().find((l) => l.startsWith("I did not start step 2 of 3"))!, /Reply Retry \(try step 1 again\)/);
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: false, skipped: true }, { step: 2, confirmed: false, skipped: true }, { step: 3, confirmed: true }]);
  assert.equal(r.results()[1]!["evidence"], "not started: step 1, which was to choose it, was skipped");
  assert.equal(r.journal(NOT_STARTED), undefined);
  assert.equal(r.end().kind, "task.result");
});

test("N22 watch with nothing chosen, 'step 2 worked': cannot confirm a watch that never started, goes on as a Skip", async () => {
  const r = rig({ steps: watchPlan, answers: ["skip", "step 2 worked"] });
  await r.run();
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: false, skipped: true }, { step: 2, confirmed: false, skipped: true }, { step: 3, confirmed: true }]);
  assert.ok(r.lines().includes(NOT_STARTED));
});

test("N22 watch with nothing chosen, 'retry': back to the choosing step from its start (its result leaves the list)", async () => {
  const r = rig({ steps: watchPlan, answers: ["skip", "retry", "stop"] });
  await r.run();
  assert.equal(r.turnsOf("Pick an aircraft").length, 3, "try, extra try, then again after the watch's Retry (no second extra try)");
  assert.equal(r.asked(), 3, "the choosing step asks again");
  const end = r.end();
  assert.equal(end.payload["block_reason"], "owner_stopped");
  assert.equal(end.payload["detail"], "Stopped by the owner at step 1 of 3: Pick an aircraft");
  assert.equal(end.payload["step_results"], undefined, "the old results left the list");
});

test("N22 watch with nothing chosen, 'go to step 3': the watch is left as skipped by the owner; no journal on the line", async () => {
  const r = rig({ steps: watchPlan, answers: ["skip", "go to step 3"] });
  await r.run();
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: false, skipped: true }, { step: 2, confirmed: false, skipped: true }, { step: 3, confirmed: true }]);
  assert.equal(r.results()[1]!["evidence"], "skipped by the owner: they went to step 3");
  assert.equal(r.journal("Going to step 3 of 3 as you said."), undefined);
  assert.ok(r.turnsOf("Turn on Live Flights")[0]!.includes("The owner moved the run to step 3."));
});

test("N22 watch with nothing chosen, 'stop': ends owner_stopped with no stopped line (the watch was never tried)", async () => {
  const r = rig({ steps: watchPlan, answers: ["skip", "stop"] });
  await r.run();
  const end = r.end();
  assert.equal(end.payload["block_reason"], "owner_stopped");
  assert.equal(end.payload["detail"], "Stopped by the owner at step 2 of 3: Follow that same aircraft");
  assert.ok(!r.lines().some((l) => l.startsWith("Step 2 of 3 stopped by you")));
});

test("N22 watch with nothing chosen, no answer: ends step_unconfirmed on the question, a no-answer line without journal", async () => {
  const r = rig({ steps: watchPlan, answers: ["skip", undefined], pauseWaitMs: 60 });
  await r.run();
  const end = r.end();
  assert.equal(end.payload["block_reason"], "step_unconfirmed");
  assert.match(String(end.payload["detail"]), /^I did not start step 2 of 3/);
  assert.deepEqual([end.payload["step"], end.payload["steps"]], [2, 3]);
  assert.equal(r.journal("Step 2 of 3: no answer, so this task ends here, blocked on this step."), undefined);
});

test("N22 watch with nothing chosen in Supervisor: the run stops with the Supervisor line and no no-answer line", async () => {
  const mission = "mis-n22-sup";
  // Apprentice skips step 1 before it runs, then the owner switches the mission to Supervisor: step 2 meets nothing chosen
  const stop = runApprovals.onChange(() => {
    for (const a of runApprovals.pending(mission)) {
      if (a.kind === "step" && a.step === 1) {
        runApprovals.setMissionMode(mission, "supervisor");
        runApprovals.decide(a.id, "skip", "owner");
      }
    }
  });
  try {
    const r = rig({ steps: watchPlan, answers: [], mission, mode: "advisor" });
    await r.run();
    const end = r.end();
    assert.equal(end.payload["block_reason"], "step_unconfirmed");
    assert.ok(r.lines().some((l) => l.startsWith("Step 2 of 3 needs a decision, so the run stops here (Supervisor mode")));
    assert.ok(!r.lines().some((l) => l.includes("no answer, so this task ends here")));
    assert.equal(r.turnsOf("Pick an aircraft").length, 0, "step 1 never ran");
  } finally {
    stop();
  }
});

// ---- resolveAnswer: one table for both paths; where they differ, the context says so ----

const UNCONFIRMED = { worked: "confirm", retry: "again" } as const;
const NOTHING_CHOSEN = { worked: "skip", retry: { back: 0 } } as const;

test("N22 resolveAnswer: the unconfirmed step's answers", () => {
  assert.deepEqual(resolveAnswer("worked", undefined, UNCONFIRMED), { to: "confirm" });
  assert.deepEqual(resolveAnswer("retry", undefined, UNCONFIRMED), { to: "again" });
  assert.deepEqual(resolveAnswer("skip", undefined, UNCONFIRMED), { to: "skip" });
  assert.deepEqual(resolveAnswer("goto", 3, UNCONFIRMED), { to: "goto", n: 3 });
  assert.deepEqual(resolveAnswer("stop", undefined, UNCONFIRMED), { to: "stop" });
  assert.deepEqual(resolveAnswer("timeout", undefined, UNCONFIRMED), { to: "blocked" });
});

test("N22 resolveAnswer: the watch with nothing chosen: worked is a Skip, Retry goes back to the choosing step", () => {
  assert.deepEqual(resolveAnswer("worked", undefined, NOTHING_CHOSEN), { to: "skip" });
  assert.deepEqual(resolveAnswer("retry", undefined, NOTHING_CHOSEN), { to: "back", index: 0 });
  assert.deepEqual(resolveAnswer("skip", undefined, NOTHING_CHOSEN), { to: "skip" });
  assert.deepEqual(resolveAnswer("goto", 3, NOTHING_CHOSEN), { to: "goto", n: 3 });
  assert.deepEqual(resolveAnswer("stop", undefined, NOTHING_CHOSEN), { to: "stop" });
  assert.deepEqual(resolveAnswer("timeout", undefined, NOTHING_CHOSEN), { to: "blocked" });
});

test("N22 resolveAnswer: a 'go to step' that names no step asks again on both paths (steer never sends one)", () => {
  assert.deepEqual(resolveAnswer("goto", undefined, UNCONFIRMED), { to: "again" });
  assert.deepEqual(resolveAnswer("goto", undefined, NOTHING_CHOSEN), { to: "again" });
});

// ---- k62g: a step the agent did is not left "not confirmed" (k62a-g1, docs/v1.3.2/k62a-reply-compare.md) ----
// The page lines are the k62a runs' own: M-A1-r1 / M-A3-r1 (run-20261217T210342Z, run-20261217T220638Z) blocked the load step 3 of 3 on
// a page that showed the OSIRIS title ('page "OSIRIS — Open Source Intelligence Platform | ..."') and nothing else the done-when names.
// The mission's app was given by its address only, so the runner had no app name to match the title with. Which name the real runs
// carried is NOT proven (the runs did not log it); a mission whose app has no name is the case replayed here.

const OSIRIS_TITLE = 'page "OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, OSINT T"';
const OSIRIS_PAGE = [OSIRIS_TITLE, 'panel "Page: OSIRIS — Open Source Intelligence Platform | Live Flight …"'];
const loadStep = { step_no: 1, instruction: "Open OSIRIS and wait for the map to finish loading", goal: "OSIRIS is open", done_when: "The map is on screen and the page has finished loading", kind: "once", way_hint: "agent" };
const searchStep = { step_no: 1, instruction: "Search OSIRIS for Gardens by the Bay and submit the search", goal: "The map shows Gardens by the Bay", done_when: "The map has moved to Gardens by the Bay", kind: "once", way_hint: "agent" };
const SAW_MAP = "OSIRIS is open and the map is up.\nStep done: yes";

test("k62g: a load step on the OSIRIS title page is confirmed by the app being open, with no agent turn (M-A1-r1 page, app has no name)", async () => {
  const r = rig({ steps: [loadStep], answers: [], noAppName: true, pageLines: OSIRIS_PAGE, said: SAW_MAP });
  await r.run();
  assert.equal(r.end().kind, "task.result", r.lines().join("\n"));
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: true }]);
  assert.equal(r.turns.length, 0, "the page already shows the app open: no agent turn that could wander off");
  assert.ok(r.lines().some((l) => /^Step 1 of 1 confirmed/.test(l) && /the app is open/.test(l)), r.lines().join("\n"));
  assert.ok(!r.lines().some((l) => /not confirmed yet|I stopped at step/.test(l)), r.lines().join("\n"));
});

test("k62g: a load step is not confirmed by another site's page (the title names a different app)", async () => {
  const r = rig({ steps: [loadStep], answers: [undefined], pauseWaitMs: 30, noAppName: true, pageLines: ['page "Example Domain"', 'address "https://example.com/"'], said: SAW_MAP });
  await r.run();
  assert.equal(r.end().payload["block_reason"], "step_unconfirmed", "another site's page never confirms an app-open step");
});

test("k62g: a done-when only the map can show: the agent's 'Step done: yes' counts when the page shows the app open and no failure", async () => {
  const r = rig({ steps: [searchStep], answers: [], noAppName: true, pageLines: [...OSIRIS_PAGE, 'button "Search"'], said: "The map jumped to Gardens by the Bay.\nStep done: yes" });
  await r.run();
  assert.deepEqual(r.results().map(view), [{ step: 1, confirmed: true }], r.lines().join("\n"));
  assert.ok(r.lines().some((l) => /^Step 1 of 1 confirmed \(agent, lenient\)/.test(l)), r.lines().join("\n"));
  assert.equal(r.turns.length, 1);
});

test("k62g: the same map step is not confirmed when the agent says no, or the page is not the app's", async () => {
  const no = rig({ steps: [searchStep], answers: [undefined], pauseWaitMs: 30, noAppName: true, pageLines: [...OSIRIS_PAGE, 'button "Search"'], said: "I could not find it.\nStep done: no" });
  await no.run();
  assert.equal(no.end().payload["block_reason"], "step_unconfirmed", "the agent's own no stands");
  const other = rig({ steps: [searchStep], answers: [undefined], pauseWaitMs: 30, pageLines: ['page "Example Domain"'], said: "The map jumped to Gardens by the Bay.\nStep done: yes" });
  await other.run();
  assert.equal(other.end().payload["block_reason"], "step_unconfirmed", "a page that is not the app: the word alone is not enough");
});

test("k62g: every step check logs ONE line: the done-when, the page read, the words check's answer and the port's confirm (none here), capped at 160 chars a page line", async () => {
  const lines: string[] = [];
  const old = loop.stepCheckLog.write;
  loop.stepCheckLog.write = (l: string) => void lines.push(l);
  try {
    const r = rig({ steps: [loadStep], answers: [undefined], pauseWaitMs: 30, noAppName: true, pageLines: [...OSIRIS_PAGE, `text "${"x".repeat(400)}"`], said: SAW_MAP });
    await r.run();
  } finally {
    loop.stepCheckLog.write = old;
  }
  assert.ok(lines.length >= 1, "a check ran and logged");
  const line = lines[0]!;
  assert.ok(!line.includes("\n"), "one line");
  assert.match(line, /step 1/);
  assert.match(line, /done_when="The map is on screen and the page has finished loading"/);
  assert.match(line, /page "OSIRIS — Open Source Intelligence Platform/);
  assert.match(line, /confirm: none/, "no port.confirm in this rig: the log says so");
  assert.ok(!/x{161}/.test(line), "a page line is cut at 160 chars");
});

// ---- k62m (v1.3.5): a steps mission is checked on its outcome and the agent's action record, not step by step (Cheng 19 Dec) ----
// Replay of Ryzen 20261219T204911-steps step 2: the agent typed "Marina Bay Sands" into e56 and clicked the suggestion e1127 (both ok),
// said "Step done: yes", and the runner's look shows the start box by its label only (look() writes no box value), so the done-when
// could not be shown and the run stopped. The page is that check's own read (step check log, trimmed).
const OSIRIS_STEP_PAGE = [
  'page "OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, OSINT T"',
  'address "http://app.test:4173/?layers=maritime,satellites,cctv"',
  'button "Directions"',
  'button "Swap start and destination"',
  'tab "DRIVE"',
  'textbox "Choose a start"',
  'button "Clear choose a start"',
  'textbox "Choose a destination"',
  'button "START NAVIGATION"',
  'panel "via Keppel Road/吉宝路"',
  'panel "18 min"',
  'panel "8.1 km"',
  'panel "ZULU 12:53:25Z"',
];
const SET_START = { step_no: 1, instruction: "Set Marina Bay Sands as the starting point of the route", goal: "Marina Bay Sands is the route's start", done_when: "The route panel shows Marina Bay Sands as the start", kind: "once", way_hint: "agent" };
const SHOW_SUMMARY = { step_no: 2, instruction: "Show the route summary", goal: "the summary shows", done_when: 'the panel shows "18 min"', kind: "once", way_hint: "agent" };
const SET_SAID = 'I set Marina Bay Sands as the start of the route in OSIRIS, and the Directions panel\'s start box now reads "Marina Bay Sands".\n\nStep done: yes';

/**
 * A steps run whose agent may act on the page first (io.step: the runner's action record), in Supervisor (no question waits). cu10: `app`,
 * `open` and `steps` give a desktop app's run (its window pane) instead of OSIRIS.
 */
function stepRig(o: {
  said: string;
  acts?: Array<{ summary: string; action: string; outcome: string; ok?: boolean; tools?: string[] }>;
  page?: string[];
  mode?: string;
  app?: Record<string, unknown>;
  open?: () => Promise<{ pane_id: string; window_query?: { name: string; process?: string } }>;
  steps?: Array<Record<string, unknown>>;
}) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = {
    runTurn: async (req, io) => {
      turns.push(req);
      if (/Do ONLY this step now: Show the route summary/.test(req.text)) return { stop_reason: "end", text: "The summary reads 18 min. Step done: yes" };
      for (const a of o.acts ?? []) await io.step({ tools: ["pane_act"], ...a });
      return { stop_reason: "end", text: o.said };
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    pauseWaitMs: 50,
    host: { open: o.open ?? (async () => ({ pane_id: "pane-1" })), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:k62m",
    sender,
    steps: { look: async () => [...(o.page ?? OSIRIS_STEP_PAGE)] },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const lines = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return {
    turns,
    lines,
    blocked: () => sent.find((s) => s.kind === "task.blocked")?.payload,
    result: () => sent.find((s) => s.kind === "task.result")?.payload,
    run: async (): Promise<void> => {
      await runner.assign({
        task_id: "t1",
        run_id: "run-t1",
        mission_id: "mis-k62m",
        app_id: "app-1",
        app: o.app ?? { app_id: "app-1", source: "web", origin, name: "OSIRIS" },
        body: JSON.stringify({ mission_id: "mis-k62m", app_origin: origin, instruction: "do the steps", steps_meta: o.steps ?? [SET_START, SHOW_SUMMARY], ...(o.mode === "none" ? {} : { mode: o.mode ?? "supervisor" }) }),
      } as never);
      await runner.idle();
    },
  };
}
const TYPED_AND_PICKED = [
  { summary: "Clear the start box and type Marina Bay Sands", action: 'clicked e1084, then typed "Marina Bay Sands" into e56', outcome: "ok: batch: 2 of 2 steps done" },
  { summary: "Pick Marina Bay Sands suggestion as start", action: "clicked e1127", outcome: "ok: click e1127 (result ok)" },
];

test("k62m A+D (204911-steps replay): a step the page cannot show, done by the agent's own recorded actions, is not a stop: it goes on marked not fully checked", async () => {
  const r = stepRig({ said: SET_SAID, acts: TYPED_AND_PICKED });
  await r.run();
  const all = r.lines().join("\n");
  assert.equal(r.blocked(), undefined, all);
  assert.ok(r.lines().some((l) => /^Step 1 of 2 not fully checked: /.test(l)), all);
  assert.ok(!r.lines().some((l) => /trying a different way once|could not be confirmed/.test(l)), all);
  assert.ok(r.turns.some((t) => /Do ONLY this step now: Show the route summary/.test(t.text)), "step 2 ran");
  assert.equal(r.turns.length, 2, "no extra try at step 1");
  const res = r.result()?.["step_results"] as Array<Record<string, unknown>>;
  assert.match(String(res?.[0]?.["evidence"]), /not fully checked/);
});

test("k62m A+D: the same holds where a stuck step would ask the owner (no mode): no question for a step that is only not fully checked", async () => {
  const r = stepRig({ said: SET_SAID, acts: TYPED_AND_PICKED, mode: "none" });
  await r.run();
  assert.equal(r.blocked(), undefined, r.lines().join("\n"));
  assert.ok(!r.lines().some((l) => /^I stopped at step/.test(l)), r.lines().join("\n"));
});

test("k62m B: a step whose answer claims typing that the record does not show is a fabrication: it fails and says so", async () => {
  const r = stepRig({ said: 'I typed "Marina Bay Sands" into the start box and picked it from the list.\n\nStep done: yes', acts: [{ summary: "Read the page", action: "read the page", outcome: "ok" }] });
  await r.run();
  const all = r.lines().join("\n");
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed", all);
  assert.ok(r.lines().some((l) => /you said you typed "Marina Bay Sands", the record of your actions shows no such action/.test(l)), all);
  assert.ok(!r.turns.some((t) => /Do ONLY this step now: Show the route summary/.test(t.text)), "step 2 never ran");
});

test("k62m: the lenient path lets no lie through: 'Step done: yes' with no action at all, or the agent's own no, still stop", async () => {
  for (const [said, acts, page] of [
    [SET_SAID, [], OSIRIS_STEP_PAGE],
    ["I could not set the start.\n\nStep done: no", TYPED_AND_PICKED, OSIRIS_STEP_PAGE],
  ] as const) {
    const r = stepRig({ said, acts: [...acts], page: [...page] });
    await r.run();
    assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed", `${said}\n${r.lines().join("\n")}`);
    assert.ok(!r.lines().some((l) => /not fully checked/.test(l)), r.lines().join("\n"));
  }
});

// ---- v1.4.0 cu10 (design 7; k62m/k62n): a desktop step's desktop_act results are receipts in the run's action record ----
// wire_turns.ts hands the runner each tool call as { tools, summary (the tool's answer), action: actionWords(tool, args), outcome:
// outcomeWords(...), ok }; deskAct builds exactly that, so these tests hold the words progress.ts gives a desktop act to the claims.
const NOTEPAD_APP = { app_id: "app-np", source: "desktop", command: "notepad", name: "Notepad" };
const NOTEPAD_OPEN = async () => ({ pane_id: "desktop:200", window_query: { name: "Untitled - Notepad", process: "Notepad" } });
const WRITE_LIST = { step_no: 1, instruction: "Write the shopping list in Notepad", goal: "the list is in the editor", done_when: 'the editor holds "milk, eggs"', kind: "once", way_hint: "agent" };
// the node's desktop look (wire_learn.ts desktopLook): the window's controls by type and name, then the picture's hash line
const NOTEPAD_WINDOW = ['document "Text editor"', 'button "Add New Tab"', 'menuitem "Format"', "picture sha256:9f86d081884c7d65"];
const WRITE_SAID = 'I typed "milk, eggs" into the editor and clicked Format.\n\nStep done: yes';
function deskAct(args: Record<string, unknown>, ok: boolean, answer: string): { tools: string[]; summary: string; action: string; outcome: string; ok: boolean } {
  return { tools: ["desktop_act"], summary: answer, action: actionWords("desktop_act", args), outcome: outcomeWords("desktop_act", ok, answer), ok };
}
const DESK_TYPED = deskAct({ window: { name: "Notepad" }, verb: "setvalue", ref: "e2", value: "milk, eggs" }, true, "setvalue done on e2. Take a new desktop_snapshot before the next act: the refs moved on.");
const FORMAT = { window: { name: "Notepad" }, verb: "invoke", locator: { name: "Format", type: "MenuItem" } };
const DESK_FORMAT = deskAct(FORMAT, true, "verdict: delivered. invoke sent (UIA pattern). Sent is not proof: look again before you trust it. Take desktop_snapshot (or pass capture_after) before the next point act.");
const DESK_FORMAT_REFUSED = deskAct(FORMAT, false, "verdict: failed. user_active the owner used the keyboard or mouse in the last second; nothing was sent");

test("cu10: a desktop step's desktop_act results are its receipts: setvalue backs 'typed', an OK invoke on Format backs 'clicked Format', so the step goes on not fully checked", async () => {
  const logged: string[] = [];
  const write = loop.stepCheckLog.write;
  loop.stepCheckLog.write = (l) => void logged.push(l);
  try {
    const r = stepRig({ said: WRITE_SAID, acts: [DESK_TYPED, DESK_FORMAT], page: NOTEPAD_WINDOW, app: NOTEPAD_APP, open: NOTEPAD_OPEN, steps: [WRITE_LIST] });
    await r.run();
    const all = r.lines().join("\n");
    assert.equal(r.blocked(), undefined, all);
    assert.ok(r.lines().some((l) => /^Step 1 of 1 not fully checked: /.test(l)), all);
    assert.ok(r.lines().some((l) => l.includes('typed "milk, eggs" into e2 -> ok')), all);
    assert.ok(r.lines().some((l) => l.includes('clicked "Format" -> ok: delivered: invoke sent (UIA pattern)')), all);
    // the window picture's hash is evidence for the owner, never a page line the step check reads
    assert.ok(logged.length > 0, "the step was checked");
    assert.ok(logged.every((l) => !l.includes("picture sha256")), logged.join("\n"));
  } finally {
    loop.stepCheckLog.write = write;
  }
});

test("cu10: a failed desktop_act is no receipt: 'clicked Format' over a refused act is a fabrication; the OK setvalue still backs the typing", async () => {
  const r = stepRig({ said: WRITE_SAID, acts: [DESK_TYPED, DESK_FORMAT_REFUSED], page: NOTEPAD_WINDOW, app: NOTEPAD_APP, open: NOTEPAD_OPEN, steps: [WRITE_LIST] });
  await r.run();
  const all = r.lines().join("\n");
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed", all);
  assert.ok(r.lines().some((l) => /you said you clicked Format, the record of your actions shows no such action/.test(l)), all);
  assert.ok(!r.lines().some((l) => /you said you typed/.test(l)), all);
  assert.ok(r.lines().some((l) => l.includes('clicked "Format" -> failed: user_active')), all);
});

test("cu10: progress words name every desktop_act verb and its target (a locator's name, a ref, a picture point); a desktop read is 'read the window'", () => {
  const w = { window: { name: "Calculator" } };
  const words = (a: Record<string, unknown>): string => actionWords("desktop_act", { ...w, ...a });
  assert.equal(words({ verb: "invoke", locator: { name: "Save" } }), 'clicked "Save"');
  assert.equal(words({ verb: "invoke", locator: { id: "num7Button" } }), 'clicked the control "num7Button"');
  assert.equal(words({ verb: "click", ref: "e7" }), "clicked e7");
  assert.equal(words({ verb: "click", point: { x: 410, y: 310 } }), "clicked the point 410,310");
  assert.equal(words({ verb: "double_click", ref: "e7" }), "double-clicked e7");
  assert.equal(words({ verb: "right_click", ref: "e7" }), "right-clicked e7");
  assert.equal(words({ verb: "toggle", locator: { name: "Word wrap" } }), 'clicked "Word wrap" to switch it');
  assert.equal(words({ verb: "select", locator: { name: "Dark" } }), 'selected "Dark"');
  assert.equal(words({ verb: "expand", ref: "e3" }), "expanded e3");
  assert.equal(words({ verb: "collapse", ref: "e3" }), "collapsed e3");
  assert.equal(words({ verb: "focus", ref: "e3" }), "focused e3");
  assert.equal(words({ verb: "setvalue", ref: "e5", value: "42" }), 'typed "42" into e5');
  assert.equal(words({ verb: "type", text: "hello" }), 'typed "hello"');
  assert.equal(words({ verb: "type", text: "hello", point: { x: 5, y: 6 } }), 'typed "hello" into the point 5,6');
  assert.equal(words({ verb: "key", key: "ctrl+a" }), "pressed ctrl+a");
  assert.equal(words({ verb: "scroll", point: { x: 10, y: 20 }, dy: 3 }), "scrolled down at the point 10,20");
  assert.equal(words({ verb: "scroll", ref: "e9", dy: -2 }), "scrolled up at e9");
  assert.equal(words({ verb: "drag", point: { x: 1, y: 2 }, to: { x: 3, y: 4 } }), "dragged from the point 1,2 to the point 3,4");
  assert.equal(words({ verb: "zap", ref: "e1" }), 'called desktop_act with verb "zap", which it does not have');
  assert.equal(actionWords("desktop_snapshot", w), "read the window");
  assert.equal(outcomeWords("desktop_act", true, "verdict: delivered. click sent at 410,310 (window messages). Sent is not proof: look again before you trust it."), "ok: delivered: click sent at 410,310 (window messages)");
  assert.equal(outcomeWords("desktop_act", false, "verdict: route_refused. background_unavailable Calculator does not take background input. Try a UIA verb."), "failed: route_refused: background_unavailable Calculator does not take background input. Try a UIA verb.");
  assert.equal(outcomeWords("desktop_act", true, "invoke done on e12. Take a new desktop_snapshot before the next act: the refs moved on."), "ok: invoke done on e12. Take a new desktop_snapshot before the next act: the refs moved on.");
});
