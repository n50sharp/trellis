// C14 (Kheira v1.1.0 M13c, docs/78-v110-design.md 5.4 point 2, 5.7 C14, 6.1): stop retrying the same failure. A real node.db
// (memory/src/db.ts + the C12 projection skill_runs.ts applySkillEvent) gets every skill_run the learn service writes; the guard
// reads it once per run (health_guard.ts holdReader). Prints MEMEVAL m13_retries_after_hold=... (the C11 report reads it).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { skillHash } from "../../../aux-sdk/src/fingerprint.ts";
import type { SkillRunPayload } from "../../../aux-sdk/src/types.ts";
import { openNodeDb, type NodeDb } from "../../../memory/src/db.ts";
import { applySkillEvent, skillHealth } from "../../../memory/src/skill_runs.ts";
import { createCandidateSource } from "../../../aux-node/src/fast_route.ts";
import { MemStore } from "./fixture.test-util.ts";
import { deriveGoal } from "./goal.ts";
import { heldWords, holdReader, isHeld, mayRun, OWNER_RETRY_WORDS, REOPEN_AFTER_MS, type HoldFacts } from "./health_guard.ts";
import { LearnService } from "./service.ts";
import { buildSkillText } from "./skillfile.ts";
import type { ExecAction, ExecResult, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1000, vh: 800 });
const click = (name: string, role = "button"): LearnStep => ({ kind: "click", target: tgt(name, role) });

/** The switch is now "All flights" (the skill wants "Live Flights"): every run hands over at step index 1. Counts real steps. */
class Page implements LearnPanePort {
  open = false;
  execs = 0;
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = [{ ref: "e1", role: "button", name: "DATA LAYERS", box: { x: 0, y: 0, w: 100, h: 30 } }];
    if (this.open) refs.push({ ref: "e2", role: "button", name: "All flights: OFF", box: { x: 0, y: 120, w: 100, h: 30 } });
    return { url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs };
  }
  app(paneId: string) {
    return paneId === "p1" ? { name: "x", origin: "http://x.test" } : null;
  }
  async exec(_p: string, a: ExecAction): Promise<ExecResult> {
    this.execs++;
    if (a.kind !== "click") return { ok: true };
    const v = await this.view();
    const el = v.refs.find((r) => (a.ref ? r.ref === a.ref : r.name === a.text));
    if (!el) return { ok: false, error: "not found" };
    if (el.ref === "e1") this.open = !this.open;
    return { ok: true };
  }
}

const NAME = "turn on live flight";
const BROKEN: LearnStep[] = [click("DATA LAYERS"), click("Live Flights: OFF"), click("DATA LAYERS")];
const ID = "learned-x";
const T0 = Date.parse("2026-12-09T09:00:00Z");

function tmpDb(): { db: NodeDb; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c14-guard-"));
  return { db: openNodeDb(path.join(dir, "node.db"), { vectors: false }), dir };
}

