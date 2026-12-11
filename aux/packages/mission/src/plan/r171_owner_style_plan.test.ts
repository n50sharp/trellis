// R171 (Cheng 8 Dec 2026, verbatim): "As i said it mostly the plan that cased the problem. It tell the agent to do the wrong things."
// His own Changi plan (7 Dec): "use skill if available. Step 1: Open http://127.0.0.1:42003. Wait for the loading to complete. Step 2: Zoom to
// Singapore Changi Airport, Step 3: Type show live flights over Singapore. Step 4: select any of the aircraft around Singapore and track it."
// and "everytime you type something in to God Eye View you need to type enter after that".
// Tonight's plans (docs/e2e-ryzen/2026-12-07/plans-tonight.md) added "bring up its data layers panel" from a skill name, put the skill
// "Type [place] ... without submitting" on the place step, used the background command "Aircraft in area" as the way to pick the aircraft
// (nothing on screen) and never carried the owner's chat words. Here: the Ryzen skill list shape (11 app commands, the page skills), a fake
// planner that answers tonight's plan, and the REAL planner (prompt, parse, plan card, lessons). GEV is named only in this test.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createChatApprovals } from "../assist/approvals.ts";
import { assistChatFile, moveLegacyAssistHistory, readAssistChatsSync } from "../assist/assist.ts";
import { PlanJournalStore, emptyPlanJournal, recordTry, rankedLessons, type StepTry } from "../learn/plan_journal.ts";
import { lessonText, type WayLesson } from "../learn/plan_journal_words.ts";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { ownerChatNotes } from "./owner_change.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, planMission, planningPrompt, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft around Singapore Changi Airport and track the aircraft for 10 mins. Use the God Eye View app that is attached and its skills.";
const TYPE_SKILL = "Type [place] into the app's location search box, without submitting";
const LAYERS_SKILL = "Open the app's data layers panel on the God's Eye View page";

const cmd = (name: string, tool: string, inputs: string[], answers: string[], goal: string): AbilitySkill => ({ name, inputs: [], goal, status: "working", command: { tool, inputs, reads_only: true, answers } });
const AREA = ["area.place", "area.lat", "area.lon", "area.radius_km"];
/** The shape of God's Eye View's skill list on Ryzen (8 Dec): 11 app commands and the page skills learned by exploring. */
const RYZEN_SKILLS: AbilitySkill[] = [
  cmd("Aircraft in area", "aircraft_in_area", ["area.lat", "area.lon", "area.radius_km"], ["id", "callsign", "lat", "lon", "altitude_m", "on_ground", "vertical_rate_mps", "time"], "Lists the aircraft inside an area (command)"),
  cmd("Show in gods eye view", "show_in_gods_eye_view", AREA, ["url"], "Opens the app's view of a place or a thing, so the map shows it"),
  cmd("Get aircraft track", "get_aircraft_track", ["icao24"], ["points", "time", "lat", "lon", "altitude_m"], "Recent positions of one aircraft (command)"),
  cmd("Get aircraft info", "get_aircraft_info", ["icao24", "callsign"], ["aircraft", "route", "operator"], "The type, operator and route of one aircraft (command)"),
  cmd("Search places", "search_places", ["query"], ["name", "lat", "lon"], "Finds places by name (command)"),
  cmd("Ships in area", "ships_in_area", AREA, ["mmsi", "name", "lat", "lon"], "Lists the ships inside an area (command)"),
  cmd("Satellites overhead", "satellites_overhead", AREA, ["norad_id", "name"], "Lists the satellites over a place (command)"),
  cmd("Earthquakes in area", "earthquakes_in_area", AREA, ["magnitude", "time"], "Lists recent earthquakes inside an area (command)"),
  cmd("Weather at place", "weather_at_place", AREA, ["temp_c", "wind"], "The weather at a place (command)"),
  cmd("Airport info", "airport_info", ["code"], ["name", "lat", "lon"], "Facts about one airport (command)"),
  cmd("Get flight route", "get_flight_route", ["callsign"], ["from", "to"], "Where one flight comes from and goes to (command)"),
  { name: TYPE_SKILL, inputs: ["place"], goal: "The location search box holds the place and its suggestions are open", status: "working", way: "clicks", examples: { place: "Taipei" } },
  { name: LAYERS_SKILL, inputs: [], goal: "The data layers panel is open with its layer switches", status: "working", way: "clicks" },
  { name: "Turn on live flights over the map view", inputs: [], goal: "The Live Flights layer switch says ON", status: "working", way: "clicks" },
  { name: "Clear the map", inputs: [], goal: "Removes every mark", status: "not_working", way: "clicks" },
];

