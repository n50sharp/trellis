// Integration tests for K1 skill duel in LearnService: clean working skills are dueled before replacing,
// keeping the old skill on loss/tie/error/unsafe/closed-pane and promoting the new one when clearly better.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openNodeDb } from "../../../memory/src/db.ts";
import { applySkillEvent } from "../../../memory/src/skill_runs.ts";
import {
  buildSkillText,
  deriveGoal,
  handleLearnHttp,
  LearnService,
  neverTried,
  parseSkillText,
  skillId,
  type ApiLearnService,
  type LearnedSkillData,
  type LearnStep,
  type ObjectiveGoal,
  type RecInputEvent,
  type SkillTest,
} from "./index.ts";
import { FixturePane, LAYOUT_A, LAYOUT_B, MemStore, type El } from "./fixture.test-util.ts";
import { skillRunsReader, type SkillRunCheck } from "./skill_duel.ts";
import type { ExecAction, ExecResult, PaneView, ReplayAs } from "./types.ts";

const ORIGIN = "http://maps.test:8080";
const APP = { name: "World map", origin: ORIGIN };
const settle = { settleMs: 0, sleep: async () => {} };
const tap = (x: number, y: number): RecInputEvent => ({ type: "down", x, y, button: "left", clicks: 1 });

const CLOUD_POS = {
  layers: [50, 35] as const,
  cloud: [60, 70] as const,
  quickCloud: [450, 35] as const,
  extra: [570, 35] as const,
  deleteCache: [690, 35] as const,
  trafficMode: [810, 35] as const,
};

const DUEL_LAYOUT: El[] = [
  ...LAYOUT_A,
  { ref: "e6", role: "button", name: "Quick cloud", box: { x: 400, y: 20, w: 100, h: 30 } },
  { ref: "e7", role: "button", name: "Extra step", box: { x: 520, y: 20, w: 100, h: 30 } },
  { ref: "e8", role: "button", name: "Delete cache", box: { x: 640, y: 20, w: 100, h: 30 } },
  { ref: "e9", role: "button", name: "Traffic mode", box: { x: 760, y: 20, w: 100, h: 30 } },
];

const CLOUD_OBJ: ObjectiveGoal = {
  objective: "Show the cloud layer",
  check: { kind: "text", text: "Cloud layer on" },
};

const TRAFFIC_OBJ: ObjectiveGoal = {
  objective: "Show the traffic mode",
  check: { kind: "text", text: "Traffic mode on" },
};

class DuelPane extends FixturePane {
  traffic = false;
  navMs = 5;
  stepMs: Record<string, number> = {};
  execHits = new Map<string, number>();
  failOnExec?: (name: string, hitCount: number) => boolean;
  appOverride?: { name: string; origin: string } | null;
  private readonly advance: (ms: number) => void;

  constructor(advance: (ms: number) => void, elements: El[] = DUEL_LAYOUT) {
    super(elements);
    this.advance = advance;
  }

  override app(paneId: string): { name: string; origin: string } | null {
    return this.appOverride !== undefined ? this.appOverride : super.app(paneId);
  }

  override async view(): Promise<PaneView> {
    const v = await super.view();
    const extraRefs = [
      ...(this.cloud ? [{ ref: "e99", role: "status", name: "Cloud layer on" }] : []),
      ...(this.traffic ? [{ ref: "e98", role: "status", name: "Traffic mode on" }] : []),
    ];
    return extraRefs.length > 0 ? { ...v, refs: [...v.refs, ...extraRefs] } : v;
  }

  override clickAt(x: number, y: number): void {
    super.clickAt(x, y);
    const last = this.clicked.at(-1);
    if (last === "Quick cloud") this.cloud = true;
    if (last === "Traffic mode") this.traffic = true;
  }