async function setup(o: { health?: boolean } = {}) {
  const { db, dir } = tmpDb();
  const store = new MemStore();
  const page = new Page();
  const data = { v: 1 as const, app: { name: "Flights app", origin: "http://x.test" }, name: NAME, start_url: "http://x.test/", steps: BROKEN, goal: deriveGoal(NAME, BROKEN) };
  await store.create(ID, buildSkillText(data));
  let clock = T0;
  let seq = 0;
  const ts = () => new Date(clock).toISOString();
  const runs: SkillRunPayload[] = [];
  const lifts: Array<Record<string, unknown>> = [];
  const ledger = (kind: string, payload: Record<string, unknown>) => applySkillEvent(db, { event_id: `e${++seq}`, seq, ts: ts(), kind, payload, agent_id: "coder" } as never);
  const svc = new LearnService({
    panes: page,
    store,
    settleMs: 0,
    sleep: async () => {},
    now: () => new Date((clock += 1000)),
    run: (p) => {
      runs.push(p);
      ledger("skill_run", p as unknown as Record<string, unknown>);
    },
    audit: (kind, p) => {
      if (kind !== "skill_hold_lifted") return;
      lifts.push(p);
      ledger(kind, p);
    },
    ...(o.health === false ? {} : { health: holdReader(db) }),
  });
  return { db, dir, store, page, svc, runs, lifts, ledger, advance: (ms: number) => void (clock += ms), close: () => (db.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}

const ran = (runs: SkillRunPayload[]) => runs.filter((r) => r.result !== "held");
const helds = (runs: SkillRunPayload[]) => runs.filter((r) => r.result === "held");

test("C14: the agent asks for a skill 5 times after it fails: 2 runs, then held (one held record each); an owner run still runs", async () => {
  const h = await setup();
  try {
    const answers: string[] = [];
    for (let i = 0; i < 5; i++) answers.push((await h.svc.replay(NAME, "p1", "agent", undefined, undefined, undefined, { run: { agent_id: "coder", turn_id: `t${i}` } })).message);
    assert.equal(ran(h.runs).length, 2, "two real runs");
    assert.equal(helds(h.runs).length, 3, "then held three times");
    const retriesAfterHold = ran(h.runs.slice(2)).length;
    assert.equal(retriesAfterHold, 0);
    const held = helds(h.runs)[0]!;
    assert.equal(held.via, "agent");
    assert.equal(held.fp, ran(h.runs)[1]!.fp, "a held run is grouped with the failure it repeats");
    assert.match(answers[2]!, /^This skill failed the same way twice \(.+\)\. Do the goal yourself with pane_act \(your finish repairs the skill\), or tell the owner\.$/);
    // "your finish repairs the skill": the held run armed the D97 repair on its pane (an agent run first ends any earlier one)
    assert.equal(h.svc.repairing("p1")?.skill, ID);
    // the failure group counts the held runs (grouped like failures)
    const g = h.db.stmt("SELECT count FROM skill_failures WHERE skill = ? AND fp = ?").get(ID, held.fp!) as { count: number };
    assert.equal(g.count, 5);
    const execsBefore = h.page.execs;
    // an owner run is never held: it runs and says so
    const own = await h.svc.replay(NAME, "p1", "owner");
    assert.ok(h.page.execs > execsBefore, "the owner's run ran its steps");
    assert.ok(own.message.startsWith(OWNER_RETRY_WORDS), own.message);
    assert.equal(h.runs.at(-1)!.via, "owner");
    assert.notEqual(h.runs.at(-1)!.result, "held");
    // a mission run and the fast path are held too; the mission proof writes no second record
    const nBefore = h.runs.length;
    const m = await h.svc.replay(NAME, "p1", "agent", undefined, undefined, undefined, { run: { via: "mission", defer: true } });
    assert.equal((m as { held?: boolean }).held, true);
    await h.svc.markTest(ID, { status: "not_working", reason: "held", at: new Date().toISOString() }, { via: "mission", pane_id: "p1" });
    const f = await h.svc.replay(NAME, "p1", "agent", undefined, undefined, undefined, { run: { via: "fast_route" } });
    assert.equal((f as { held?: boolean }).held, true);
    assert.deepEqual(h.runs.slice(nBefore).map((r) => `${r.via}:${r.result}`), ["mission:held", "fast_route:held"]);
    console.log(`MEMEVAL m13_retries_after_hold=${retriesAfterHold}`);
    console.log(`MEMEVAL m13_reply_held="${answers[2]}"`);
    console.log(`MEMEVAL m13_reply_owner="${own.message.slice(0, OWNER_RETRY_WORDS.length)}"`);
  } finally {
    h.close();
  }
});

async function heldNow() {
  const h = await setup();
  for (let i = 0; i < 2; i++) await h.svc.replay(NAME, "p1", "agent");
  const r = await h.svc.replay(NAME, "p1", "agent");
  assert.equal((r as { held?: boolean }).held, true, "held after two same failures");
  return h;
}

test("C14: the hold lifts when the skill changes (its hash), and one skill_hold_lifted {skill_changed} is written", async () => {
  const h = await heldNow();
  try {
    const text = h.store.files.get(ID)!;
    // a step edit changes the skill_hash (a new test line would not); the edited step still misses on this page
    h.store.files.set(ID, text.replace(/Live Flights: OFF/g, "Live flights: OFF"));
    assert.notEqual(skillHash(h.store.files.get(ID)!), skillHash(text));
    const n = ran(h.runs).length;
    await h.svc.replay(NAME, "p1", "agent");
    assert.equal(ran(h.runs).length, n + 1, "the changed skill runs");
    assert.deepEqual(h.lifts.map((l) => l.reason), ["skill_changed"]);
  } finally {
    h.close();
  }
});

test("C14: the hold lifts after a working test run (the projection ends the streak)", async () => {
  const h = await heldNow();
  try {
    h.ledger("skill_run", { run_id: "good-test", at: new Date(T0 + 3_600_000).toISOString(), skill: ID, skill_kind: "learned", via: "test", result: "worked", fp: "" });
    const n = ran(h.runs).length;
    await h.svc.replay(NAME, "p1", "agent");
    assert.equal(ran(h.runs).length, n + 1);
    assert.equal(h.lifts.length, 0, "the runs show it: no lift event needed");
  } finally {
    h.close();
  }
});

test("C14: the hold lifts on Try again (skill_hold_lifted from chat, C9), then two new same failures hold again", async () => {
  const h = await heldNow();
  try {
    h.advance(1000);
    h.ledger("skill_hold_lifted", { skill: ID, reason: "owner_try_again", by: "owner" });
    const n = ran(h.runs).length;
    await h.svc.replay(NAME, "p1", "agent");
    assert.equal(ran(h.runs).length, n + 1, "runs once after Try again");
    const again = await h.svc.replay(NAME, "p1", "agent");
    assert.equal((again as { held?: boolean }).held, true, "the same failure after the lift holds it again");
  } finally {
    h.close();
  }
});

test("C14: the hold lifts after 7 days (one skill_hold_lifted {expired}), and holds again after one more same failure", async () => {
  const h = await heldNow();
  try {
    h.advance(REOPEN_AFTER_MS);
    const n = ran(h.runs).length;
    await h.svc.replay(NAME, "p1", "agent");
    assert.equal(ran(h.runs).length, n + 1);
    assert.deepEqual(h.lifts.map((l) => l.reason), ["expired"]);
    const again = await h.svc.replay(NAME, "p1", "agent");
    assert.equal((again as { held?: boolean }).held, true);
    assert.equal(h.lifts.length, 1, "a lift is written once");
  } finally {
    h.close();
  }
});

test("C14: the hold lifts when the app version changes (only when known on both sides; never guessed)", () => {
  const facts: HoldFacts = { held_since: new Date(T0).toISOString(), hold_fp: "aaaaaaaaaaaa", skill_hash: "111111111111", app_version: "2.4.0", error_text: "Step 2 not found" };
  const read = () => facts;
  const base = { skill: ID, via: "agent" as const, skill_hash: "111111111111", now: T0 + 1000 };
  assert.equal(mayRun(read, base).run, false);
  assert.equal(mayRun(read, { ...base, app_version: "2.4.0" }).run, false);
  const v = mayRun(read, { ...base, app_version: "2.5.0" });
  assert.equal(v.run, true);
  assert.equal(v.run && v.lifted, "app_changed");
  assert.equal(mayRun(() => ({ ...facts, app_version: null }), { ...base, app_version: "2.5.0" }).run, false, "unknown before: not a change");
  const t = mayRun(read, { ...base, via: "test" });
  assert.equal(t.run, true, "a test run is how a hold clears");
  const held = mayRun(read, base);
  assert.equal(!held.run && held.message, heldWords("Step 2 not found"));
});

test("C14: text skills are never held; no health read = nothing held; a failing read never holds", () => {
  const facts: HoldFacts = { held_since: new Date(T0).toISOString(), hold_fp: "aaaaaaaaaaaa" };
  assert.equal(mayRun(() => facts, { skill: "notes", via: "agent", kind: "text", now: T0 }).run, true);
  assert.equal(mayRun(undefined, { skill: "notes", via: "agent", now: T0 }).run, true);
  assert.equal(
    mayRun(
      () => {
        throw new Error("db closed");
      },
      { skill: "notes", via: "agent", now: T0 },
    ).run,
    true,
  );
  const broken = holdReader({ stmt: () => ({ get: () => { throw new Error("no such table"); } }) });
  assert.equal(broken("x"), undefined);
});

test("C14: fast_route never picks a held skill (the candidate list leaves it out); a changed skill is offered again", async () => {
  const h = await heldNow();
  const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), "c14-fast-"));
  try {
    fs.mkdirSync(path.join(skillsDir, ID));
    fs.writeFileSync(path.join(skillsDir, ID, "SKILL.md"), h.store.files.get(ID)!);
    const other = buildSkillText({ v: 1, app: { name: "Flights app", origin: "http://x.test" }, name: "show weather", start_url: "http://x.test/", steps: [click("DATA LAYERS")] });
    fs.mkdirSync(path.join(skillsDir, "learned-y"));
    fs.writeFileSync(path.join(skillsDir, "learned-y", "SKILL.md"), other);
    const now = () => T0 + 10_000;
    const withHold = await createCandidateSource({ skillsDir, ttlMs: 0, now, hold: holdReader(h.db) })();
    assert.deepEqual(withHold.map((c) => c.id), ["learned-y"], "the held skill is not a candidate");
    const without = await createCandidateSource({ skillsDir, ttlMs: 0, now })();
    assert.deepEqual(without.map((c) => c.id).sort(), [ID, "learned-y"]);
    assert.equal(isHeld(holdReader(h.db), ID, now(), { skill_hash: skillHash(h.store.files.get(ID)!) }), true);
    // the skill is changed (a new step): offered again
    fs.writeFileSync(path.join(skillsDir, ID, "SKILL.md"), h.store.files.get(ID)!.replace(/"Live Flights: OFF"/g, '"Live flights: OFF"'));
    const changed = await createCandidateSource({ skillsDir, ttlMs: 0, now, hold: holdReader(h.db) })();
    assert.deepEqual(changed.map((c) => c.id).sort(), [ID, "learned-y"]);
    assert.ok(skillHealth(h.db, ID)?.held_since, "the projection still says held; the changed text lifts it");
  } finally {
    fs.rmSync(skillsDir, { recursive: true, force: true });
    h.close();
  }
});
