// A minion runs each once step the best way (the way_hint skill, then the direct way, then the machine's
// agent on the page) and confirms the step's done-when from page structure. A step still unconfirmed after the agent's try pauses
// the task and asks the owner ONE plain question (Retry / Skip / Stop); nothing else runs meanwhile.
// Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { appOpenStep, appShownOnPage, chatOnlyStep, confirmDoneWhen, pictureOnlyStep, replyOf, specsOf, type StepPort, type StepSkillCall, type StepSkillResult } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";
import * as stepsMod from "./steps.ts";

const origin = "http://app.test:4173";

interface Rig {
  sent: Array<{ kind: string; payload: Record<string, unknown> }>;
  turns: MissionTurnRequest[];
  skillCalls: StepSkillCall[];
  blobs: string[];
  mr: ReturnType<typeof createMissionRunner>;
  runner: minion.TaskRunner;
  page: { lines: string[] };
  assign(body: Record<string, unknown>): Promise<void>;
}

function rig(o: {
  skill?: (c: StepSkillCall) => StepSkillResult | Promise<StepSkillResult>;
  agent?: (req: MissionTurnRequest, page: { lines: string[] }) => void;
  page?: string[];
  pauseWaitMs?: number;
}): Rig {
  const sent: Rig["sent"] = [];
  const turns: MissionTurnRequest[] = [];
  const skillCalls: StepSkillCall[] = [];
  const blobs: string[] = [];
  const page = { lines: o.page ?? ['textbox "Place: Singapore"'] };
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      o.agent?.(req, page);
      return { stop_reason: "end", text: "Worked on the page." };
    },
  };
  const steps: StepPort = {
    ...(o.skill ? { runSkill: async (c) => (skillCalls.push(c), o.skill!(c)) } : {}),
    look: async () => [...page.lines],
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
    ...(o.pauseWaitMs !== undefined ? { pauseWaitMs: o.pauseWaitMs } : {}),
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  return {
    sent, turns, skillCalls, blobs, mr, runner, page,
    assign: (body) =>
      runner.assign({
        task_id: "t1",
        run_id: "run-t1",
        mission_id: "mis-1",
        app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin, name: "Map" },
        body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, ...body }),
      } as never),
  };
}

const goStep = {
  step_no: 1,
  instruction: "Go to Changi Airport",
  goal: "Show Changi Airport on the map",
  done_when: "the map's place readout shows Changi",
  kind: "once",
  way_hint: { skill: "Go to [place]", inputs: { place: "Changi" } },
};
const liveStep = { step_no: 2, instruction: "Turn on Live Flights", goal: "Live Flights on", done_when: "the switch says ON and aircraft show", kind: "once", way_hint: "agent" };

