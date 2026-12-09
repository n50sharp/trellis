// R158 (CHANGELOG R158): the planner journal. A refused step with page evidence becomes a lesson in plain words; a try counts once;
// the owner's Skip (or "This was done") makes the app's own way of showing a step done a learned state the check accepts; a way that
// worked and then fails twice in a row is dropped; what a runner's chat line carries is read back; the owner's lesson routes on a real
// 127.0.0.1 server. Fixtures are the Changi runs of 7 Dec (r158_changi.test-util.ts). Real files in temp dirs.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import {
  CLEAR_PLANNER_CONFIRM,
  emptyPlanJournal,
  keepOnePerLesson,
  parsePlanJournal,
  PlanJournalStore,
  recordTry,
  stepTriesFromResults,
  stepTryFrom,
  type PlanJournal,
} from "./plan_journal.ts";
import { handlePlannerHttp } from "./plan_journal_http.ts";
import { learnedShown, lessonText, missingWords, pageLinesFor, type WayLesson, type WordsLesson } from "./plan_journal_words.ts";
import {
  APP,
  APP_FOLDER,
  APP_NAME,
  LIVE,
  LIVE_PAGE_69,
  LIVE_PAGE_76,
  RUN1_STEP1,
  run1Step1,
  run1Step3Refused,
  run1Step3Skipped,
  run3Step3Refused,
  SEARCH,
  SEARCH_FULL_PAGE,
  SEARCH_PAGE,
  SEARCH_SAID,
  SHOW_CMD,
  SHOW_HINT,
  stepTry,
} from "./r158_changi.test-util.ts";

const NOW = "2026-12-07T04:00:00.000Z";

