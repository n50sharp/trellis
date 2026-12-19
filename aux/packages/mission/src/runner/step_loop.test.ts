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
