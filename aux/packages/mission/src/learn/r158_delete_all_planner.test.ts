// R158 (4): "delete all learned skills" (R141 learn/delete_all.ts) does not delete the planner's lessons: they live in
// <stateDir>/planner, outside the skills folder. Only the owner's exact words ("delete all planner lessons") clear them. The real
// delete-all path: a real LearnService on the node's real skills store (aux-node wire_learn.ts learnStorePort, SkillStore in a temp
// state dir) with the node's real backup; a real PlanJournalStore in the same state dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { backupLearnedSkills, learnStorePort } from "../../../aux-node/src/wire_learn.ts";
import { SHARED_SKILLS_ENV } from "../../../skills/src/skills.ts";
import { deleteAllLearned } from "./delete_all.ts";
import { CLEAR_PLANNER_CONFIRM, PlanJournalStore } from "./plan_journal.ts";
import { APP, APP_FOLDER, APP_NAME, run1Step1, run1Step3Refused, run1Step3Skipped, run3Step3Refused } from "./r158_changi.test-util.ts";
import { LearnService } from "./service.ts";
import { buildSkillText, skillId } from "./skillfile.ts";
import type { LearnedSkillData } from "./types.ts";

const LEARNED_APP = { name: APP_NAME, origin: APP };

/** "This machine learned a skill": its folder in <stateDir>/skills, as the node's store keeps it. */
function learn(stateDir: string, name: string, button: string): string {
  const id = skillId(LEARNED_APP, name);
  const data: LearnedSkillData = {
    v: 1,
    app: LEARNED_APP,
    name,
    start_url: `${APP}/`,
    steps: [{ kind: "click", target: { role: "button", name: button } }],
    goal: { text: name, objective: name },
    inputs: [],
    test: { status: "working", at: "2026-12-07T00:00:00.000Z" },
  } as LearnedSkillData;
  const file = path.join(stateDir, "skills", id, "SKILL.md");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildSkillText(data, { id }));
  return id;
}

const read = (f: string): string => fs.readFileSync(f, "utf8");

test("R158 (4): delete all learned skills leaves the planner lessons; only 'delete all planner lessons' clears them", async (t) => {
  const env = process.env[SHARED_SKILLS_ENV];
  delete process.env[SHARED_SKILLS_ENV];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-delall-"));
  t.after(() => {
    if (env !== undefined) process.env[SHARED_SKILLS_ENV] = env;
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  const skillsDir = path.join(stateDir, "skills");
  const plannerDir = path.join(stateDir, "planner");
  fs.mkdirSync(skillsDir, { recursive: true });

  // the planner learned from the Changi runs
  const planner = new PlanJournalStore(plannerDir);
  planner.record(run1Step1());
  planner.record(run1Step3Refused());
  planner.record(run1Step3Skipped());
  planner.record(run3Step3Refused(1));
  const before = planner.lessonsFor([APP]);
  assert.equal(before.length, 1);
  assert.ok(before[0]!.lessons.length >= 3, JSON.stringify(before[0]!.lessons.map((l) => l.text)));
  const journalFile = path.join(plannerDir, APP_FOLDER, "references", "journal.json");
  const skillFile = path.join(plannerDir, APP_FOLDER, "SKILL.md");
  const journalText = read(journalFile);
  const skillText = read(skillFile);
  // the planner skill is not inside the skills folder
  assert.ok(path.relative(skillsDir, plannerDir).startsWith(".."), "the planner folder is outside <stateDir>/skills");

  // two learned skills, on the node's real store
  const a = learn(stateDir, "show live flights", "Live Flights");
  const b = learn(stateDir, "go to changi", "Search");
  const svc = new LearnService({
    panes: { view: async () => assert.fail("no pane"), app: () => null, exec: async () => ({ ok: false, error: "no pane" }) },
    store: learnStorePort({ stateDir, append: async () => {} }),
    backup: (ids) => backupLearnedSkills(stateDir, ids, new Date("2026-12-07T06:00:00Z")),
  });
  assert.deepEqual((await svc.list()).map((s) => s.id).sort(), [a, b].sort(), "the store lists the learned skills, not the planner skill");

  const r = await deleteAllLearned(svc, { scope: "here" });
  assert.deepEqual(r.deleted.sort(), [a, b].sort());
  assert.deepEqual(await svc.list(), []);
  assert.ok(!fs.existsSync(path.join(r.backup, "planner")), "the backup is of the skills only");

  // the planner's lessons are still there, byte for byte
  assert.equal(read(journalFile), journalText);
  assert.equal(read(skillFile), skillText);
  assert.deepEqual(new PlanJournalStore(plannerDir).lessonsFor([APP]), before);
  assert.equal(new PlanJournalStore(plannerDir).learnedShows(APP, { instruction: "Turn the live flights layer on over the map view.", goal: "Live flights show over the map view" }).length, 1);

  // a stray clear never deletes them
  assert.throws(() => planner.clear("wrong"), /say "delete all planner lessons"/);
  assert.throws(() => planner.clear(undefined), /delete all planner lessons/);
  assert.throws(() => planner.clear("Delete all planner lessons"), /delete all planner lessons/, "the exact words");
  assert.deepEqual(planner.lessonsFor([APP]), before);

  // a skill learned after, then the planner cleared: the skill stays, the lessons go
  const c = learn(stateDir, "show weather", "Weather");
  assert.equal(planner.clear(CLEAR_PLANNER_CONFIRM), 1);
  const cleared = planner.lessonsFor([APP]);
  assert.equal(cleared.length, 1);
  assert.deepEqual(cleared[0]!.lessons, []);
  assert.deepEqual(cleared[0]!.dropped, []);
  assert.equal(cleared[0]!.app_name, APP_NAME);
  assert.deepEqual(planner.learnedShows(APP, { instruction: "Turn the live flights layer on over the map view.", goal: "Live flights show over the map view" }), []);
  assert.deepEqual((await svc.list()).map((s) => s.id), [c]);
  assert.match(read(skillFile), /\(nothing learned yet\)/);
});