function tmp(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-journal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const storeIn = (dir: string): PlanJournalStore => new PlanJournalStore(path.join(dir, "planner"), () => new Date(NOW));
const wordsOf = (j: Pick<PlanJournal, "lessons">): WordsLesson[] => j.lessons.filter((l): l is WordsLesson => l.kind === "words");
const waysOf = (j: Pick<PlanJournal, "lessons">): WayLesson[] => j.lessons.filter((l): l is WayLesson => l.kind === "way");
const LIVE_STEP = { instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when };

test("R158 (1): a mission's refused step with page evidence becomes a planner lesson naming what the app showed", (t) => {
  const dir = tmp(t);
  const store = storeIn(dir);
  // the runner sends the page lines about the step (pageLinesFor), not the whole page
  assert.deepEqual(pageLinesFor(SEARCH, SEARCH_FULL_PAGE), SEARCH_PAGE);
  assert.deepEqual(missingWords(SEARCH.done_when, SEARCH_PAGE), ["Changi", "Airport"]);

  const learned = store.record(run3Step3Refused(1));
  assert.ok(learned.some((l) => l.includes('did not show "Changi", "Airport"')), learned.join("\n"));

  const apps = store.lessonsFor([APP]);
  assert.equal(apps.length, 1);
  assert.equal(apps[0]!.app, APP);
  assert.equal(apps[0]!.app_name, APP_NAME);
  const words = apps[0]!.lessons.find((l) => l.kind === "words") as (WordsLesson & { text: string }) | undefined;
  assert.ok(words, JSON.stringify(apps[0]!.lessons));
  assert.equal(
    words.text,
    'the app did not show "Changi", "Airport" for "the map flies to Singapore Changi Airport" (refused 1 time); it showed: text "1.35N 103.99E"; text "Serangoon, Singapore"',
  );
  assert.deepEqual(words.missing, ["Changi", "Airport"]);
  assert.deepEqual(words.shown, SEARCH_PAGE);
  assert.equal(words.want, SEARCH.done_when);
  assert.equal(words.sure, true, "the agent said the app never writes the airport's name: sure after one refusal");
  assert.equal(words.accepted, undefined);
  const way = apps[0]!.lessons.find((l) => l.kind === "way") as (WayLesson & { text: string }) | undefined;
  assert.ok(way);
  assert.equal(way.text, 'the agent working on the page failed for "the map flies to Singapore Changi Airport" (1 time): the page does not name Changi Airport');
  assert.equal(apps[0]!.lessons[0]!.kind, "words", "a sure words lesson ranks before a failed way");

  // the planner skill on disk: SKILL.md in plain words (kept off the learned-skill lists) and the journal read back exactly
  const folder = path.join(dir, "planner", APP_FOLDER);
  const md = fs.readFileSync(path.join(folder, "SKILL.md"), "utf8");
  assert.match(md, /^planner_lessons: true$/m);
  assert.match(md, /^# Planning missions in God's Eye View$/m);
  assert.ok(md.includes(`- ${words.text}`), md);
  const j = JSON.parse(fs.readFileSync(path.join(folder, "references", "journal.json"), "utf8")) as PlanJournal;
  assert.equal(j.app, APP);
  assert.equal(j.entries.length, 1);
  assert.deepEqual(j.entries[0]!.page, SEARCH_PAGE);
  assert.equal(j.entries[0]!.said, SEARCH_SAID);
  // a new store on the same folder (the overlord restarted) has the same lessons
  assert.deepEqual(storeIn(dir).lessonsFor([APP]), apps);
  // another app has none
  assert.deepEqual(store.lessonsFor(["http://127.0.0.1:9999"]), []);
  // the same origin written with a path is the same app
  assert.equal(store.lessonsFor([`${APP}/map`]).length, 1);
});

test("R158: a refusal without page lines, or whose page shows every done-when word, makes no words lesson", () => {
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, { ...run3Step3Refused(1), page: [] });
  assert.equal(wordsOf(j).length, 0);
  recordTry(j, { ...run3Step3Refused(2), page: ['text "Singapore Changi Airport"'] });
  assert.equal(wordsOf(j).length, 0);
  assert.equal(waysOf(j)[0]!.failed, 2, "the way's failures are still counted");
});

test("R158: the same try recorded twice (chat line and task end) counts once; a later end of the step is a new try", (t) => {
  const j = emptyPlanJournal(APP, NOW);
  const once = run3Step3Refused(1);
  assert.notDeepEqual(recordTry(j, once), []);
  assert.deepEqual(recordTry(j, { ...once }), [], "seen before: nothing learned");
  assert.equal(j.entries.length, 1);
  assert.equal(wordsOf(j)[0]!.refused, 1);
  assert.equal(waysOf(j)[0]!.failed, 1);
  recordTry(j, run3Step3Refused(2));
  assert.equal(j.entries.length, 2);
  assert.equal(wordsOf(j)[0]!.refused, 2);
  assert.equal(wordsOf(j).length, 1, "the same words lesson, its count raised");

  const store = storeIn(tmp(t));
  assert.notDeepEqual(store.record(once), []);
  assert.deepEqual(store.record({ ...once, at: "2026-12-07T05:00:00.000Z" }), []);
  assert.equal(store.read(APP).entries.length, 1);
  assert.equal(wordsOf(store.read(APP))[0]!.refused, 1);
  // a try with no app is not recorded
  assert.deepEqual(store.record({ ...run3Step3Refused(3), app: "" }), []);
});

test("R158 (3): 'Live Flights: FALLBACK' with a count is accepted as on once the owner Skips the step", (t) => {
  const store = storeIn(tmp(t));
  store.record(run1Step3Refused());
  assert.deepEqual(store.learnedShows(APP, LIVE_STEP), [], "a refused page alone is not the step done");
  let words = wordsOf(store.read(APP));
  assert.equal(words.length, 1);
  assert.deepEqual(words[0]!.missing, ["ON"]);
  assert.equal(words[0]!.sure, false, "one refusal, nobody said so: not sure yet");
  assert.match(lessonText(words[0]!), /^the app did not show "ON" for "Live flights show over the map view" \(refused 1 time\); it showed: switch "Live Flights: FALLBACK"; text "76 aircraft"$/);

  // the owner's Skip on the paused question: the page was the step done
  store.record(run1Step3Skipped());
  words = wordsOf(store.read(APP));
  assert.equal(words.length, 1, "the same lesson");
  assert.equal(words[0]!.accepted, "skip");
  assert.equal(words[0]!.sure, true);
  assert.equal(
    lessonText(words[0]!),
    'the app shows "Live flights show over the map view" done as: switch "Live Flights: FALLBACK"; text "69 aircraft"; it does not show "ON", so never ask for that in done_when',
  );
  // the refusal was the check's words, not the way: the agent's failure is taken back (and the empty way lesson goes)
  assert.equal(waysOf(store.read(APP)).length, 0);

  const shows = store.learnedShows(APP, LIVE_STEP);
  assert.deepEqual(shows, [{ want: LIVE.done_when, shows: LIVE_PAGE_69 }]);
  // the same step reworded by a later plan (same goal) gets it too; another step and another app do not
  assert.equal(store.learnedShows(APP, { instruction: "Switch on the live flights layer", goal: "live flights show over the map" }).length, 1);
  assert.deepEqual(store.learnedShows(APP, { instruction: "Post the aircraft count in the chat", goal: "the owner reads the count", done_when: "a chat line gives the count" }), []);
  assert.deepEqual(store.learnedShows("http://127.0.0.1:9999", LIVE_STEP), []);

  // the check: FALLBACK with any count is on; OFF is not, and FALLBACK without a count is not
  assert.equal(learnedShown(shows, ['page "God\'s Eye View"', 'switch "Live Flights: FALLBACK"', 'text "81 aircraft"']), 'switch "Live Flights: FALLBACK"; text "81 aircraft"');
  assert.equal(learnedShown(shows, ['page "God\'s Eye View"', ...LIVE_PAGE_76]), 'switch "Live Flights: FALLBACK"; text "76 aircraft"');
  assert.equal(learnedShown(shows, ['switch "Live Flights: OFF"', 'text "69 aircraft"']), undefined);
  assert.equal(learnedShown(shows, ['switch "Live Flights: FALLBACK"']), undefined);
  assert.equal(learnedShown(undefined, LIVE_PAGE_69), undefined);
  assert.equal(learnedShown([], LIVE_PAGE_69), undefined);
});

test("R158 (3): the owner's 'This was done' (store.accept) also makes the refused page the learned state; only a words lesson can be accepted", (t) => {
  const store = storeIn(tmp(t));
  store.record(run1Step3Refused());
  const lessons = store.lessonsFor([APP])[0]!.lessons;
  const words = lessons.find((l) => l.kind === "words")!;
  const way = lessons.find((l) => l.kind === "way")!;
  assert.equal(store.accept(APP, way.id), false);
  assert.equal(store.accept(APP, "no-such-id"), false);
  assert.deepEqual(store.learnedShows(APP, LIVE_STEP), []);
  assert.equal(store.accept(APP, words.id), true);
  const after = wordsOf(store.read(APP))[0]!;
  assert.equal(after.accepted, "owner");
  assert.equal(after.sure, true);
  const shows = store.learnedShows(APP, LIVE_STEP);
  assert.deepEqual(shows, [{ want: LIVE.done_when, shows: LIVE_PAGE_76 }]);
  assert.ok(learnedShown(shows, LIVE_PAGE_69), "76 then 69 aircraft: the count changes, the state is the same");
  // an owner acceptance is not lowered to "skip" by a later Skip
  store.record(run1Step3Skipped());
  assert.equal(wordsOf(store.read(APP))[0]!.accepted, "owner");
});

test("R158: lineMatches positions within 0.1, words all there", () => {
  const shows = [{ want: SEARCH.done_when, shows: ['text "1.35N 103.99E"'] }];
  assert.ok(learnedShown(shows, ['text "1.36N 103.95E"']));
  assert.equal(learnedShown(shows, ['text "1.55N 103.99E"']), undefined, "0.2 degree away is another place");
  assert.equal(learnedShown(shows, ['heading "1.35N 103.99E"']), undefined, "a word missing");
});

test("R158 (5): a command that worked and then failed in two later missions is dropped; failing once keeps it", () => {
  const refused = (mission_id: string) =>
    stepTry({ mission_id, step: 1, outcome: "refused", ...RUN1_STEP1, way: { ...SHOW_CMD, inputs: { ...SHOW_CMD.inputs } }, used: "agent", tried: ["direct", "agent"], evidence: "the map stayed on the world view" });
  const cmd = (j: PlanJournal) => waysOf(j).find((l) => l.way.kind === "command");

  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, run1Step1("m-1"));
  assert.equal(cmd(j)?.worked, 1);
  assert.match(lessonText(cmd(j)!), /^for "Singapore Changi Airport and its runways are in view on the map" use the app command "Show in gods eye view" with area\.place="Singapore Changi Airport", area\.lat="1\.35", area\.lon="103\.99", area\.radius_km="30": it worked 1 time$/);
  recordTry(j, refused("m-2"));
  assert.equal(cmd(j)?.failed, 1, "refused once: kept");
  assert.equal(cmd(j)?.fails_in_row, 1);
  assert.match(lessonText(cmd(j)!), /it worked 1 time, failed 1$/);
  assert.deepEqual(j.dropped, []);
  const learned = recordTry(j, refused("m-3"));
  assert.equal(cmd(j), undefined, "failed twice in a row after it was learned: dropped");
  assert.ok(learned.some((l) => /^dropped the app command "Show in gods eye view" .* it failed twice in a row$/.test(l)), learned.join("\n"));
  assert.equal(j.dropped.length, 1);
  assert.match(j.dropped[0]!.text, /use the app command "Show in gods eye view".*\(dropped: it failed 2 times in a row after it was learned\)$/);

  // a success in between resets the count: two failures that are not in a row keep the way
  const k = emptyPlanJournal(APP, NOW);
  recordTry(k, run1Step1("m-1"));
  recordTry(k, refused("m-2"));
  recordTry(k, run1Step1("m-3"));
  recordTry(k, refused("m-4"));
  assert.deepEqual([cmd(k)?.worked, cmd(k)?.failed, cmd(k)?.fails_in_row], [2, 2, 1]);
  assert.deepEqual(k.dropped, []);

  // a way that never worked is never dropped (it is shown as failed; the planner is told not to use it)
  const n = emptyPlanJournal(APP, NOW);
  recordTry(n, refused("m-1"));
  recordTry(n, refused("m-2"));
  assert.equal(cmd(n)?.failed, 2);
  assert.match(lessonText(cmd(n)!), /^the app command "Show in gods eye view" .* failed for ".*" \(2 times\): the map stayed on the world view$/);
});

