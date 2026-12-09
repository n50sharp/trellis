// C14 (Kheira v1.1.0 M13c, docs/78-v110-design.md 5.4 point 3, 6.4, 6.9 'C14'): roll a learned skill back only when the old
// version passes a test run, in the background agent's own labelled pane, never while it is in use, never for an unsafe or a
// text skill, and never by deleting anything. A real node.db projection (memory/src/skill_runs.ts) gives the facts.
// Prints MEMEVAL m13_rollback_ok=.../2 m13_deleted=0 (the C11 report reads them).
// Also runs the health_rollback job's tests (agent-runtime runs only its flat src/*.test.ts; the job's test lives next to it).
import "../../../agent-runtime/src/background/jobs/health_rollback.test.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { skillHash } from "../../../aux-sdk/src/fingerprint.ts";
import { openNodeDb, type NodeDb } from "../../../memory/src/db.ts";
import { applySkillEvent, skillHealth } from "../../../memory/src/skill_runs.ts";
import { MemStore } from "./fixture.test-util.ts";
import { deriveGoal } from "./goal.ts";
import { keptStepsText } from "./repair.ts";
import { backgroundPaneLabel, candidateOf, rollbackFactsReader, rollbackSkill, rolledBackWords, type RollbackDeps, type RollbackPane } from "./rollback.ts";
import { LearnService } from "./service.ts";
import { buildSkillText, parseSkillText } from "./skillfile.ts";
import type { ExecAction, ExecResult, LearnedSkillData, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string, role = "button"): LearnStep => ({ kind: "click", target: tgt(name, role) });

/** A flights page; opening the start address loads it fresh (panel closed, switch off). Counts every act. */
class Page implements LearnPanePort {
  label = "All flights";
  open = false;
  flights = false;
  execs = 0;
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [
      { ref: "e1", role: "button", name: "DATA LAYERS", box: { x: 0, y: 0, w: 100, h: 30 } },
      { ref: "e9", role: "button", name: "Help", box: { x: 0, y: 40, w: 100, h: 30 } },
    ];
    if (this.open) refs.push({ ref: "e2", role: "button", name: `${this.label}: ${this.flights ? "ON" : "OFF"}`, box: { x: 0, y: 120, w: 100, h: 30 } });
    return { url: "http://x.test/", title: "Flights", viewport: { w: 1000, h: 800 }, refs };
  }
  app(paneId: string) {
    return paneId === "p1" ? { name: "Flights app", origin: "http://x.test" } : null;
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    this.execs++;
    if (a.kind === "navigate") {
      this.open = false;
      this.flights = false;
      return { ok: true };
    }
    if (a.kind !== "click") return { ok: true };
    const v = await this.view();
    const el = v.refs.find((r) => (a.ref ? r.ref === a.ref : r.name === a.text));
    if (!el) return { ok: false, error: "not found" };
    if (el.ref === "e1") this.open = !this.open;
    if (el.ref === "e2") this.flights = !this.flights;
    return { ok: true };
  }
}

const NAME = "turn on live flight";
const ID = "learned-x";
const APP = { name: "Flights app", origin: "http://x.test" };
/** Version 1: worked. Version 2 (an edit): asks for a switch the page never had. */
const V1: LearnStep[] = [click("DATA LAYERS"), click("All flights: OFF")];
const V2: LearnStep[] = [click("DATA LAYERS"), click("Flights all: OFF")];
const data = (steps: LearnStep[], version: number): LearnedSkillData => ({ v: 1, app: APP, name: NAME, start_url: "http://x.test/", steps, goal: deriveGoal(NAME, steps), steps_version: version });
const MACHINE = "ryzen";
const BG: RollbackPane = { pane_id: "p1", origin: "http://x.test", label: backgroundPaneLabel(MACHINE) };

const tally = { rollbackOk: 0, deleted: 0 };