  override async exec(paneId: string, a: ExecAction, as: ReplayAs): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.cloud = false;
      this.traffic = false;
      this.advance(this.navMs);
      return super.exec(paneId, a, as);
    }
    if (a.kind === "click") {
      const v = await this.view();
      const target = a.ref ? v.refs.find((r) => r.ref === a.ref) : undefined;
      const name = target?.name ?? "";
      const hit = (this.execHits.get(name) ?? 0) + 1;
      this.execHits.set(name, hit);
      this.advance(this.stepMs[name] ?? 10);
      if (this.failOnExec?.(name, hit)) {
        this.execAs.push(as);
        this.actions.push(a);
        return { ok: false, error: `simulated failure on ${name}` };
      }
      const res = await super.exec(paneId, a, as);
      if (res.ok) {
        if (name === "Quick cloud") this.cloud = true;
        if (name === "Traffic mode") this.traffic = true;
      }
      return res;
    }
    return super.exec(paneId, a, as);
  }
}

function setupService(opts: { runs?: (skill: string) => readonly SkillRunCheck[] } = {}) {
  let clock = Date.parse("2026-12-14T00:00:00Z");
  const pane = new DuelPane((ms) => {
    clock += ms;
  });
  const store = new MemStore();
  const audits: Array<{ what: string; detail: Record<string, unknown> }> = [];
  let seq = 0;
  const svc = new LearnService({
    panes: pane,
    store,
    ...settle,
    now: () => new Date(clock),
    newId: () => `lr-${++seq}`,
    audit: (what, detail) => audits.push({ what, detail }),
    ...(opts.runs ? { runs: opts.runs } : {}),
  });
  return { pane, store, svc, audits, advanceClock: (ms: number) => void (clock += ms) };
}

async function recordClicks(
  svc: LearnService,
  pane: DuelPane,
  points: ReadonlyArray<readonly [number, number]>,
  sessionName = "Exploring",
): Promise<string> {
  pane.cloud = false;
  pane.traffic = false;
  pane.menuOpen = false;
  const s = await svc.start({ name: sessionName, pane_id: "p1" });
  for (const [x, y] of points) {
    await svc.events(s.id, [tap(x, y)]);
    pane.clickAt(x, y);
  }
  return s.id;
}