test("R158 (5): the dropped list reaches the owner through the store, and Delete removes a dropped entry too", (t) => {
  const store = storeIn(tmp(t));
  const refused = (mission_id: string) => stepTry({ mission_id, step: 1, outcome: "refused", ...RUN1_STEP1, way: { ...SHOW_CMD }, used: "agent", tried: ["direct", "agent"], evidence: "no answer" });
  store.record(run1Step1("m-1"));
  store.record(refused("m-2"));
  store.record(refused("m-3"));
  const app = store.lessonsFor([APP])[0]!;
  assert.equal(app.dropped.length, 1);
  assert.ok(!app.lessons.some((l) => l.kind === "way" && l.way.kind === "command"));
  assert.equal(store.remove(APP, app.dropped[0]!.id), true);
  assert.deepEqual(store.lessonsFor([APP])[0]!.dropped, []);
});

test("R158: stepTryFrom reads the runner's step_try off a task.progress payload, and nothing without one", () => {
  const step_try = {
    step: 3,
    seq: 2,
    app: APP,
    app_name: APP_NAME,
    instruction: SEARCH.instruction,
    goal: SEARCH.goal,
    done_when: SEARCH.done_when,
    way: { kind: "agent" },
    used: "agent",
    tried: ["agent"],
    outcome: "refused",
    evidence: "the page does not name Changi Airport",
    page: SEARCH_PAGE,
    said: SEARCH_SAID,
  };
  const payload = { task_id: "t-9", run_id: "run-9", mission_id: "m-run3", text: "I stopped at step 3 of 5 ...", step_try };
  assert.deepEqual(stepTryFrom(payload, { nowIso: NOW }), {
    mission_id: "m-run3",
    task_id: "t-9",
    run_id: "run-9",
    step: 3,
    seq: 2,
    app: APP,
    app_name: APP_NAME,
    instruction: SEARCH.instruction,
    goal: SEARCH.goal,
    done_when: SEARCH.done_when,
    way: { kind: "agent" },
    used: "agent",
    tried: ["agent"],
    outcome: "refused",
    evidence: "the page does not name Changi Airport",
    page: SEARCH_PAGE,
    said: SEARCH_SAID,
    at: NOW,
  });
  // the command way and its inputs come through
  const cmd = stepTryFrom({ ...payload, step_try: { ...step_try, way: { kind: "command", name: SHOW_CMD.name, inputs: SHOW_CMD.inputs }, used: "direct", outcome: "confirmed" } }, { nowIso: NOW });
  assert.deepEqual(cmd?.way, SHOW_CMD);
  assert.equal(cmd?.used, "direct");
  // what the overlord knows of the task fills what the payload leaves out
  const filled = stepTryFrom({ task_id: "t-9", step_try: { ...step_try, app: undefined, app_name: undefined } }, { app: APP, app_name: "GEV", mission_id: "m-k", nowIso: NOW });
  assert.equal(filled?.mission_id, "m-k");
  assert.equal(filled?.app, APP);
  assert.equal(filled?.app_name, "GEV");
  // nothing to record
  assert.equal(stepTryFrom({ task_id: "t-9", mission_id: "m-1", text: "Step 3 of 5: ..." }, { nowIso: NOW }), undefined);
  assert.equal(stepTryFrom({ ...payload, step_try: "x" }, { nowIso: NOW }), undefined);
  assert.equal(stepTryFrom({ ...payload, step_try: { ...step_try, outcome: "maybe" } }, { nowIso: NOW }), undefined);
  assert.equal(stepTryFrom({ ...payload, step_try: { ...step_try, instruction: "" } }, { nowIso: NOW }), undefined);
  assert.equal(stepTryFrom({ ...payload, step_try: { ...step_try, step: "3" } }, { nowIso: NOW }), undefined);
  assert.equal(stepTryFrom({ ...payload, task_id: undefined }, { nowIso: NOW }), undefined);
  assert.equal(stepTryFrom({ task_id: "t-9", step_try: { ...step_try, app: undefined } }, { nowIso: NOW }), undefined, "no mission, no app");
  // a way it cannot read is the agent; a used it cannot read is none
  const odd = stepTryFrom({ ...payload, step_try: { ...step_try, way: { kind: "teleport" }, used: "magic" } }, { nowIso: NOW });
  assert.deepEqual(odd?.way, { kind: "agent" });
  assert.equal(odd?.used, "none");
});