const until = async (f: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (f()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(`timed out waiting for ${what}`);
};
const progress = (r: Rig): string[] => r.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
const questions = (r: Rig): string[] => progress(r).filter((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t));
const resultOf = (r: Rig): { step_results: Array<Record<string, unknown>>; summary: string } => JSON.parse(r.blobs.at(-1)!);

test("a once step uses its skill (with its inputs) and confirms; the agent is not asked", async () => {
  const r = rig({
    skill: async () => {
      r.page.lines = ['text "Place readout: Changi Airport"'];
      return { status: "done", message: "Done." };
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [goStep] });
  await r.runner.idle();
  assert.equal(r.skillCalls.length, 1);
  assert.equal(r.skillCalls[0]!.name, "Go to [place]");
  assert.deepEqual(r.skillCalls[0]!.inputs, { place: "Changi" });
  assert.equal(r.turns.length, 0, "no agent turn: the skill did the step");
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  const res = resultOf(r);
  assert.equal(res.step_results.length, 1);
  assert.equal(res.step_results[0]!["way"], "skill");
  assert.equal(res.step_results[0]!["confirmed"], true);
  assert.match(String(res.step_results[0]!["evidence"]), /Changi/);
});

test("a failing skill falls back to the agent on the page, and the agent's finish is confirmed", async () => {
  const r = rig({
    skill: async () => ({ status: "needs_agent", message: "A step could not be matched." }),
    agent: (_req, page) => {
      page.lines = ['text "Place readout: Changi Airport"'];
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [goStep] });
  await r.runner.idle();
  assert.equal(r.skillCalls.length, 1);
  assert.equal(r.turns.length, 1, "the agent took one turn");
  assert.match(r.turns[0]!.text, /Go to Changi Airport/);
  assert.match(r.turns[0]!.text, /place readout shows Changi/, "the agent is told the done-when");
  assert.ok(r.sent.some((s) => s.kind === "task.result"));
  const res = resultOf(r);
  assert.equal(res.step_results[0]!["way"], "agent");
  assert.deepEqual(res.step_results[0]!["tried"], ["skill", "agent"]);
  assert.equal(res.step_results[0]!["confirmed"], true);
});

test("a step still unconfirmed after the agent and its one extra try pauses the task with one plain question; nothing else runs", async () => {
  const r = rig({ skill: async () => ({ status: "done", message: "Done." }) });
  await r.assign({ instruction: "do the steps", steps_meta: [goStep, liveStep] });
  await until(() => questions(r).length === 1, "the owner's question");
  const q = questions(r)[0]!;
  assert.match(q, /step 1 of 2/i);
  assert.match(q, /Go to Changi Airport/);
  assert.match(q, /Singapore/, "it says what the page shows");
  assert.match(q, /Retry/);
  assert.equal(r.turns.length, 2, "the agent had its try on step 1 and the one extra try");
  assert.equal(r.skillCalls.length, 1, "the skill is not run again");
  // paused: no result, no block, step 2 never started
  await new Promise((res) => setTimeout(res, 40));
  assert.equal(r.sent.filter((s) => s.kind === "task.result" || s.kind === "task.blocked").length, 0);
  assert.equal(r.turns.length, 2);
  assert.equal(questions(r).length, 1, "asked once");
  // Stop ends the task blocked, naming the step
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "owner" }), "steered");
  await r.runner.idle();
  const blocked = r.sent.find((s) => s.kind === "task.blocked");
  assert.ok(blocked, "Stop ends the task blocked");
  assert.equal(blocked!.payload["step"], 1);
  assert.equal(r.turns.length, 2, "step 2 did not run");
});

test("Skip goes on to the next step; the skipped step is kept for the report", async () => {
  const r = rig({
    skill: async () => ({ status: "done", message: "Done." }),
    agent: (req, page) => {
      if (/Do ONLY this step now: Turn on Live Flights/.test(req.text)) page.lines = ['switch "Live Flights: ON"', 'img "aircraft"'];
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [goStep, liveStep] });
  await until(() => questions(r).length === 1, "the owner's question");
  await r.mr.steer({ task_id: "t1", text: "skip it", by: "owner" });
  await r.runner.idle();
  assert.equal(r.turns.length, 3, "two tries on step 1, one on step 2");
  const res = resultOf(r);
  assert.equal(res.step_results.length, 2);
  assert.equal(res.step_results[0]!["confirmed"], false);
  assert.equal(res.step_results[0]!["skipped"], true);
  assert.equal(res.step_results[1]!["confirmed"], true);
  assert.equal(res.step_results[1]!["way"], "agent");
});

test("Retry tries the same step again", async () => {
  let tries = 0;
  const r = rig({
    agent: (_req, page) => {
      tries++;
      if (tries === 3) page.lines = ['text "Place readout: Changi Airport"'];
    },
  });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...goStep, way_hint: "agent" }] });
  await until(() => questions(r).length === 1, "the owner's question");
  assert.equal(r.turns.length, 2, "the first try and the one extra try");
  await r.mr.steer({ task_id: "t1", text: "retry", by: "owner" });
  await r.runner.idle();
  assert.equal(r.turns.length, 3);
  assert.equal(resultOf(r).step_results[0]!["confirmed"], true);
});