async function seedWorkingCloudSkill(svc: LearnService, pane: DuelPane, store: MemStore) {
  const s1 = await recordClicks(svc, pane, [CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 1");
  const c1 = await svc.cut(s1, "Show the cloud layer", CLOUD_OBJ);
  await svc.stop(s1, false);
  const id = c1.skill.id;
  const vt = await svc.verify(id, "p1");
  assert.equal(vt.status, "working", vt.reason);
  const beforeText = store.files.get(id)!;
  return { id, beforeText };
}

test("K1 case 1: clean old + worse new (more steps, both pass twice) keeps old skill unchanged and audits learn_kept", async () => {
  const { pane, store, svc, audits } = setupService();
  const { id, beforeText } = await seedWorkingCloudSkill(svc, pane, store);

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.extra, CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.kept, true);
  assert.notEqual(res.updated, true);
  assert.equal(typeof res.summary, "string");
  assert.ok((res.summary ?? "").length > 0, "summary explains in plain words why old was kept");
  assert.equal(store.files.get(id), beforeText, "SKILL.md bytes must remain unchanged");
  assert.equal((await svc.get(id)).data.steps_version, undefined);
  assert.equal([...store.extra.keys()].some((k) => k.includes("references/steps-v")), false);

  const kept = audits.find((a) => a.what === "learn_kept");
  assert.ok(kept, "learn_kept should be audited");
  assert.equal(kept.detail["skill"], id);
  const oldStats = kept.detail["old"] as { steps: number; ms: number; passes: number };
  const newStats = kept.detail["new"] as { steps: number; ms: number; passes: number };
  assert.equal(oldStats.steps, 2);
  assert.equal(oldStats.passes, 2);
  assert.equal(typeof oldStats.ms, "number");
  assert.ok(oldStats.ms > 0);
  assert.equal(newStats.steps, 3);
  assert.equal(newStats.passes, 2);
  assert.equal(typeof newStats.ms, "number");
  assert.ok(newStats.ms > oldStats.ms);
});

test("K1 case 2: clean old + faster/shorter new (both pass twice) promotes new, keeps v1, marks working with duel numbers", async () => {
  const { pane, store, svc, audits } = setupService();
  const { id } = await seedWorkingCloudSkill(svc, pane, store);

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.quickCloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.updated, true);
  assert.notEqual(res.kept, true);

  const updated = await svc.get(id);
  assert.equal(updated.data.steps_version, 2);
  assert.equal(updated.data.steps.length, 1);
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`), "old steps kept in references/steps-v1.json");
  const keptV1 = JSON.parse(store.extra.get(`${id}/references/steps-v1.json`)!) as { steps: LearnStep[] };
  assert.equal(keptV1.steps.length, 2);

  assert.equal(updated.data.test?.status, "working");
  assert.ok(updated.data.test?.at && !Number.isNaN(Date.parse(updated.data.test.at)), "test.at is set");
  assert.match(updated.data.test?.reason ?? "", /\d/, "test.reason includes duel numbers");
  assert.equal(neverTried(updated.data.test), false, "trials.ts must not re-test the duel winner");

  const updAudit = audits.find((a) => a.what === "learn_updated" && a.detail["skill"] === id);
  assert.ok(updAudit, "learn_updated should be audited");
  assert.equal(updAudit.detail["version"], 2);
});

test("K1 case 3: clean old + new fails one duel run keeps old unchanged and audits learn_kept", async () => {
  const { pane, store, svc, audits } = setupService();
  const { id, beforeText } = await seedWorkingCloudSkill(svc, pane, store);

  // Quick cloud succeeds on 1st duel verify run, fails on 2nd
  pane.failOnExec = (name, hit) => name === "Quick cloud" && hit === 2;

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.quickCloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.kept, true);
  assert.notEqual(res.updated, true);
  assert.equal(store.files.get(id), beforeText);
  assert.equal([...store.extra.keys()].some((k) => k.includes("references/steps-v")), false);
  assert.ok(audits.some((a) => a.what === "learn_kept" && a.detail["skill"] === id));
});

test("K1 case 4a: old skill with failed run via LearnServiceDeps.runs is replaced without a duel (steps_version + 1, test cleared)", async () => {
  const runsBySkill = new Map<string, SkillRunCheck[]>();
  const { pane, store, svc, audits } = setupService({ runs: (sid) => runsBySkill.get(sid) ?? [] });
  const { id } = await seedWorkingCloudSkill(svc, pane, store);

  runsBySkill.set(id, [{ result: "failed", steps_version: 1 }]);
  pane.actions = [];

  // Worse 3-step skill still replaces without dueling because old is tainted
  const s2 = await recordClicks(svc, pane, [CLOUD_POS.extra, CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.updated, true);
  assert.notEqual(res.kept, true);
  assert.equal(pane.actions.length, 0, "no duel verify runs should execute");
  const updated = await svc.get(id);
  assert.equal(updated.data.steps_version, 2);
  assert.equal(updated.data.test, undefined);
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`));
  assert.ok(audits.some((a) => a.what === "learn_updated" && a.detail["skill"] === id));
});

test("K1 case 4b: old skill with recorded failed replay in the same service is replaced without a duel (steps_version + 1, test cleared)", async () => {
  const { pane, store, svc } = setupService();
  const { id } = await seedWorkingCloudSkill(svc, pane, store);

  // Break the page so replay fails in the same service instance
  pane.cloud = false;
  pane.menuOpen = false;
  pane.elements = DUEL_LAYOUT.filter((e) => e.name !== "Cloud layer");
  const rep = await svc.replay("Show the cloud layer", "p1", "agent");
  assert.equal(rep.status, "needs_agent");

  // Restore page and verify cut replaces without a duel
  pane.elements = DUEL_LAYOUT;
  pane.actions = [];
  const s2 = await recordClicks(svc, pane, [CLOUD_POS.extra, CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.updated, true);
  assert.notEqual(res.kept, true);
  assert.equal(pane.actions.length, 0, "no duel verify runs should execute after failed replay");
  const updated = await svc.get(id);
  assert.equal(updated.data.steps_version, 2);
  assert.equal(updated.data.test, undefined);
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`));
});

test("K1 case 4c: failed replay in this service replaces clean skill without duel even when deps.runs returns empty", async () => {
  // Simulates node.db projection lag where skill_runs has not yet projected the just-recorded failed replay in this process.
  const { pane, store, svc } = setupService({ runs: () => [] });
  const { id } = await seedWorkingCloudSkill(svc, pane, store);

  // Break the page so replay fails in the same service instance
  pane.cloud = false;
  pane.menuOpen = false;
  pane.elements = DUEL_LAYOUT.filter((e) => e.name !== "Cloud layer");
  const rep = await svc.replay("Show the cloud layer", "p1", "agent");
  assert.equal(rep.status, "needs_agent");

  // Restore page and verify cut replaces without a duel
  pane.elements = DUEL_LAYOUT;
  pane.actions = [];
  const s2 = await recordClicks(svc, pane, [CLOUD_POS.extra, CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.updated, true);
  assert.notEqual(res.kept, true);
  assert.equal(pane.actions.length, 0, "no duel verify runs should execute after failed replay");
  const updated = await svc.get(id);
  assert.equal(updated.data.steps_version, 2);
  assert.equal(updated.data.test, undefined);
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`));
});

