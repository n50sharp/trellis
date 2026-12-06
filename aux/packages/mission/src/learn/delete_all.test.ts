// R141: (1) only working skills are offered to the planner; (3) a new recording that is a near-copy of a working skill is not a second
// skill; (4) "delete all learned skills": a backup first (refused without one), every skill archived, sharing told on every machine, and
// the orchestrator's route needs the exact words. Real LearnService, in-memory store, fixture page; real http for the route; a real
// temp skills folder for the backup of the node wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { backupLearnedSkills } from "../../../aux-node/src/wire_learn.ts";
import { setNodeSkillSync, type SkillSync } from "../plan/skills_sync.ts";
import { buildSkillText, deriveGoal, handleLearnHttp, LearnService, skillId, type RecInputEvent } from "./index.ts";
import { DELETE_ALL_CONFIRM, deleteAllLearned } from "./delete_all.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";
import type { LearnedApp, LearnedSkillData, LearnStep, LearnTarget } from "./types.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const ORIGIN = "http://maps.test:8080";
const APP: LearnedApp = { name: "World map", origin: ORIGIN };
const tgt = (name: string, role = "button"): LearnTarget => ({ role, name, point: { x: 10, y: 10 }, vw: 1280, vh: 720 });
const click1 = (name: string, role = "button"): LearnStep => ({ kind: "click", target: tgt(name, role) });
const CLOUD: LearnStep[] = [click1("Layers"), click1("Cloud layer", "option")];

async function put(store: MemStore, name: string, steps: LearnStep[], extra: Partial<LearnedSkillData> = {}): Promise<string> {
  const data: LearnedSkillData = { v: 1, app: APP, name, start_url: `${ORIGIN}/world`, steps, goal: deriveGoal(name, steps), ...extra };
  const id = skillId(APP, name);
  await store.create(id, buildSkillText(data));
  return id;
}
const WORKING = { test: { status: "working" as const, at: "2026-12-06T00:00:00Z" } };

function fakeShare() {
  const calls: string[] = [];
  return { calls, share: { list: async () => void calls.push("list"), forget: async (s: string, scope: string) => void calls.push(`forget ${s} ${scope}`), merged: async (s: string, into: string) => void calls.push(`merged ${s} ${into}`) } };
}

test("R141: the planner's abilities list only skills whose last test run worked", async () => {
  const store = new MemStore();
  const svc = new LearnService({ panes: new FixturePane(LAYOUT_A), store, ...settle });
  await put(store, "show cloud layer", CLOUD, WORKING);
  await put(store, "show traffic layer", [click1("Layers"), click1("Traffic layer", "option")]);
  await put(store, "show gone thing", [click1("Gone")], { test: { status: "not_working", reason: "gone" } });
  assert.deepEqual((await svc.abilities()).map((a) => a.name), ["show cloud layer"]);
  assert.deepEqual((await svc.skillCard()).map((c) => [c.name, c.status]).sort(), [["show cloud layer", "working"], ["show gone thing", "not_working"], ["show traffic layer", "untested"]]);
});

test("R141: a Watch/Learn recording that is a near-copy of a WORKING skill is not saved twice: the working one stays and takes the new name", async () => {
  const store = new MemStore();
  const pane = new FixturePane(LAYOUT_A);
  const saved: string[] = [];
  const svc = new LearnService({ panes: pane, store, ...settle, onSaved: (id) => void saved.push(id) });
  const good = await put(store, "show cloud layer", CLOUD, WORKING);
  const s = await svc.start({ name: "display the cloud layer", pane_id: "p1" });
  for (const [x, y] of [[50, 35], [60, 70]] as const) {
    const ev: RecInputEvent[] = [{ type: "down", x, y, button: "left", clicks: 1 }];
    await svc.events(s.id, ev);
    pane.clickAt(x, y);
  }
  const out = await svc.stop(s.id);
  assert.equal(out.skill?.id, good, "the working skill is the answer");
  assert.deepEqual((await svc.list()).map((x) => x.id), [good], "no second skill");
  assert.deepEqual((await svc.get(good)).data.aliases, ["display the cloud layer"]);
  assert.equal((await svc.get(good)).data.test?.status, "working", "still working: its steps were not replaced");
  assert.deepEqual(saved, [], "nothing new to test");
});

