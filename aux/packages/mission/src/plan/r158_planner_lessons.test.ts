// R158 (2): the next plan for the same app and goal uses the way that worked and words done_when the way the app shows it. The planner's
// lessons come from a real PlanJournalStore fed with the Changi runs of 7 Dec (learn/r158_changi.test-util.ts): run 1 put the map on Changi
// with the app command "Show in gods eye view"; run 3 typed into the search box and was refused three times because the app never writes
// "Changi Airport". The prompt, planQuality and the one repair turn are the real ones; the planner's answers come from a fake runTurn.
// R161 (Cheng 7 Dec: "The planning outputs are too restrictive ... I only want the planning to give a more general guideline") changed (2) on
// purpose: the lessons are GUIDANCE in the prompt only. planQuality no longer sends a plan back for using a way that failed, for not using the
// way that worked, or for done_when words the app does not show: the agent works the step out (the journal still learns from how steps go).
// Also (3) fan-out: a started step carries the app's learned "shows done" lines (steps_meta done_shows), and the runner reads them back.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { PlanJournalStore } from "../learn/plan_journal.ts";
import {
  APP,
  LIVE,
  LIVE_PAGE_69,
  run1Step1,
  run1Step3Refused,
  run1Step3Skipped,
  run3Step3Refused,
  SHOW_HINT,
  SHOW_INPUTS,
} from "../learn/r158_changi.test-util.ts";
import { specsOf } from "../runner/steps.ts";
import { missionStart, type TasksPort } from "./fanout.ts";
import { missionPlan, type MissionRecord, type MissionStepRow, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, planMission, planningPrompt, planQuality, type PlanStep } from "./turn.ts";

const OBJECTIVE = "Identify any aircraft leaving Singapore Changi Airport and track it in the God Eye View app that is attached.";

function missions(rows: MissionStepRow[] = [], state = "draft"): MissionsPort & { planned: Array<Record<string, unknown>>; said: string[]; m: MissionRecord } {
  const m: MissionRecord = { mission_id: "m-1", objective: OBJECTIVE, success_criteria: ["an aircraft leaving Changi is tracked"], apps: [APP], constraints: [], state, plan_revision: 0 };
  const self = {
    m,
    planned: [] as Array<Record<string, unknown>>,
    said: [] as string[],
    get: () => ({ mission: { ...m }, tasks: rows.map((r) => ({ ...r })) }),
    async transition(p: { to: string }) {
      m.state = p.to;
    },
    async record(kind: string, p: Record<string, unknown>) {
      if (kind === "mission_planned") self.planned.push(p);
    },
    async say(_id: string, text: string) {
      self.said.push(text);
    },
  };
  return self;
}
const status = async () => ({ nodes: [{ node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });

function journal(t: TestContext, ...tries: Array<ReturnType<typeof run1Step1>>): PlanJournalStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-plan-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new PlanJournalStore(path.join(dir, "planner"));
  for (const x of tries) store.record(x);
  return store;
}
/** The journal after the Changi runs: the command worked in run 1, the search box was refused three times in run 3. */
const changi = (t: TestContext): PlanJournalStore => journal(t, run1Step1(), run3Step3Refused(1), run3Step3Refused(2), run3Step3Refused(3));

const deps = (m: MissionsPort, store: PlanJournalStore | null) => ({
  missions: m,
  fleetStatus: status,
  log: () => {},
  ...(store ? { plannerLessons: (apps: string[]) => store.lessonsFor(apps) } : {}),
});
const ctxOf = (store: PlanJournalStore | null): Promise<PlanContext> => missionPlan(deps(missions(), store), { mission_id: "m-1" });

const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };
/** The run-3 way: the agent types the place into the search box, and done_when asks for the airport by name. */
const BAD_STEP = {
  ...on,
  instruction: "Type Singapore Changi Airport into the map's search box and submit it so the map flies there",
  goal: "the map flies to Singapore Changi Airport",
  done_when: "The search result names Singapore Changi Airport",
  way_hint: "agent",
};
/** The way that worked, and a done_when in the app's own words. */
const GOOD_STEP = {
  ...on,
  instruction: "Put Singapore Changi Airport in view with the app's own Show in gods eye view command",
  goal: "the map shows Singapore Changi Airport",
  done_when: "The position readout shows 1.35N 103.99E",
  way_hint: SHOW_HINT,
};
const HINT_TEXT = `{"skill":"command:Show in gods eye view","inputs":{"area.place":"Singapore Changi Airport","area.lat":"1.35","area.lon":"103.99","area.radius_km":"30"}}`;
const WAY_TEXT = 'the app command "Show in gods eye view" with area.place="Singapore Changi Airport", area.lat="1.35", area.lon="103.99", area.radius_km="30"';
const plan = (step: Record<string, unknown>): string => JSON.stringify({ steps: [step] });
const parsed = (text: string, ctx: PlanContext): PlanStep[] => {
  const p = parsePlanReply(text, ctx);
  assert.ok(p.ok, p.ok ? "" : p.error);
  return p.steps;
};