test("K1 case 5a: app not open (null or wrong origin during cut) keeps old clean skill unchanged", async () => {
  for (const override of [null, { name: "Other", origin: "http://other.test:9999" }] as const) {
    const { pane, store, svc } = setupService();
    const { id, beforeText } = await seedWorkingCloudSkill(svc, pane, store);
    const s2 = await recordClicks(svc, pane, [CLOUD_POS.quickCloud], "Explore 2");
    pane.appOverride = override;
    const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);
    assert.equal(res.kept, true);
    assert.notEqual(res.updated, true);
    assert.equal(store.files.get(id), beforeText);
    assert.equal([...store.extra.keys()].some((k) => k.includes("references/steps-v")), false);
  }
});

test("K1 case 5b: unsafe candidate (unsafeReason) keeps old clean skill unchanged", async () => {
  const { pane, store, svc } = setupService();
  const { id, beforeText } = await seedWorkingCloudSkill(svc, pane, store);

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.deleteCache], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.kept, true);
  assert.notEqual(res.updated, true);
  assert.equal(store.files.get(id), beforeText);
  assert.equal([...store.extra.keys()].some((k) => k.includes("references/steps-v")), false);
});

test("K1 case 5c: verify throwing during duel keeps old clean skill unchanged", async () => {
  const { pane, store, svc } = setupService();
  const { id, beforeText } = await seedWorkingCloudSkill(svc, pane, store);

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.quickCloud], "Explore 2");
  (svc as unknown as { verify: () => Promise<SkillTest> }).verify = async () => {
    throw new Error("pane verify blew up");
  };
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.kept, true);
  assert.notEqual(res.updated, true);
  assert.equal(store.files.get(id), beforeText);
  assert.equal([...store.extra.keys()].some((k) => k.includes("references/steps-v")), false);
});

test("K1 case 6: tie (same steps, same way, same ms, both pass twice) keeps old unchanged and audits learn_kept", async () => {
  const { pane, store, svc, audits } = setupService();
  const { id, beforeText } = await seedWorkingCloudSkill(svc, pane, store);

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.kept, true);
  assert.notEqual(res.updated, true);
  assert.equal(store.files.get(id), beforeText);
  assert.equal([...store.extra.keys()].some((k) => k.includes("references/steps-v")), false);
  assert.ok(audits.some((a) => a.what === "learn_kept" && a.detail["skill"] === id));
});

