// v1.1.0 C3b: "delete all learned skills" (R152) forgets what an app's exploring skill remembers as covered. The app is matched
// by the explore skill's app_name, which in the Agent Skills form sits under `metadata` (skills/src/spec.ts liftMetadata), so
// wire_learn.ts reads it through the skills loader, not a top-level line. A learned skill and an explore skill in the new form.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readUsage, toSpecForm, usageFile } from "@trellis/skills";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { buildSkillText, deriveGoal, skillId, type LearnedSkillData } from "../../mission/src/learn/index.ts";
import { exploreSkillId, exploreSkillText, JOURNAL_FILE, journalKey, parseMethod, type Journal } from "../../mission/src/learn/explore_skill.ts";
import { agentLearn, createLearnWiring, learnStorePort, type LearnPaneController } from "./wire_learn.ts";

const ORIGIN = "http://gev.test:8080";
const APP = { name: "Flights app", origin: ORIGIN };
const hint = (h: Record<string, unknown>): string => `wl1:${JSON.stringify(h)}`;
const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("C3b: delete all forgets the covered items of an explore skill whose app_name is under metadata", async () => {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-c3b-"));
  const ctl: LearnPaneController = { list: () => [], get: () => undefined };
  const approvals = createRunApprovals();
  const w = createLearnWiring({ controller: ctl, downloadWaitMs: 5, stateDir: state, append: async () => {}, settleMs: 0, approvals, mode: () => "advisor", machine: () => "effibit01", closePollMs: 20, newSkillTestMs: 0, agentApprovalWaitMs: 5_000 })!;
  assert.ok(w);
  try {
    const skills = path.join(state, "skills");
    const steps = [{ kind: "navigate" as const, url: `${ORIGIN}/help` }];
    const data: LearnedSkillData = { v: 1, app: APP, name: "show help", start_url: `${ORIGIN}/map`, steps, goal: deriveGoal("show help", steps) };
    const learned = skillId(APP, "show help");
    fs.mkdirSync(path.join(skills, learned), { recursive: true });
    fs.writeFileSync(path.join(skills, learned, "SKILL.md"), buildSkillText(data, { form: "spec" }));

    const ex = exploreSkillId(APP);
    const exText = toSpecForm(exploreSkillText(APP, ex, parseMethod(undefined))).text;
    assert.doesNotMatch(exText, /^app_name:/m, "the explore skill's app_name sits under metadata");
    assert.match(exText, /^ +app_name: "Flights app"$/m);
    fs.mkdirSync(path.join(skills, ex, "references"), { recursive: true });
    fs.writeFileSync(path.join(skills, ex, "SKILL.md"), exText);
    const item = (name: string, last: "covered" | "failed") => ({ name, kind: "feature" as const, last, runs: 1, first_run: 1, last_run: 1, ways: [] });
    const journal: Journal = { v: 1, app: APP.name, runs: 1, updated_at: "2026-12-09T00:00:00.000Z", items: { [journalKey("feature", "Help")]: { ...item("Help", "covered"), skill: learned }, [journalKey("feature", "Layers")]: item("Layers", "failed") } };
    fs.writeFileSync(path.join(skills, ex, JOURNAL_FILE), JSON.stringify(journal));

    const yes = agentLearn({ action: "start", agent_id: "coder", pane_id: "*", app_name: hint({ delete_all: true }) }) as Promise<{ deleted: string[] }>;
    for (let i = 0; i < 200 && approvals.pending().length < 1; i++) await nap(5);
    approvals.decide(approvals.pending()[0]!.id, "approve", "owner");
    assert.deepEqual((await yes).deleted, [learned]);

    const after = JSON.parse(fs.readFileSync(path.join(skills, ex, JOURNAL_FILE), "utf8")) as Journal;
    assert.deepEqual(Object.values(after.items).map((i) => [i.name, i.last]), [["Layers", "failed"]], "the covered item is forgotten, the rest stays");
    assert.ok(fs.existsSync(path.join(skills, ex, "SKILL.md")), "the exploring method is kept");
  } finally {
    w.close();
    fs.rmSync(state, { recursive: true, force: true });
  }
});

test("C3b: learned and explore skills created through the learn store in the new form are recorded as made by learn", async () => {
  // provenance reads learned / explore_method from the create's text; in the Agent Skills form they sit under metadata,
  // so the learn store says who makes the skill instead of leaving it to the text
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-c3b-prov-"));
  try {
    const port = learnStorePort({ stateDir: state, append: async () => {} });
    const steps = [{ kind: "navigate" as const, url: `${ORIGIN}/help` }];
    const learned = skillId(APP, "show help");
    const text = buildSkillText({ v: 1, app: APP, name: "show help", start_url: `${ORIGIN}/map`, steps, goal: deriveGoal("show help", steps) });
    assert.doesNotMatch(text, /^learned:/m, "the learned skill is written in the Agent Skills form by default");
    await port.create(learned, text);
    const ex = exploreSkillId(APP);
    await port.create(ex, toSpecForm(exploreSkillText(APP, ex, parseMethod(undefined))).text);
    const file = usageFile(path.join(state, "skills"));
    let u = await readUsage(file);
    for (let i = 0; i < 200 && !(u[learned]?.created_by && u[ex]?.created_by); i++) {
      await nap(5);
      u = await readUsage(file);
    }
    assert.equal(u[learned]?.created_by, "learn");
    assert.equal(u[ex]?.created_by, "learn");
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
});