test("R158: an older machine's step results stand for its confirmed, doubted and skipped steps (not one a step_try already brought)", () => {
  const rows = [
    { step_no: 1, task_id: "t1", instruction: RUN1_STEP1.instruction, goal: RUN1_STEP1.goal, done_when: RUN1_STEP1.done_when, way_hint: SHOW_HINT },
    { step_no: 2, task_id: "t1", instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, way_hint: "agent" },
    { step_no: 3, task_id: "t1", instruction: "Read the aircraft list", way_hint: "agent" },
    { step_no: 4, task_id: "t2", instruction: "Another machine's step" },
    { step_no: 5, task_id: "t1", instruction: "Clean up: close the apps this mission opened" },
  ];
  const results = [
    { step: 1, instruction: RUN1_STEP1.instruction, way: "direct", tried: ["direct"], confirmed: true, evidence: "on Changi" },
    { step: 2, instruction: LIVE.instruction, way: "agent", tried: ["agent"], confirmed: false, evidence: "OFF", skipped: true },
    { step: 3, instruction: "Read the aircraft list", way: "agent", tried: ["agent"], confirmed: false, evidence: "nothing" },
  ];
  const p = { mission_id: "m-1", task_id: "t1", app: APP, app_name: APP_NAME, nowIso: NOW, heard: new Set<string>() };
  const tries = stepTriesFromResults(p, rows, results, (i) => /^clean up/i.test(i));
  assert.deepEqual(tries.map((x) => [x.step, x.outcome]), [[1, "confirmed"], [2, "skipped"]], "an unconfirmed step is not a try here");
  assert.deepEqual(tries[0]!.way, SHOW_CMD);
  assert.equal(tries[0]!.goal, RUN1_STEP1.goal);
  assert.equal(tries[0]!.done_when, RUN1_STEP1.done_when);
  assert.equal(tries[0]!.used, "direct");
  assert.deepEqual(tries[1]!.way, { kind: "agent" });
  // a step a step_try already brought is left out
  const heard = stepTriesFromResults({ ...p, heard: new Set(["t1/1"]) }, rows, results, (i) => /^clean up/i.test(i));
  assert.deepEqual(heard.map((x) => x.step), [2]);
  // and recorded, the confirmed command is a way that worked
  const j = emptyPlanJournal(APP, NOW);
  for (const x of tries) recordTry(j, x);
  assert.equal(waysOf(j).find((l) => l.way.kind === "command")?.worked, 1);
});