test("K1 case 7: pin: new objective still adds a skill; near-copies still merge and working near-copy adds alias", async () => {
  // 1) A new objective adds a second skill
  const { pane, store, svc } = setupService();
  await seedWorkingCloudSkill(svc, pane, store);
  const s2 = await recordClicks(svc, pane, [CLOUD_POS.trafficMode], "Explore 2");
  const added = await svc.cut(s2, "Show the traffic mode", TRAFFIC_OBJ);
  await svc.stop(s2, false);
  assert.notEqual(added.kept, true);
  assert.notEqual(added.updated, true);
  assert.equal((await svc.list()).length, 2);

  // 2) Working near-copy via keepWorking adds alias without overwriting
  const s3 = await recordClicks(svc, pane, [CLOUD_POS.quickCloud], "Explore 3");
  const nearRes = await svc.cut(s3, "Display the cloud layer");
  await svc.stop(s3, false);
  assert.equal(nearRes.updated, true);
  const cloudSkill = await svc.get(skillId(APP, "Show the cloud layer"));
  assert.ok((cloudSkill.data.aliases ?? []).includes("Display the cloud layer"));

  // 3) mergeNearCopies merges an untested near-copy into the working one
  const click = (name: string): LearnStep => ({
    kind: "click",
    target: { role: "button", name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 },
  });
  const store2 = new MemStore();
  const svc2 = new LearnService({ panes: new DuelPane(() => {}), store: store2, ...settle });
  const aData: LearnedSkillData = {
    v: 1,
    app: APP,
    name: "Search and fly to a place",
    start_url: `${ORIGIN}/world`,
    steps: [click("Search")],
    goal: deriveGoal("Search and fly to a place", [click("Search")]),
    test: { status: "working", at: "2026-12-14T00:00:00Z" },
  };
  const bData: LearnedSkillData = {
    v: 1,
    app: APP,
    name: "Search for a place and fly to it",
    start_url: `${ORIGIN}/world`,
    steps: [click("Find")],
    goal: deriveGoal("Search for a place and fly to it", [click("Find")]),
  };
  const aId = skillId(APP, aData.name);
  const bId = skillId(APP, bData.name);
  await store2.create(aId, buildSkillText(aData));
  await store2.create(bId, buildSkillText(bData));
  const merged = await svc2.mergeNearCopies({ app: ORIGIN });
  assert.equal(merged.length, 1);
  assert.equal(store2.archived.has(bId), true);
  const keptParsed = parseSkillText((await store2.list()).find((x) => x.id === aId)!)!;
  assert.deepEqual(keptParsed.data.aliases, ["Search for a place and fly to it"]);
});