/** Version 1 passed a test run (G), then version 2 replaced it and failed twice: broken after working, held. */
async function brokenAfterEdit(o: { v2?: LearnStep[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c14-rollback-"));
  const db: NodeDb = openNodeDb(path.join(dir, "node.db"), { vectors: false });
  const store = new MemStore();
  const page = new Page();
  let clock = Date.parse("2026-12-09T09:00:00Z");
  let seq = 0;
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const ledger = (kind: string, payload: Record<string, unknown>) => {
    events.push({ kind, payload });
    applySkillEvent(db, { event_id: `e${++seq}`, seq, ts: new Date(clock).toISOString(), kind, payload, agent_id: "background" } as never);
  };
  const svc = new LearnService({ panes: page, store, settleMs: 0, sleep: async () => {}, now: () => new Date((clock += 1000)), run: (p) => ledger("skill_run", p as unknown as Record<string, unknown>) });
  await store.create(ID, buildSkillText(data(V1, 1)));
  const v1Text = store.files.get(ID)!;
  const t = await svc.verify(ID, "p1");
  assert.equal(t.status, "working", `version 1 works: ${t.reason}`);
  // the edit: version 2, with version 1's steps kept in the skill's folder (D97 keeps them the same way)
  store.files.set(ID, buildSkillText(data(o.v2 ?? V2, 2)));
  store.extra.set(`${ID}/references/steps-v1.json`, keptStepsText(data(V1, 1)));
  for (let i = 0; i < 2; i++) assert.equal((await svc.replay(NAME, "p1", "agent")).status, "needs_agent");
  assert.equal(skillHealth(db, ID)?.state, "broken_after_working");
  const deps = (over: Partial<RollbackDeps> = {}): RollbackDeps => ({
    service: svc,
    facts: rollbackFactsReader(db),
    inUse: () => false,
    panes: () => [BG],
    machine: MACHINE,
    readKept: async (id, rel) => store.extra.get(`${id}/${rel}`),
    append: (kind, payload) => ledger(kind, payload),
    ...over,
  });
  const close = () => {
    tally.deleted += store.archived.size + (store.files.has(ID) ? 0 : 1);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { db, store, page, svc, events, deps, v1Text, close };
}

const stepNames = (d: LearnedSkillData): string[] => d.steps.map((s) => (s.kind === "click" ? s.target.name : s.kind));

test("C14: the old version passes -> version n+1 = the old steps, the current ones kept as steps-v<n>.json, skill_write rollback, owner line", async () => {
  const h = await brokenAfterEdit();
  try {
    const before = h.store.files.get(ID)!;
    const r = await rollbackSkill(h.deps(), ID);
    assert.equal(r.status, "rolled_back", JSON.stringify(r));
    assert.equal(rolledBackWords("Flights app: turn on live flight", null), "I rolled Flights app: turn on live flight back to the version that worked.");
    assert.equal(r.status === "rolled_back" && r.line, "I rolled Flights app: turn on live flight back to the version that worked on 2026-12-09.");
    const now = parseSkillText({ id: ID, text: h.store.files.get(ID)! })!;
    assert.deepEqual(stepNames(now.data), stepNames(data(V1, 1)));
    assert.equal(now.data.steps_version, 3);
    assert.match(now.data.repaired?.why ?? "", /rolled back to version 1, the last one that worked/);
    const kept = JSON.parse(h.store.extra.get(`${ID}/references/steps-v2.json`)!) as { version: number; steps: LearnStep[] };
    assert.equal(kept.version, 2, "the current steps are kept first (undo = roll forward the same way)");
    assert.deepEqual(kept.steps, V2);
    const w = h.events.filter((e) => e.kind === "skill_write");
    assert.equal(w.length, 1);
    assert.equal(w[0]!.payload.op, "rollback");
    assert.equal(w[0]!.payload.version, "3");
    assert.equal(w[0]!.payload.from_version, 1);
    assert.equal(w[0]!.payload.before_hash, skillHash(before));
    assert.equal(w[0]!.payload.after_hash, skillHash(h.store.files.get(ID)!));
    // the next run takes the old steps and works
    const again = await h.svc.replay(NAME, "p1", "agent");
    assert.equal(again.status, "done", again.message);
    tally.rollbackOk++;
  } finally {
    h.close();
  }
});

test("C14: the old version fails too -> nothing changes, needs_attention with the reason", async () => {
  const h = await brokenAfterEdit();
  try {
    h.page.label = "Flights everywhere"; // the app changed again: version 1 cannot find its switch either
    const before = h.store.files.get(ID)!;
    const r = await rollbackSkill(h.deps(), ID);
    assert.equal(r.status, "needs_attention");
    assert.match(r.status === "needs_attention" ? r.reason : "", /^the older version fails too/);
    assert.equal(h.store.files.get(ID), before, "nothing changed");
    assert.equal(h.store.extra.has(`${ID}/references/steps-v2.json`), false);
    assert.equal(h.events.filter((e) => e.kind === "skill_write").length, 0);
    const rev = h.events.find((e) => e.kind === "skill_health_review")!;
    assert.equal(rev.payload.action, "needs_attention");
    assert.equal(rev.payload.by, "rules");
    assert.equal(skillHealth(h.db, ID)?.needs_attention, 1, "the health row says it needs the owner");
    tally.rollbackOk++;
  } finally {
    h.close();
  }
});

test("C14: the app is not open in the Background work pane -> nothing changes, needs_attention; it never opens an app or uses an owner tab", async () => {
  const h = await brokenAfterEdit();
  try {
    const before = h.store.files.get(ID)!;
    const execs = h.page.execs;
    for (const panes of [[], [{ pane_id: "p1", origin: "http://x.test", label: "Flights app" }]] as RollbackPane[][]) {
      const r = await rollbackSkill(h.deps({ panes: () => panes }), ID);
      assert.equal(r.status, "needs_attention");
      assert.equal(r.status === "needs_attention" && r.reason, `open Flights app in the "Background work · ryzen" pane so I can test the older version`);
    }
    assert.equal(h.page.execs, execs, "no act at all: no app opened, no owner tab used");
    assert.equal(h.store.files.get(ID), before);
  } finally {
    h.close();
  }
});

test("C14: an unsafe skill is never test-run for a rollback", async () => {
  const h = await brokenAfterEdit({ v2: [click("DATA LAYERS"), click("Save settings")] });
  try {
    const before = h.store.files.get(ID)!;
    const execs = h.page.execs;
    const r = await rollbackSkill(h.deps(), ID);
    assert.equal(r.status, "needs_attention");
    assert.match(r.status === "needs_attention" ? r.reason : "", /^it could change data \(.*Save settings.*\), so I did not test the older version/);
    assert.equal(h.page.execs, execs, "never run");
    assert.equal(h.store.files.get(ID), before);
  } finally {
    h.close();
  }
});

test("C14: in use -> waiting, nothing changes (the job tries again at the next idle time); a text skill is never rolled back automatically", async () => {
  const h = await brokenAfterEdit();
  try {
    const before = h.store.files.get(ID)!;
    const execs = h.page.execs;
    const r = await rollbackSkill(h.deps({ inUse: () => true }), ID);
    assert.deepEqual(r, { status: "waiting", skill: ID, reason: "the skill is in use" });
    assert.equal(h.page.execs, execs);
    // it came into use while the older version was tested: no write
    let calls = 0;
    const r2 = await rollbackSkill(h.deps({ inUse: () => ++calls > 1 }), ID);
    assert.equal(r2.status, "waiting");
    assert.equal(h.store.files.get(ID), before);
    // a text skill: skipped, whatever its health
    const t = await rollbackSkill(h.deps({ facts: () => ({ state: "broken_after_working", skill_kind: "text", last_working_hash: "aaaaaaaaaaaa", good_steps_version: 1, good_at: null, first_bad_run: "r1" }) }), ID);
    assert.equal(t.status, "skipped");
    assert.equal(t.status === "skipped" && t.reason, "a text skill is never rolled back automatically");
    // nothing to roll back: working, or no older version
    assert.equal((await rollbackSkill(h.deps({ facts: () => ({ state: "working", last_working_hash: null, good_steps_version: null, good_at: null, first_bad_run: null }) }), ID)).status, "skipped");
    assert.equal(h.store.files.get(ID), before);
  } finally {
    h.close();
  }
});

test("C14: the candidate is the kept steps over the skill as it is now; a kept file that does not parse is no candidate", () => {
  const cur = data(V2, 2);
  const c = candidateOf(cur, keptStepsText(data(V1, 1)), 1)!;
  assert.deepEqual(stepNames(c), stepNames(data(V1, 1)));
  assert.equal(c.steps_version, 1);
  assert.equal(c.name, NAME);
  assert.equal(candidateOf(cur, "{not json", 1), undefined);
  assert.equal(candidateOf(cur, JSON.stringify({ version: 1, steps: [] }), 1), undefined);
});

test("C14: MEMEVAL rollback and delete counts", () => {
  assert.equal(tally.rollbackOk, 2);
  assert.equal(tally.deleted, 0, "no path deletes a skill (archive only, on the owner's click)");
  console.log(`MEMEVAL m13_rollback_ok=${tally.rollbackOk}/2 m13_deleted=${tally.deleted}`);
});