function missions(text = "Track flights around Changi."): MissionsPort & { planned: Array<Record<string, unknown>> } {
  const m: MissionRecord = { mission_id: "m-1", text, objective: OBJECTIVE, success_criteria: ["an aircraft around Changi is tracked for 10 minutes"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  const self = {
    planned: [] as Array<Record<string, unknown>>,
    get: () => ({ mission: { ...m }, tasks: [] }),
    async transition(p: { to: string }) {
      m.state = p.to;
    },
    async record(kind: string, p: Record<string, unknown>) {
      if (kind === "mission_planned") self.planned.push(p);
    },
  };
  return self;
}
const status = async () => ({ nodes: [{ node_id: "n_loc", name: "n-local", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const deps = (m: MissionsPort = missions(), extra: Record<string, unknown> = {}) => ({ missions: m, fleetStatus: status, log: () => {}, appAbilities: collectAppAbilities(async () => ({ skills: RYZEN_SKILLS })), ...extra });
const ctxOf = (extra: Record<string, unknown> = {}): Promise<PlanContext> => missionPlan(deps(missions(), extra) as never, { mission_id: "m-1" });

const on = { assignee: "minion:n_loc", app_origin: APP, criterion_refs: [1] };
/** Tonight's approved plan r10 (plans-tonight.md), as the planner answered it. */
const TONIGHT = JSON.stringify({
  steps: [
    { ...on, instruction: "Open God's Eye View and bring up its data layers panel so the map is ready", way_hint: { skill: LAYERS_SKILL, inputs: {} } },
    { ...on, instruction: "Put Singapore Changi Airport in view on the map", way_hint: { skill: TYPE_SKILL, inputs: { place: "Singapore Changi Airport" } } },
    { ...on, instruction: "Turn the live aircraft layer on so aircraft are drawn over the airport" },
    {
      ...on,
      instruction: "Find an aircraft around Changi that is airborne and climbing away, and pick the lowest one",
      way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30", pick: "on_ground=false; vertical_rate_mps>0; lowest altitude_m" } },
    },
    { ...on, instruction: "Follow that same aircraft for ten minutes, reading its track every thirty seconds", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@id" } } },
  ],
});
const skillOf = (s: PlanStep): string => (s.way_hint && typeof s.way_hint === "object" ? s.way_hint.skill : "");

test("R171: tonight's Changi answer becomes the owner's kind of plan: no invented data-layers step, no type-without-submit skill on the place step, no background command as the way to pick without showing it", async () => {
  const m = missions();
  const out = await planMission({ ...deps(m), runTurn: async () => ({ text: TONIGHT }) } as never, "m-1");
  assert.equal(out.state, "planned");
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.equal(steps.length, 5, "no step is added or lost");
  // 1. nothing from a skill name the objective never asked for
  for (const s of steps) assert.doesNotMatch(`${s.instruction} ${s.goal ?? ""} ${s.done_when ?? ""}`, /data layers/i, s.instruction);
  assert.match(steps[0]!.instruction, /^Open God's Eye View$/);
  assert.notEqual(skillOf(steps[0]!), LAYERS_SKILL);
  // 2. the place step never gets a skill that types without submitting (the map never moves)
  assert.match(steps[1]!.instruction, /Singapore Changi Airport in view/);
  assert.notEqual(skillOf(steps[1]!), TYPE_SKILL);
  for (const s of steps) assert.notEqual(skillOf(s), TYPE_SKILL);
  // 3. R173: a find/select step never takes the background data command (R171 kept it with "show it selected on the app's screen").
  // R176: except on an app with its own show command (this list has "Show in gods eye view"): the runner takes the pick only from current data and
  // shows it on the screen with that command, so the find step keeps the read, with no words added (a canvas-only map has no other way)
  assert.equal(skillOf(steps[3]!), "command:Aircraft in area");
  assert.doesNotMatch(steps[3]!.instruction, /show it selected/);
  for (const s of steps.filter((x) => skillOf(x) === "command:Aircraft in area" && x !== steps[3])) assert.fail(`another step took the data command: ${s.instruction}`);
  assert.equal(steps[2]!.instruction, "Turn the live aircraft layer on so aircraft are drawn over the airport");
  assert.equal(steps[4]!.kind, "watch");
  // the card the owner approves
  const chat = createChatApprovals({ runApprovals: null, decide: async () => {} });
  const card = chat.postPlan({ mission_id: "m-1", revision: 1, title: "Changi", steps }).approval.summary;
  console.log(`R171 Changi plan card (tonight's answer, after the planner's checks):\n${card}`);
  assert.doesNotMatch(card, /data layers|Type \[place\]/);
});

test("R171/R176: a zoom step never takes a data command; a select step takes it only with the app's show command; a show step takes the app's view command", async () => {
  const ctx = await ctxOf();
  const answer = JSON.stringify({
    steps: [
      { ...on, instruction: "Zoom to Singapore Changi Airport", way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30" } } },
      { ...on, instruction: "Select any aircraft around Singapore", way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30" } } },
      { ...on, instruction: "Put Singapore in view", way_hint: { skill: "command:Show in gods eye view", inputs: { "area.place": "Singapore" } } },
    ],
  });
  const p = parsePlanReply(answer, ctx);
  assert.ok(p.ok, p.ok ? "" : p.error);
  assert.equal(skillOf(p.steps[0]!), "", "a data command does not zoom the map");
  // R176: the app has its own show command, so the select step keeps the read (the runner shows the current pick with the show command)
  assert.equal(skillOf(p.steps[1]!), "command:Aircraft in area", "a current read shown with the app's show command selects on a canvas-only map");
  assert.equal(p.steps[1]!.instruction, "Select any aircraft around Singapore");
  assert.equal(skillOf(p.steps[2]!), "command:Show in gods eye view", "the app's own view command is a visible way");
});

test("R171: the owner's own 4-step plan passes unchanged (R161 short plans kept)", async () => {
  const ctx = await ctxOf();
  const owner = JSON.stringify({
    steps: [
      { ...on, instruction: "Open http://127.0.0.1:42003 and wait for the loading to complete", way_hint: "agent" },
      { ...on, instruction: "Zoom to Singapore Changi Airport", way_hint: { skill: "command:Show in gods eye view", inputs: { "area.place": "Singapore Changi Airport" } } },
      { ...on, instruction: "Type show live flights over Singapore and press Enter", way_hint: "agent" },
      { ...on, instruction: "Select any of the aircraft around Singapore and track it for 10 minutes", kind: "watch", every_s: 30, for_min: 10 },
    ],
  });
  const p = parsePlanReply(owner, ctx);
  assert.ok(p.ok, p.ok ? "" : p.error);
  assert.deepEqual(
    p.steps.map((s) => s.instruction),
    ["Open http://127.0.0.1:42003 and wait for the loading to complete", "Zoom to Singapore Changi Airport", "Type show live flights over Singapore and press Enter", "Select any of the aircraft around Singapore and track it for 10 minutes"],
  );
  assert.equal(skillOf(p.steps[1]!), "command:Show in gods eye view");
});

test("R171: a refused first answer cannot bring the type-without-submit skill back through the repair (keepFirstSkills)", async () => {
  // refused: step 2 names its hint in a form nobody can read (R172: an unknown skill name no longer refuses); the repair drops the hint of step 1, keepFirstSkills would give it back
  const first = JSON.stringify({ steps: [{ ...on, instruction: "Put Singapore Changi Airport in view on the map", way_hint: { skill: TYPE_SKILL, inputs: { place: "Changi" } } }, { ...on, instruction: "x", way_hint: "use the search box" }] });
  const answers = [first, JSON.stringify({ steps: [{ ...on, instruction: "Put Singapore Changi Airport in view on the map" }] })];
  const out = await planMission({ ...deps(), runTurn: async () => ({ text: answers.shift()! }) } as never, "m-1");
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.equal(skillOf(steps[0]!), "");
});

test("R171: the planning prompt carries the owner's planning rules", async () => {
  const prompt = planningPrompt(await ctxOf());
  assert.match(prompt, /Steps come only from the objective and the owner's words/);
  assert.match(prompt, /Never add a step, or a part of a step, because a skill or a command exists/);
  assert.match(prompt, /press Enter/);
  assert.match(prompt, /A command that only reads data is never the way to find, pick or select something/);
  assert.match(prompt, /types or fills a box without submitting never goes on a place, search or show step/);
  assert.match(prompt, /When unsure, leave way_hint out/);
  assert.match(prompt, /"any" means any one/);
  assert.doesNotMatch(prompt, /first a step that finds it with a command/);
});

/** The owner's Agent Chat with the mission selected (chat session -> messages), from test-m2-plan-change-assist.json (an old assist.json;
 * R200 F9 keeps each chat in its own file under assist-chats/, read back whole with readAssistChatsSync). */
const HISTORY = {
  "assist-operate-m-1": [
    { msg_id: "a1o", role: "owner", text: "why i not seeing the changes in the canvas?", at: "2026-12-07T15:40:45Z" },
    { msg_id: "a1", role: "agent", text: "overlord: Checked again ...", at: "2026-12-07T15:41:40Z" },
    { msg_id: "a2o", role: "owner", text: "zoom to singapore", at: "2026-12-07T15:41:47Z" },
    { msg_id: "a3o", role: "owner", text: "everytime you type something in to God Eye View you need to type enter after that", at: "2026-12-07T15:48:39Z" },
    { msg_id: "a4o", role: "owner", text: "/stop", at: "2026-12-07T15:49:00Z" },
    { msg_id: "a5o", role: "owner", text: "what is the weather?", side: true, at: "2026-12-07T15:50:00Z" },
  ],
  "assist-operate-m-1-1a2b3c4d": [
    { msg_id: "a6o", role: "owner", text: "going to rerun the mission again. Use zoom to Singapore as a mean to place Singapore in the view and type show live flights over Singapore to show live flights", at: "2026-12-07T16:10:54Z" },
    { msg_id: "a7o", role: "owner", text: "zoom to singapore", at: "2026-12-07T16:11:00Z" },
  ],
  "assist-operate-m-2": [{ msg_id: "b1o", role: "owner", text: "zoom to paris", at: "2026-12-07T16:00:00Z" }],
  "assist-operate": [{ msg_id: "c1o", role: "owner", text: "open the app", at: "2026-12-07T16:00:00Z" }],
};
const NOTES = [
  "zoom to singapore",
  "everytime you type something in to God Eye View you need to type enter after that",
  "going to rerun the mission again. Use zoom to Singapore as a mean to place Singapore in the view and type show live flights over Singapore to show live flights",
];

test("R171 / R170: the owner's Agent Chat instructions for the mission are read (questions, commands, side notes and other missions left out)", () => {
  assert.deepEqual(ownerChatNotes(HISTORY, "m-1"), NOTES);
  assert.deepEqual(ownerChatNotes(HISTORY, "m-2"), ["zoom to paris"]);
  assert.deepEqual(ownerChatNotes({}, "m-1"), []);
  assert.deepEqual(ownerChatNotes(undefined, "m-1"), []);
});

/** R200 F9: the fixture as the owner's machine has it after the update: the old assist.json moved into one file per chat. */
async function chatFiles(t: TestContext): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r171-chats-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "assist.json"), JSON.stringify(HISTORY));
  await moveLegacyAssistHistory(dir);
  assert.ok(!fs.existsSync(path.join(dir, "assist.json")));
  for (const sid of Object.keys(HISTORY)) assert.ok(fs.existsSync(assistChatFile(dir, sid)), sid);
  return dir;
}

test("R171 + R200 F9: the same instructions are read from the per-chat files", async (t) => {
  const dir = await chatFiles(t);
  assert.deepEqual(ownerChatNotes(readAssistChatsSync(dir), "m-1"), NOTES);
  assert.deepEqual(ownerChatNotes(readAssistChatsSync(dir), "m-2"), ["zoom to paris"]);
});

test("R171 / R170: the owner's chat instructions reach the planner in the top owner block, and are kept as the app's owner lessons", async (t) => {
  const dir = await chatFiles(t);
  const kept: Array<{ apps: string[]; notes: string[] }> = [];
  const prompts: string[] = [];
  const m = missions();
  const out = await planMission(
    {
      ...deps(m, { ownerNotes: (id: string) => ownerChatNotes(readAssistChatsSync(dir), id), rememberOwner: (apps: string[], said: { notes: string[] }) => void kept.push({ apps, notes: said.notes }) }),
      runTurn: async (r: { prompt: string }) => (prompts.push(r.prompt), { text: TONIGHT }),
    } as never,
    "m-1",
  );
  assert.equal(out.state, "planned");
  const p = prompts[0]!;
  assert.match(p, /The owner told you in Agent Chat how to do this mission/);
  assert.ok(p.indexOf("type enter after that") >= 0 && p.indexOf("type enter after that") < p.indexOf("Objective:"), "the owner's chat words come before the objective");
  assert.ok(p.indexOf("type enter after that") < p.indexOf("Apps' abilities"));
  assert.deepEqual(kept, [{ apps: [APP], notes: NOTES }]);
});

const tmp = (t: TestContext): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r171-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const commandTry = (n: number): StepTry => ({
  mission_id: "m-0",
  task_id: "t-0",
  run_id: `r-${n}`,
  step: 1,
  app: APP,
  app_name: "God's Eye View",
  instruction: "Read the live flights near Changi",
  goal: "Read the live flights near Changi",
  done_when: "the answer lists flights",
  way: { kind: "command", name: "Aircraft in area", inputs: {} },
  used: "direct",
  tried: ["direct"],
  outcome: "confirmed",
  evidence: "answered",
  at: `2026-12-07T1${n}:00:00Z`,
});

test("R171: an owner chat instruction is the app's top planner lesson and outranks learned lessons in the prompt", async (t) => {
  const store = new PlanJournalStore(tmp(t));
  store.record(commandTry(1));
  store.record(commandTry(2));
  assert.equal(store.rememberOwner(APP, [{ text: NOTES[1]!, from: "chat" }, { text: "Step 2: use Go to Singapore Changi Airport", from: "change" }]), 2);
  assert.equal(store.rememberOwner(APP, [{ text: NOTES[1]!, from: "chat" }]), 0, "the same words are one lesson");
  const lessons = store.lessonsFor([APP]);
  assert.equal(lessons[0]!.lessons[0]!.kind, "owner");
  assert.match(lessons[0]!.lessons[0]!.text, /^the owner said: "everytime you type something in to God Eye View you need to type enter after that"$/);
  const ctx = await ctxOf({ plannerLessons: (apps: string[]) => store.lessonsFor(apps) });
  const prompt = planningPrompt(ctx);
  const ownerAt = prompt.indexOf('the owner said: "everytime you type');
  assert.ok(ownerAt > 0, prompt);
  assert.match(prompt, /What the owner told you about these apps/);
  assert.ok(ownerAt < prompt.indexOf("What earlier missions taught you"), "the owner's lessons come before the learned ones");
  // they survive in the planner skill the owner reads, first
  assert.match(fs.readFileSync(path.join(store.dir, fs.readdirSync(store.dir)[0]!, "SKILL.md"), "utf8"), /# Planning missions in God's Eye View\n\n- the owner said: /);
});

test("R171: a place-step 'worked' from a skill confirmed before the strict check is not a way to recommend; one confirmed now is", () => {
  const old: WayLesson = { id: "l1", kind: "way", goal: "Put Singapore Changi Airport in view on the map", way: { kind: "skill", name: TYPE_SKILL, inputs: { place: "Singapore Changi Airport" } }, worked: 3, failed: 0, fails_in_row: 0, updated_at: "2026-12-07T16:22:25Z" };
  assert.doesNotMatch(lessonText(old), /^for ".*" use /);
  assert.match(lessonText(old), /not proof/);
  // in the planning prompt: no way_hint to copy
  const ctx = { mission: { mission_id: "m", objective: OBJECTIVE, success_criteria: [], scope: null, apps: [APP], time_window: null, constraints: [], interests: [], state: "draft", plan_revision: 0 }, allowed_apps: [APP], minions: [], planner_lessons: [{ app: APP, lessons: [old] }] } as PlanContext;
  assert.doesNotMatch(planningPrompt(ctx), /\[way_hint \{"skill":"Type \[place\]/);
  // ranked after the trusted ones
  const command: WayLesson = { ...old, id: "l2", goal: "Read the live flights", way: { kind: "command", name: "Aircraft in area", inputs: {} }, worked: 1, updated_at: "2026-12-01T00:00:00Z" };
  assert.deepEqual(rankedLessons({ lessons: [old, command] }).map((l) => l.id), ["l2", "l1"]);
  // a place step confirmed by a skill from now on (the R168 place check) counts
  const j = emptyPlanJournal(APP, "2026-12-08T00:00:00Z");
  recordTry(j, { ...commandTry(3), instruction: old.goal, goal: old.goal, done_when: "the map shows Changi", way: old.way, used: "skill", tried: ["skill"] });
  const fresh = j.lessons.find((l) => l.kind === "way") as WayLesson;
  assert.match(lessonText(fresh), /^for "Put Singapore Changi Airport in view on the map" use the skill/);
});