test("K1 real SQLite skill_runs: skillRunsReader detects failed run on current version and permits clean update after v2", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "k1-skill-duel-"));
  const db = openNodeDb(path.join(dir, "node.db"), { vectors: false });
  try {
    let clock = Date.parse("2026-12-14T00:00:00Z");
    let seq = 0;
    const pane = new DuelPane((ms) => {
      clock += ms;
    });
    const store = new MemStore();
    const svc = new LearnService({
      panes: pane,
      store,
      ...settle,
      now: () => new Date(clock),
      newId: () => `lr-${++seq}`,
      run: (p) => applySkillEvent(db, { event_id: `ev-${seq}`, seq, ts: new Date(clock).toISOString(), kind: "skill_run", payload: p as unknown as Record<string, unknown>, agent_id: "overlord" } as never),
      runs: skillRunsReader(db),
    });
    const { id } = await seedWorkingCloudSkill(svc, pane, store);
    // Break the page and record a real failed replay in SQLite skill_runs
    pane.cloud = false;
    pane.menuOpen = false;
    pane.elements = DUEL_LAYOUT.filter((e) => e.name !== "Cloud layer");
    assert.equal((await svc.replay("Show the cloud layer", "p1", "agent")).status, "needs_agent");
    pane.elements = DUEL_LAYOUT;
    pane.actions = [];

    // Worse 3-step skill replaces v1 without dueling because SQLite skill_runs recorded a v1 failure
    const s2 = await recordClicks(svc, pane, [CLOUD_POS.extra, CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 2");
    const replaced = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);
    await svc.stop(s2, false);
    assert.equal(replaced.updated, true);
    assert.notEqual(replaced.kept, true);
    assert.equal(pane.actions.length, 0);
    assert.equal((await svc.get(id)).data.steps_version, 2);

    // Verify v2 so it is clean (v1 failure in SQLite must not taint v2), then worse 4-step candidate duels and keeps v2
    assert.equal((await svc.verify(id, "p1")).status, "working");
    const v2Text = store.files.get(id)!;
    const s3 = await recordClicks(svc, pane, [CLOUD_POS.extra, CLOUD_POS.extra, CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 3");
    const keptV2 = await svc.cut(s3, "Show the cloud layer", CLOUD_OBJ);
    assert.equal(keptV2.kept, true);
    assert.equal(store.files.get(id), v2Text);
    assert.equal((await svc.get(id)).data.steps_version, 2);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("K1 speed win: same steps & same way with >=10% faster median ms promotes new and stores working duel result", async () => {
  const { pane, store, svc, audits } = setupService();
  const { id } = await seedWorkingCloudSkill(svc, pane, store);

  pane.stepMs = { Layers: 50, "Cloud layer": 50, "Extra step": 10, "Quick cloud": 10 };
  const s2 = await recordClicks(svc, pane, [CLOUD_POS.extra, CLOUD_POS.quickCloud], "Explore 2");
  const res = await svc.cut(s2, "Show the cloud layer", CLOUD_OBJ);

  assert.equal(res.updated, true);
  assert.notEqual(res.kept, true);
  const updated = await svc.get(id);
  assert.equal(updated.data.steps_version, 2);
  assert.equal(updated.data.steps.length, 2);
  assert.equal(updated.data.test?.status, "working");
  assert.match(updated.data.test?.reason ?? "", /faster/);
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`));
  assert.ok(audits.some((a) => a.what === "learn_updated" && a.detail["skill"] === id));
});

test("K1 near-copy not_working: replaces via updateObjective without a duel", async () => {
  const { pane, store, svc, audits } = setupService();
  const s1 = await recordClicks(svc, pane, [CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 1");
  const c1 = await svc.cut(s1, "Show the cloud layer", CLOUD_OBJ);
  await svc.stop(s1, false);
  const id = c1.skill.id;

  pane.failOnExec = (name) => name === "Cloud layer";
  const vt = await svc.verify(id, "p1");
  assert.equal(vt.status, "not_working");
  pane.failOnExec = undefined;
  pane.actions = [];

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.quickCloud], "Explore 2");
  const res = await svc.cut(s2, "Display the cloud layer");

  assert.equal(res.updated, true);
  assert.notEqual(res.kept, true);
  assert.equal(pane.actions.length, 0, "no duel verify runs should execute for not_working near-copy");
  const updated = await svc.get(id);
  assert.equal(updated.data.steps_version, 2);
  assert.equal(updated.data.steps.length, 1);
  assert.equal(updated.data.test, undefined);
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`));
  assert.ok(audits.some((a) => a.what === "learn_updated" && a.detail["skill"] === id));
});

test("K20: LearnService.relearn resets pane to saved start_url before relearning and verifying, replaces not-working skill on pass, keeps old on fail", async () => {
  const { pane, store, svc } = setupService();

  const s1 = await recordClicks(svc, pane, [CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 1");
  const c1 = await svc.cut(s1, "Show the cloud layer", CLOUD_OBJ);
  await svc.stop(s1, false);
  const id = c1.skill.id;
  await svc.markTest(id, { status: "not_working", reason: "old layout" });

  pane.url = `${ORIGIN}/other`;
  pane.elements = LAYOUT_B;
  pane.cloud = false;
  pane.menuOpen = false;
  pane.navigated = [];

  const res = await (svc as unknown as { relearn: (id: string, paneId: string) => Promise<{ status: string; replaced: boolean; reason?: string }> }).relearn(id, "p1");
  assert.ok(pane.navigated.length >= 2);
  assert.ok(pane.navigated.every((u) => u === `${ORIGIN}/world`));
  assert.equal(res.status, "working");
  assert.equal(res.replaced, true);
  const updated = await svc.get(id);
  assert.equal(updated.data.steps_version, 2);
  assert.equal(updated.data.test?.status, "working");
  assert.ok(store.extra.has(`${id}/references/steps-v1.json`));

  pane.elements = DUEL_LAYOUT;
  pane.url = `${ORIGIN}/world`;
  pane.cloud = false;
  pane.traffic = false;
  pane.menuOpen = false;

  const s2 = await recordClicks(svc, pane, [CLOUD_POS.trafficMode], "Explore 2");
  const c2 = await svc.cut(s2, "Show the traffic mode", TRAFFIC_OBJ);
  await svc.stop(s2, false);
  const id2 = c2.skill.id;
  await svc.markTest(id2, { status: "not_working", reason: "traffic broken" });
  const oldText = store.files.get(id2)!;

  pane.elements = DUEL_LAYOUT.filter((e) => e.name !== "Traffic mode");
  pane.traffic = false;
  pane.cloud = false;
  pane.menuOpen = false;
  pane.url = `${ORIGIN}/other`;
  pane.navigated = [];

  const failRes = await (svc as unknown as { relearn: (id: string, paneId: string) => Promise<{ status: string; replaced: boolean; reason?: string }> }).relearn(id2, "p1");
  assert.equal(pane.navigated[0], `${ORIGIN}/world`);
  assert.equal(failRes.status, "still_not_working");
  assert.equal(failRes.replaced, false);
  assert.equal(typeof failRes.reason, "string");
  assert.ok((failRes.reason ?? "").length > 0);
  assert.equal(store.files.get(id2), oldText);
  assert.equal((await svc.get(id2)).data.steps_version, undefined);
  assert.equal(store.extra.has(`${id2}/references/steps-v1.json`), false);
});

test("K20: relearn keeps an existing working skill untouched when candidate is worse or fails (K1 rule)", async () => {
  const { pane, store, svc } = setupService();
  const { id, beforeText } = await seedWorkingCloudSkill(svc, pane, store);

  // 1) Candidate with Extra step + Layers + Cloud layer is kept untouched by K1 duel
  pane.elements = [
    { ref: "e7", role: "button", name: "Extra step", box: { x: 520, y: 20, w: 100, h: 30 } },
    { ref: "e1", role: "button", name: "Layers", box: { x: 20, y: 20, w: 80, h: 30 } },
    { ref: "e4", role: "option", name: "Cloud layer", box: { x: 20, y: 60, w: 120, h: 24 }, inMenu: true },
  ];
  pane.cloud = false;
  pane.menuOpen = false;
  const worseRes = await svc.relearn(id, "p1");
  assert.equal(worseRes.status, "working");
  assert.equal(worseRes.replaced, false);
  assert.equal(worseRes.kept, true);
  assert.equal(store.files.get(id), beforeText);

  // 2) Broken pane (Cloud layer missing so Cloud layer on never appears) keeps working skill untouched
  pane.elements = pane.elements.filter((e) => e.name !== "Cloud layer");
  pane.cloud = false;
  pane.menuOpen = false;
  const failRes = await svc.relearn(id, "p1");
  assert.equal(failRes.status, "working");
  assert.equal(failRes.replaced, false);
  assert.equal(failRes.kept, true);
  assert.equal(store.files.get(id), beforeText);
});

test("K20: POST /mission/api/learn/skills/<id>/relearn calls LearnService.relearn and holds api capture", async () => {
  const { pane, svc } = setupService();
  const s1 = await recordClicks(svc, pane, [CLOUD_POS.layers, CLOUD_POS.cloud], "Explore 1");
  const c1 = await svc.cut(s1, "Show the cloud layer", CLOUD_OBJ);
  await svc.stop(s1, false);
  const id = c1.skill.id;
  await svc.markTest(id, { status: "not_working", reason: "old layout" });

  pane.elements = LAYOUT_B;
  pane.cloud = false;
  pane.menuOpen = false;

  const held: string[] = [];
  const api = {
    hold: (paneId: string) => {
      held.push(paneId);
      return () => {
        held.push("release:" + paneId);
      };
    },
  } as unknown as ApiLearnService;

  const server = http.createServer((req, res) => void handleLearnHttp(svc, req, res, api).then((h) => h || (res.writeHead(404), res.end())));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/mission/api/learn/skills/${encodeURIComponent(id)}/relearn`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pane_id: "p1" }),
    });
    const body = (await res.json()) as { status: string; replaced: boolean };
    assert.equal(res.status, 200);
    assert.equal(body.status, "working");
    assert.equal(body.replaced, true);
    assert.deepEqual(held, ["p1", "release:p1"]);
  } finally {
    server.close();
  }
});