test("R158 (2): the planning prompt lists the app's lessons, with the way_hint of the way that worked", async (t) => {
  const store = changi(t);
  const ctx = await ctxOf(store);
  assert.equal(ctx.planner_lessons?.length, 1);
  assert.equal(ctx.planner_lessons![0]!.app, APP);
  const prompt = planningPrompt(ctx);
  assert.match(prompt, /What earlier missions taught you about these apps/);
  assert.ok(prompt.includes(`  app God's Eye View (${APP}):`), prompt);
  assert.ok(prompt.includes(`    - for "Singapore Changi Airport and its runways are in view on the map" use ${WAY_TEXT}: it worked 1 time [way_hint ${HINT_TEXT}]`), prompt);
  assert.ok(prompt.includes('the app did not show "Changi", "Airport" for "the map flies to Singapore Changi Airport" (refused 3 times); it showed: text "1.35N 103.99E"; text "Serangoon, Singapore"'), prompt);
  assert.ok(prompt.includes('the agent working on the page failed for "the map flies to Singapore Changi Airport" (3 times)'), prompt);
  assert.match(prompt, /a way that worked may be given as way_hint \(its inputs set to this mission's values\); do not give a way that failed/);
  assert.match(prompt, /guidance only/);
  // the way that worked comes first among the lessons
  const first = prompt.split("\n").find((l) => l.startsWith("    - "));
  assert.ok(first?.includes("use the app command"), first);

  // nothing learned, or a journal that cannot be read: the prompt says nothing about lessons and planning works
  const none = planningPrompt(await ctxOf(null));
  assert.doesNotMatch(none, /What earlier missions taught you/);
  const broken = await missionPlan({ ...deps(missions(), null), plannerLessons: () => { throw new Error("disk gone"); } }, { mission_id: "m-1" });
  assert.equal(broken.planner_lessons, undefined);
  // lessons of another app are not read for this mission
  const other = journal(t, { ...run1Step1(), app: "http://127.0.0.1:9999" });
  assert.equal((await ctxOf(other)).planner_lessons, undefined);
});

test("R161: planQuality never sends a plan back for a way or a done_when the lessons dislike (guidance only)", async (t) => {
  const ctx = await ctxOf(changi(t));
  // the run-3 way (typing into the search box, asking for 'Changi Airport' by name) is planned as it is
  assert.equal(planQuality(parsed(plan(BAD_STEP), ctx), ctx), undefined);
  assert.equal(planQuality(parsed(plan(GOOD_STEP), ctx), ctx), undefined);
  assert.equal(planQuality(parsed(plan({ ...GOOD_STEP, done_when: "The location readout names Singapore Changi Airport" }), ctx), ctx), undefined);
  // a way that failed twice and never worked: also not sent back
  const failedTwice = await ctxOf(journal(t, run3Step3Refused(1, "m-a"), run3Step3Refused(1, "m-b")));
  assert.equal(planQuality(parsed(plan(BAD_STEP), failedTwice), failedTwice), undefined);
});

test("R161: planMission takes the first answer at once (one planning turn, no repair), whatever the lessons say about its way", async (t) => {
  const store = changi(t);
  const m = missions();
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m, store), runTurn: async (r) => (prompts.push(r.prompt), { text: plan(BAD_STEP) }) }, "m-1");
  assert.equal(out.state, "planned");
  assert.equal(prompts.length, 1, "no repair turn: nothing here adds detail or a way back");
  assert.ok(prompts[0]!.includes(`[way_hint ${HINT_TEXT}]`), "the way that worked is still offered to the planner in the prompt");
  const steps = m.planned[0]!.steps as PlanStep[];
  assert.equal(steps.length, 1);
  assert.equal(steps[0]!.way_hint, "agent");
  assert.equal(steps[0]!.done_when, "The search result names Singapore Changi Airport");
});