test("an unclear reply keeps waiting; a pause nobody answers ends blocked so Continue still works", async () => {
  const r = rig({ pauseWaitMs: 60 });
  await r.assign({ instruction: "do the steps", steps_meta: [{ ...goStep, way_hint: "agent" }] });
  await until(() => questions(r).length === 1, "the owner's question");
  await r.mr.steer({ task_id: "t1", text: "hmm what?", by: "owner" });
  await r.runner.idle();
  const blocked = r.sent.find((s) => s.kind === "task.blocked");
  assert.ok(blocked, "after the wait the task ends blocked");
  assert.equal(r.turns.filter((t) => t.trigger !== "owner").length, 2, "the first try and the one extra try");
  assert.equal(blocked!.payload["step"], 1);
  assert.equal(blocked!.payload["steps"], 1);
});

test("a task without step details still runs as one agent turn (old plans)", async () => {
  const r = rig({ skill: async () => ({ status: "done", message: "x" }) });
  await r.assign({ instruction: "do the work", steps: ["one", "two"] });
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
  assert.equal(r.skillCalls.length, 0);
});

test("specsOf reads steps_meta (clean-up step left out), replyOf reads the owner's word", () => {
  const s = specsOf({ steps: ["Go", "Close apps"], cleanup_last: true, steps_meta: [{ step_no: 1, instruction: "Go" }, { step_no: 2, instruction: "Close apps" }] });
  assert.equal(s.length, 1);
  assert.equal(s[0]!.kind, "once");
  assert.equal(s[0]!.done_when, "Go", "done-when defaults to the instruction");
  assert.equal(replyOf("Please RETRY it"), "retry");
  assert.equal(replyOf("skip this one"), "skip");
  assert.equal(replyOf("stop"), "stop");
  assert.equal(replyOf("maybe"), undefined);
});

test("confirmDoneWhen needs the named place, switch state and things the page must show", () => {
  const page = ['switch "Live Flights: ON"', 'img "aircraft SQ321"'];
  assert.equal(confirmDoneWhen("the switch says ON and aircraft show", page).confirmed, true);
  assert.equal(confirmDoneWhen("the switch says ON and aircraft show", ['switch "Live Flights: OFF"']).confirmed, false);
  assert.equal(confirmDoneWhen("the map's place readout shows Changi", ['textbox "Place: Singapore"']).confirmed, false);
  assert.equal(confirmDoneWhen("the map's place readout shows Changi", ['textbox "Place: Changi Airport"']).confirmed, true);
  assert.equal(confirmDoneWhen("one aircraft is selected and its details show", []).confirmed, false);
});

// ---- chat-only steps (merged from steps_chat_only.test.ts) ----

const once = (instruction: string, done_when = "", goal = "") => ({ instruction, goal, done_when, kind: "once" as const });

test("the Changi run's last step is a chat-only step", () => {
  assert.equal(chatOnlyStep(once("Post the result in the chat: the flight number, the airline, the destination and a short summary of the track, and say plainly if no departing aircraft was found or if the feed was limited.", "a result line is posted in the chat")), true);
  assert.equal(chatOnlyStep(once("Report the findings to the owner in the mission chat")), true);
  assert.equal(chatOnlyStep(once("Summarise the result for the owner", "summary posted")), true);
});

test("app steps are not chat-only", () => {
  assert.equal(chatOnlyStep(once("Turn on Live Flights", "the Live Flights switch reads ON")), false);
  assert.equal(chatOnlyStep(once("Open the AI chat panel in God's Eye View", "the AI chat panel is open")), false);
  assert.equal(chatOnlyStep(once("Search for TGW684 and follow it", "the flight card shows TGW684")), false);
  assert.equal(chatOnlyStep({ ...once("Post a line in the chat at every check"), kind: "watch" }), false);
});

// ---- D109a: confirmDoneWhen coordinates and numbers (merged from steps_d109a.test.ts) ----

const CHANGI = "the view is at Changi, lat=1.3500 lon=103.9900";
const address = (lat: string, lon: string) => `address "http://127.0.0.1:4173/#lat=${lat}&lon=${lon}&alt=12000"`;
const SINGAPORE_PAGE = [`page "God's Eye View"`, `heading "What's here? SERANGOON, SINGAPORE"`, address("1.3644", "103.9915")];
const LONDON_ADDRESS = address("51.5007", "-0.1246");
const confirmed = (doneWhen: string, page: string[]) => confirmDoneWhen(doneWhen, page).confirmed;