test("R141: delete all writes the backup first, then archives every learned skill and tells sharing (every machine)", async () => {
  const store = new MemStore();
  const order: string[] = [];
  const realArchive = store.archive.bind(store);
  store.archive = async (id) => (order.push(`archive ${id}`), realArchive(id));
  const sh = fakeShare();
  const svc = new LearnService({
    panes: new FixturePane(LAYOUT_A), store, ...settle, share: () => sh.share,
    backup: async (ids) => (order.push(`backup ${ids.length}`), "/state/learned-skills-backup/t1"),
  });
  const a = await put(store, "show cloud layer", CLOUD, WORKING);
  const b = await put(store, "show traffic layer", [click1("Layers"), click1("Traffic layer", "option")]);
  let realm = 0;
  const r = await deleteAllLearned(svc, { realm: { forgetAll: async () => (realm++, 7) } });
  assert.equal(order[0], "backup 2", "the backup comes before any delete");
  assert.deepEqual(r.deleted.sort(), [a, b].sort());
  assert.deepEqual(await svc.list(), []);
  assert.ok(store.archived.has(a) && store.archived.has(b), "archived, not erased");
  assert.deepEqual(sh.calls, ["list", `forget ${a} all`, `forget ${b} all`], "sharing learns the folders first, then each is forgotten on every machine");
  assert.equal(realm, 1, "the overlord's realm marks every skill deleted too");
  assert.equal(r.realm, 7);
  assert.match(r.message, /deleted 2 learned skills/);
  assert.match(r.message, /backup .* \/state\/learned-skills-backup\/t1/);
  // "here": this machine only, the realm is not told
  await put(store, "show cloud layer 2", CLOUD);
  const here = await deleteAllLearned(svc, { scope: "here", realm: { forgetAll: async () => (realm++, 1) } });
  assert.equal(here.realm, 0);
  assert.equal(realm, 1);
  assert.ok(sh.calls.includes(`forget ${skillId(APP, "show cloud layer 2")} here`));
});

test("R141: delete all refuses without a backup, or when the backup fails: nothing is deleted", async () => {
  const store = new MemStore();
  const id = await put(store, "show cloud layer", CLOUD);
  const none = new LearnService({ panes: new FixturePane(LAYOUT_A), store, ...settle });
  await assert.rejects(deleteAllLearned(none), /no backup/);
  const failing = new LearnService({ panes: new FixturePane(LAYOUT_A), store, ...settle, backup: async () => { throw new Error("disk full"); } });
  await assert.rejects(deleteAllLearned(failing), /disk full/);
  assert.equal(store.archived.has(id), false);
  await assert.rejects(deleteAllLearned(none, { scope: "everything" }), /scope must be/);
});

test("R141: POST /mission/api/learn/skills/delete-all needs the exact words; then it deletes with the realm told", async (t) => {
  const store = new MemStore();
  const svc = new LearnService({ panes: new FixturePane(LAYOUT_A), store, ...settle, backup: async () => "/b" });
  const id = await put(store, "show cloud layer", CLOUD, WORKING);
  let marked = 0;
  setNodeSkillSync({ forgetAll: async () => (marked++, 3) } as unknown as SkillSync);
  t.after(() => setNodeSkillSync(null));
  const srv = http.createServer((req, res) => void handleLearnHttp(svc, req, res).then((done) => done || (res.writeHead(404), res.end())));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/learn/skills/delete-all`;
  const post = async (body: unknown) => {
    const r = await fetch(url, { method: "POST", body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, any> };
  };
  const wrong = await post({ confirm: "yes" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error.message, new RegExp(DELETE_ALL_CONFIRM));
  assert.equal(store.archived.has(id), false, "nothing was deleted");
  const ok = await post({ confirm: DELETE_ALL_CONFIRM });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.deleted, [id]);
  assert.equal(ok.body.backup, "/b");
  assert.equal(ok.body.realm, 3);
  assert.equal(marked, 1);
  assert.ok(store.archived.has(id));
});

test("R141: the node's backup copies each learned skill's whole folder and the sharing records, with a manifest", async (t) => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "r141-backup-"));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const id = skillId(APP, "show cloud layer");
  fs.mkdirSync(path.join(state, "skills", id, "references"), { recursive: true });
  const data: LearnedSkillData = { v: 1, app: APP, name: "show cloud layer", start_url: `${ORIGIN}/world`, steps: CLOUD, goal: deriveGoal("show cloud layer", CLOUD) };
  fs.writeFileSync(path.join(state, "skills", id, "SKILL.md"), buildSkillText(data));
  fs.writeFileSync(path.join(state, "skills", id, "references", "steps-v1.json"), "{}");
  fs.writeFileSync(path.join(state, "skills-share.json"), '{"v":1}');
  const dir = await backupLearnedSkills(state, [id], new Date("2026-12-06T10:00:00Z"));
  assert.ok(dir.startsWith(path.join(state, "learned-skills-backup")));
  assert.ok(fs.existsSync(path.join(dir, "skills", id, "SKILL.md")));
  assert.ok(fs.existsSync(path.join(dir, "skills", id, "references", "steps-v1.json")));
  assert.ok(fs.existsSync(path.join(dir, "skills-share.json")));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).skills, [id]);
  await assert.rejects(backupLearnedSkills(state, ["learned-not-there"], new Date()), /could not be found/);
});