function fakeTasks(): TasksPort & { created: Array<Record<string, unknown>> } {
  const self = {
    created: [] as Array<Record<string, unknown>>,
    async create(p: Parameters<TasksPort["create"]>[0]) {
      const id = `t-${self.created.length + 1}`;
      self.created.push({ ...p, task_id: id });
      return { task: { task_id: id }, created: true };
    },
  };
  return self;
}

const LIVE_ROWS: MissionStepRow[] = [
  { step_no: 1, task_id: null, assignee: "minion:n_eff", app_origin: APP, instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, kind: "once", way_hint: "agent", criterion_refs: [1] },
  { step_no: 2, task_id: null, assignee: "minion:n_eff", app_origin: APP, instruction: "Post the aircraft count in the chat", goal: "the owner reads the aircraft count", done_when: "a chat line gives the aircraft count", kind: "once", way_hint: "agent", criterion_refs: [1] },
] as MissionStepRow[];

test("R158 (3): a started step carries how the app showed it done before (steps_meta done_shows), and the runner reads it back", async (t) => {
  const store = journal(t, run1Step3Refused(), run1Step3Skipped());
  const tasks = fakeTasks();
  const asked: Array<{ app: string; instruction: string }> = [];
  await missionStart(
    { missions: missions(LIVE_ROWS, "planned"), fleetStatus: status, tasks, learnedShows: (app, step) => (asked.push({ app, instruction: step.instruction }), store.learnedShows(app, step)) } as never,
    { mission_id: "m-1" },
  );
  assert.equal(tasks.created.length, 1);
  const body = JSON.parse(String(tasks.created[0]!.body)) as { steps_meta: Array<Record<string, unknown>> };
  assert.deepEqual(body.steps_meta[0]!.done_shows, [{ want: LIVE.done_when, shows: LIVE_PAGE_69 }]);
  assert.equal(body.steps_meta[1]!.done_shows, undefined, "a step with another goal gets none");
  assert.ok(asked.length >= 2 && asked.every((a) => a.app === APP), JSON.stringify(asked));
  const specs = specsOf(body);
  assert.deepEqual(specs[0]!.done_shows, [{ want: LIVE.done_when, shows: LIVE_PAGE_69 }]);
  assert.equal(specs[1]!.done_shows, undefined);

  // without the journal, or when it throws, the steps start as before
  for (const learnedShows of [undefined, () => { throw new Error("journal unreadable"); }]) {
    const t2 = fakeTasks();
    await missionStart({ missions: missions(LIVE_ROWS, "planned"), fleetStatus: status, tasks: t2, ...(learnedShows ? { learnedShows } : {}) } as never, { mission_id: "m-1" });
    const b2 = JSON.parse(String(t2.created[0]!.body)) as { steps_meta: Array<Record<string, unknown>> };
    assert.ok(b2.steps_meta.every((s) => s.done_shows === undefined));
  }
});