test("a matching lat/lon pair in the address proves the place even when its name is not on the page", () => {
  assert.equal(confirmed(CHANGI, SINGAPORE_PAGE), true);
});

test("a London page does not confirm a view at Changi", () => {
  assert.equal(confirmed(CHANGI, [`page "God's Eye View"`, `heading "What's here? WESTMINSTER, LONDON"`, LONDON_ADDRESS]), false);
});

test("a coordinate with the wrong sign does not confirm", () => {
  assert.equal(confirmed(CHANGI, [...SINGAPORE_PAGE.slice(0, 2), address("1.3644", "-103.9915")]), false);
});

test("a coordinate more than 0.1 off with the name missing does not confirm", () => {
  assert.equal(confirmed(CHANGI, [...SINGAPORE_PAGE.slice(0, 2), address("1.5000", "103.9915")]), false);
  assert.equal(confirmed(CHANGI, [...SINGAPORE_PAGE.slice(0, 2), address("1.3644", "104.1500")]), false);
});

test("names all show and a number differs a little: confirmed, and the evidence says it differs", () => {
  const r = confirmDoneWhen("the panel reads Singapore, lat=1.9000 lon=103.9900", SINGAPORE_PAGE);
  assert.equal(r.confirmed, true);
  assert.match(r.evidence, /differ/i);
});

test("names show but the address is far away: not confirmed", () => {
  const page = [`page "God's Eye View"`, `heading "Flights from Singapore"`, LONDON_ADDRESS];
  assert.equal(confirmed("the map shows Singapore at lat=1.3500 lon=103.9900", page), false);
});

test("other numbers match by their leading digits", () => {
  assert.equal(confirmed("the altitude reads 35000 ft", [`text "Altitude 35,012 ft"`]), true);
});

test("a number that is clearly different does not confirm", () => {
  assert.equal(confirmed("the altitude reads 35000 ft", [`text "Altitude 12,000 ft"`]), false);
});

test("small counts stay exact", () => {
  assert.equal(confirmed("the list holds 12 aircraft", [`text "13 aircraft"`]), false);
  assert.equal(confirmed("the list holds 12 aircraft", [`text "12 aircraft"`]), true);
});

test("a switch state stays required when the coordinates match", () => {
  const doneWhen = "Live Flights is ON at lat=1.3500 lon=103.9900";
  assert.equal(confirmed(doneWhen, [...SINGAPORE_PAGE, `switch "Live Flights: OFF" [off]`]), false);
});

test("an id such as SQ321 stays exact", () => {
  assert.equal(confirmed("the panel shows flight SQ321", [`heading "Flight SQ322"`]), false);
  assert.equal(confirmed("the panel shows flight SQ321", [`heading "Flight SQ321"`]), true);
});

test("two apostrophes in a done-when are not read as a quoted phrase", () => {
  const page = [`page "God's Eye View"`, `heading "What's here? SERANGOON, SINGAPORE"`];
  assert.equal(confirmed("God's Eye View shows What's here for Singapore", page), true);
});

test("a quoted position is still a number, matched with the tolerance", () => {
  const doneWhen = `the address shows "lat=1.3500" and "lon=103.9900"`;
  assert.equal(confirmed(doneWhen, [`address "http://127.0.0.1:4173/#lat=1.3644&lon=103.9915"`]), true);
});

test("a position without lat/lon labels is matched against the address", () => {
  const doneWhen = "the view is at 1.3500, 103.9900";
  assert.equal(confirmed(doneWhen, [`address "http://127.0.0.1:4173/#lat=1.3644&lon=103.9915"`]), true);
  assert.equal(confirmed(doneWhen, [`address "http://127.0.0.1:4173/#lat=51.5007&lon=-0.1246"`]), false);
});

// ---- k62g: the load step on a page that shows the app's title (k62a M-A1-r1 / M-A3-r1) ----
const TITLE = 'page "OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, OSINT T"';