async function serve(t: TestContext, store: PlanJournalStore | null) {
  const srv = http.createServer((req, res) => {
    void handlePlannerHttp(store, req, res).then((done) => {
      if (!done) res.writeHead(418).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${base}${p}`, { method, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
  };
}

test("R158: GET / delete / accept / clear the planner's lessons over HTTP (real 127.0.0.1 server)", async (t) => {
  const store = storeIn(tmp(t));
  store.record(run1Step1());
  store.record(run1Step3Refused());
  const call = await serve(t, store);
  const LESSONS = "/mission/api/planner/lessons";

  const list = await call("GET", LESSONS);
  assert.equal(list.status, 200);
  assert.equal(list.body.apps.length, 1);
  assert.equal(list.body.apps[0].app, APP);
  assert.equal(list.body.apps[0].app_name, APP_NAME);
  const lessons = list.body.apps[0].lessons as Array<{ id: string; kind: string; text: string; way?: { kind: string } }>;
  assert.ok(lessons.every((l) => typeof l.text === "string" && l.text.length > 0 && typeof l.id === "string"));
  const cmdId = lessons.find((l) => l.kind === "way" && l.way?.kind === "command")!.id;
  const wordsId = lessons.find((l) => l.kind === "words")!.id;
  assert.equal(lessons[0]!.id, cmdId, "the way that worked is listed first");

  assert.equal((await call("GET", "/mission/api/learn/skills")).status, 418, "another route is not answered");
  assert.equal((await call("POST", LESSONS, {})).status, 405);
  assert.equal((await call("GET", `${LESSONS}/delete`)).status, 405);
  assert.equal((await call("POST", `${LESSONS}/delete`, "not json")).status, 400);
  assert.equal((await call("POST", `${LESSONS}/delete`, {})).status, 400, "no id");

  // accept: only a words lesson
  const wrong = await call("POST", `${LESSONS}/accept`, { app: APP, id: cmdId });
  assert.equal(wrong.status, 404);
  assert.deepEqual(store.learnedShows(APP, LIVE_STEP), []);
  const ok = await call("POST", `${LESSONS}/accept`, { app: APP, id: wordsId });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.accepted, wordsId);
  assert.deepEqual(store.learnedShows(APP, LIVE_STEP), [{ want: LIVE.done_when, shows: LIVE_PAGE_76 }]);

  // delete: one lesson by its id (the app may be left out)
  assert.equal((await call("POST", `${LESSONS}/delete`, { app: APP, id: "nope" })).status, 404);
  const del = await call("POST", `${LESSONS}/delete`, { id: cmdId });
  assert.equal(del.status, 200);
  assert.equal(del.body.deleted, cmdId);
  const after = await call("GET", LESSONS);
  assert.ok(!after.body.apps[0].lessons.some((l: { id: string }) => l.id === cmdId));
  assert.ok(after.body.apps[0].lessons.some((l: { id: string }) => l.id === wordsId));

  // clear: only with the exact words
  const no = await call("POST", `${LESSONS}/clear`, { confirm: "yes" });
  assert.equal(no.status, 400);
  assert.ok(String(no.body.error.message).includes(CLEAR_PLANNER_CONFIRM));
  assert.ok((await call("GET", LESSONS)).body.apps[0].lessons.length > 0, "nothing deleted");
  const cleared = await call("POST", `${LESSONS}/clear`, { confirm: CLEAR_PLANNER_CONFIRM });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.cleared, 1);
  const empty = await call("GET", LESSONS);
  assert.deepEqual(empty.body.apps[0].lessons, []);
  assert.equal(empty.body.apps[0].app_name, APP_NAME, "the app keeps its name");

  // a machine that does not plan answers 404 (the page then hides the section)
  const none = await serve(t, null);
  const gone = await none("GET", LESSONS);
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error.code, "E_NOT_FOUND");
});

// ---- v1.1.0 C15 (docs/78-v110-design.md 5.4 point 5): the dropped list holds one entry per lesson ----

test("C15: a way learned, dropped, learned and dropped again leaves one dropped entry for that lesson (the newest)", () => {
  const refused = (mission_id: string) =>
    stepTry({ mission_id, step: 1, outcome: "refused", ...RUN1_STEP1, way: { ...SHOW_CMD, inputs: { ...SHOW_CMD.inputs } }, used: "agent", tried: ["direct", "agent"], evidence: "the map stayed on the world view" });
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, run1Step1("m-1"));
  const id = waysOf(j).find((l) => l.way.kind === "command")!.id;
  recordTry(j, refused("m-2"));
  recordTry(j, refused("m-3"));
  assert.equal(j.dropped.length, 1, "dropped once");
  assert.equal(j.dropped[0]!.id, id);
  // learned again (same goal, same way: the same lesson id), then dropped again
  recordTry(j, run1Step1("m-4"));
  assert.equal(waysOf(j).find((l) => l.way.kind === "command")?.id, id, "the same lesson id comes back");
  recordTry(j, refused("m-5"));
  recordTry(j, refused("m-6"));
  assert.equal(waysOf(j).find((l) => l.way.kind === "command"), undefined, "dropped again");
  assert.equal(j.dropped.filter((d) => d.id === id).length, 1, "one dropped entry per lesson id");
  assert.equal(j.dropped.length, 1);
  assert.match(j.dropped[0]!.text, /\(dropped: it failed 2 times in a row after it was learned\)$/);
});

test("C15: keepOnePerLesson keeps the first (newest) entry of each id", () => {
  const out = keepOnePerLesson([{ id: "a", at: "2" }, { id: "a", at: "1" }, { id: "b" }] as Array<{ id: string; at?: string }>);
  assert.deepEqual(out, [{ id: "a", at: "2" }, { id: "b" }]);
  assert.deepEqual(keepOnePerLesson([]), []);
});

test("C15: parsePlanJournal returns one dropped entry per lesson id from a journal written with copies", () => {
  const raw = JSON.stringify({
    v: 1,
    app: APP,
    updated_at: NOW,
    entries: [],
    lessons: [],
    seen: [],
    dropped: [
      { id: "a", text: "newest copy", at: "3" },
      { id: "b", text: "other", at: "2" },
      { id: "a", text: "older copy", at: "1" },
    ],
  });
  const j = parsePlanJournal(raw, APP, NOW);
  assert.deepEqual(j.dropped.map((d) => d.id), ["a", "b"]);
  assert.equal(j.dropped[0]!.text, "newest copy");
});
