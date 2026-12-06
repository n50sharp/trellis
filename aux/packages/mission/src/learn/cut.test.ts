// R108: one exploring session saves several skills, one per useful path (LearnService.cut), and stop can name the last one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LearnService, type RecInputEvent } from "./index.ts";
import { FixturePane, LAYOUT_A, MemStore } from "./fixture.test-util.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const tap = (x: number, y: number): RecInputEvent => ({ type: "down", x, y, button: "left", clicks: 1 });

async function setup() {
  const pane = new FixturePane(LAYOUT_A);
  const store = new MemStore();
  const svc = new LearnService({ panes: pane, store, ...settle, newId: () => "lr-1" });
  const s = await svc.start({ name: "Exploring", pane_id: "p1" });
  const did = async (x: number, y: number) => {
    await svc.events(s.id, [tap(x, y)]);
    pane.clickAt(x, y);
  };
  return { pane, store, svc, s, did };
}

test("cut saves the steps so far as a named skill and keeps recording for the next one", async () => {
  const { svc, store, s, did } = await setup();
  await did(50, 35); // Layers
  await did(60, 70); // Cloud layer
  const a = await svc.cut(s.id, "Show the cloud layer");
  assert.equal(a.skill.steps, 2);
  assert.equal(a.skill.name, "Show the cloud layer");
  assert.equal(svc.status(s.id).state, "recording");
  await assert.rejects(svc.cut(s.id, "Nothing new"), (e: { code?: string }) => e.code === "E_BAD_REQUEST");
  await did(50, 35);
  const out = await svc.stop(s.id, true, "Open the layers menu");
  assert.equal(out.skill?.name, "Open the layers menu");
  assert.equal(out.skill?.steps, 1);
  assert.equal((await svc.list()).length, 2);
  assert.equal(store.files.size, 2);
});

test("R141: a cut with the name and steps of a skill it already saved is that skill again, not a second copy; stop after cuts with nothing new left just ends the session", async () => {
  const { svc, store, s, did } = await setup();
  await did(50, 35);
  await svc.cut(s.id, "Layers menu");
  await did(50, 35);
  // before R141 this was E_CONFLICT ("already exists"); now the same objective updates the skill (old steps kept), it is never saved twice
  const again = await svc.cut(s.id, "Layers menu");
  assert.equal(again.updated, true);
  await did(50, 35);
  const other = await svc.cut(s.id, "Layers menu again");
  assert.equal(other.updated, true, "the same steps under another name are the same skill");
  const out = await svc.stop(s.id, true);
  assert.equal(out.skill, undefined);
  assert.equal(out.session.state, "saved");
  assert.equal((await svc.list()).length, 1);
  assert.ok([...store.extra.keys()].some((k) => k.endsWith("references/steps-v1.json")), "the replaced steps are kept");
});

test("stop with nothing recorded and no earlier cut still says so", async () => {
  const { svc, s } = await setup();
  await assert.rejects(svc.stop(s.id, true), (e: { code?: string }) => e.code === "E_BAD_REQUEST");
});