test("k62g appOpenStep: a Name the step gives is the app to open, with no app name known; a panel or layer is not", () => {
  const once = (instruction: string) => ({ instruction, kind: "once" as const });
  assert.equal(appOpenStep(once("Open OSIRIS and wait for the map to finish loading")), true);
  assert.equal(appOpenStep(once("Open OSIRIS at http://127.0.0.1:3000 and wait for it to load, saying in the chat each thing you do")), true);
  assert.equal(appOpenStep(once("Open the Directions panel")), false);
  assert.equal(appOpenStep(once("Open OSIRIS and turn on Live Flights")), false, "it also does something in the app");
  assert.equal(appOpenStep(once("open questions about the map")), false, "a plain word, not a Name");
});

test("k62g appShownOnPage: the title's site name, said as a word by the step, shows the app open; another site's title does not", () => {
  const words = "Open OSIRIS and wait for the map to finish loading The map is on screen and the page has finished loading";
  assert.equal(appShownOnPage([TITLE, 'panel "Page: OSIRIS — ..."'], {}, words), TITLE);
  assert.equal(appShownOnPage(['page "Example Domain"', 'address "https://example.com/"'], {}, words), undefined);
  assert.equal(appShownOnPage(['page "OSIRISX — maps"'], {}, words), undefined, "a whole word, not part of one");
});

test("k62g pictureOnlyStep: a done-when the map shows, never an ON/OFF state or a plain panel", () => {
  assert.equal(pictureOnlyStep({ done_when: "The map has moved to Gardens by the Bay" }), true);
  assert.equal(pictureOnlyStep({ done_when: "The map is on screen and the page has finished loading" }), true);
  assert.equal(pictureOnlyStep({ done_when: "The Live Flights layer is ON and the map shows aircraft" }), false);
  assert.equal(pictureOnlyStep({ done_when: "The details panel lists the callsign" }), false);
});

// k62m B: the claims an agent's reply makes (typed / clicked / picked / set / selected + a quoted or named target) and the record that backs them
type Rec = { text: string; action: string; ok: boolean };
const unbacked = (text: string, record: Rec[]): string[] => (stepsMod as unknown as { unbackedClaims: (t: string, r: Rec[]) => string[] }).unbackedClaims(text, record);
const rec = (summary: string, action: string, ok = true): Rec => ({ text: `${summary} ${action}`, action, ok });

test("k62m: a claimed action needs an OK action in the record with the same target, matched loosely", () => {
  const record = [rec("Clear the start box and type Marina Bay Sands", 'clicked e1084, then typed "Marina Bay Sands" into e56'), rec("Pick Marina Bay Sands suggestion as start", "clicked e1127")];
  assert.deepEqual(unbacked('I set Marina Bay Sands as the start, typed "marina bay sands" and picked **Marina Bay Sands**.', record), []);
  assert.deepEqual(unbacked('I typed "Singapore" into the start box.', record), ['typed "Singapore"']);
  assert.deepEqual(unbacked('I clicked "Swap start and destination".', record), ['clicked "Swap start and destination"']);
  assert.deepEqual(unbacked('I typed "Marina Bay Sands".', [rec("Type the start", 'typed "Marina Bay Sands" into e56', false)]), ['typed "Marina Bay Sands"'], "a failed action is no receipt");
  assert.deepEqual(unbacked("I selected Marina Bay Sands.", [rec("Read the page about Marina Bay Sands", "read the page")]), ["selected Marina Bay Sands"], "a read is no receipt for a click");
  assert.deepEqual(unbacked("Then I picked Marina Bay Sands.", record), [], "a name at the end of a sentence is the name without its full stop");
});

test("k62m: negations, states and what the page reads are not claims", () => {
  for (const t of [
    "I did not type anything and clicked nothing.",
    'Marina Bay Sands is already set as the start, so I didn\'t type it in again.',
    'The start box is set to "Marina Bay Sands"; the DRIVE tab is selected.',
    "Last time I typed the start and picked it from the suggestions.",
    'I will set "Sentosa" next.',
    'The page reads "typed Sentosa".',
  ]) assert.deepEqual(unbacked(t, []), [], t);
});
