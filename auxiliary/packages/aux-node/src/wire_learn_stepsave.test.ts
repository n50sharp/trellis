// R122 (Kheira v1.0.6): a mission step the agent works out live becomes a skill for its app (blanks from typed values, test result working),
// a step that used a skill keeps its test result or fails it, and a step that was not confirmed saves nothing.
// A fake app pane (real snapshot shape), the real LearnService and skills store in a temp dir. The app is a fake: nothing here names a real app.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, nodeLearnSkillCard, nodeStepPort, stepSkillTitle, type LearnPaneController } from "./wire_learn.ts";

const APP = "http://maps.test:8080";

function fakePane() {
  const typed: string[] = [];
  const state = { readout: "", live: false };
  const refs = () => [
    { ref: "e1", role: "textbox", name: `Search${state.readout ? `: ${state.readout}` : ""}`, box: { x: 100, y: 20, w: 140, h: 30 } },
    { ref: "e2", role: "switch", name: "Live Flights", checked: state.live, box: { x: 300, y: 20, w: 80, h: 30 } },
  ];
  const view = () => ({ url: `${APP}/world`, title: "World map", viewport: { w: 1280, h: 800 }, refs: refs() });
  const actor = {
    driver: { snapshot: async () => view() },
    act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
      const r = req as { kind?: string; text?: string; ref?: string };
      if (r.kind === "type" && typeof r.text === "string") {
        typed.push(r.text);
        state.readout = r.text;
      }
      if (r.kind === "click" && r.ref === "e2") state.live = true;
      return { ok: true, result: "ok", summary: "done" };
    },
  };
  const ctl: LearnPaneController = {
    list: () => [{ pane_id: "p1", app: "World map", url: `${APP}/world` }],
    get: (id) => (id === "p1" ? { app: APP, actor, page: { send: async () => ({}) } } : undefined),
  };
  return { ctl, actor, typed, state };
}

async function withWiring(fn: (w: NonNullable<ReturnType<typeof createLearnWiring>>, pane: ReturnType<typeof fakePane>) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trellis-wire-stepsave-"));
  const pane = fakePane();
  const w = createLearnWiring({ controller: pane.ctl, stateDir: dir, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "operator", machine: () => "test", closePollMs: 20 })!;
  assert.ok(w);
  try {
    await fn(w, pane);
  } finally {
    w.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("R122: a confirmed live step becomes a working skill with a blank from the typed value, and the planner's card offers it", async () => {
  await withWiring(async (w, pane) => {
    const port = nodeStepPort();
    const token = await port.learnBegin!({ pane_id: "p1", step: { n: 1, instruction: "Go to Changi", goal: "Changi shows", done_when: "Changi shows", kind: "once", way_hint: "agent" } });
    assert.ok(token, "the pane is followed while the agent works");
    // the agent works on the page (its own acts, through the pane actor)
    await pane.actor.act({ kind: "click", ref: "e1" });
    await pane.actor.act({ kind: "type", ref: "e1", text: "Changi" });
    const saved = await port.learnEnd!({ pane_id: "p1", token: token!, step: { n: 1, instruction: "Go to Changi", goal: "", done_when: "", kind: "once" }, confirmed: true });
    assert.ok(saved?.skill, "a skill was saved");
    const card = await nodeLearnSkillCard(APP);
    assert.equal(card.length, 1);
    assert.equal(card[0]!.name, saved!.skill);
    assert.equal(card[0]!.status, "working", "a step confirmed in a live run is proven: the planner may use it");
    assert.ok(card[0]!.inputs.length >= 1, "the typed value became a blank");
    assert.match(card[0]!.name, /\[/, "the blank is in the skill's name");
    // R140: the planner is told how the skill works and an example per input
    assert.equal(card[0]!.way, "clicks");
    assert.deepEqual(Object.values(card[0]!.examples ?? {}), ["Changi"]);
  });
});

test("R122: a step that was not confirmed saves nothing, and the pane is let go", async () => {
  await withWiring(async (_w, pane) => {
    const port = nodeStepPort();
    const token = await port.learnBegin!({ pane_id: "p1", step: { n: 1, instruction: "Go to Changi", goal: "", done_when: "", kind: "once" } });
    assert.ok(token);
    await pane.actor.act({ kind: "type", ref: "e1", text: "Changi" });
    const saved = await port.learnEnd!({ pane_id: "p1", token: token!, step: { n: 1, instruction: "Go to Changi", goal: "", done_when: "", kind: "once" }, confirmed: false });
    assert.equal(saved, undefined);
    assert.deepEqual(await nodeLearnSkillCard(APP), []);
    // the pane's own act is back: a second step can be followed
    assert.ok(await port.learnBegin!({ pane_id: "p1", step: { n: 2, instruction: "Turn on Live Flights", goal: "", done_when: "", kind: "once" } }));
  });
});

test("R122: a pane that is already followed, or a step with no actions, saves nothing", async () => {
  await withWiring(async (_w, pane) => {
    const port = nodeStepPort();
    const step = { n: 1, instruction: "Turn on Live Flights", goal: "", done_when: "", kind: "once" as const };
    const token = await port.learnBegin!({ pane_id: "p1", step });
    assert.ok(token);
    assert.equal(await port.learnBegin!({ pane_id: "p1", step }), undefined, "one recording per pane");
    assert.equal(await port.learnBegin!({ pane_id: "nope", step }), undefined, "a pane this node does not have is not followed");
    const none = await port.learnEnd!({ pane_id: "p1", token: token!, step, confirmed: true });
    assert.equal(none, undefined, "the agent did nothing on the page: there is nothing to save");
    void pane;
  });
});

test("R122: a skill a step ran keeps its test result when it worked here, and fails it when it did not", async () => {
  await withWiring(async (w, pane) => {
    const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
    await w.service.events(s.id, [{ type: "down", x: 150, y: 35, button: "left", clicks: 1 }, ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c }))]);
    await w.service.stop(s.id);
    void pane;
    const port = nodeStepPort();
    const name = (await nodeLearnSkillCard(APP))[0]!.name;
    await port.skillResult!({ pane_id: "p1", name, confirmed: false, message: "the page changed" });
    assert.equal((await w.skillCard(APP))[0]!.status, "not_working");
    await port.skillResult!({ pane_id: "p1", name, confirmed: true, message: "Done." });
    assert.equal((await w.skillCard(APP))[0]!.status, "working");
    // a name that is not a skill changes nothing and never throws
    await port.skillResult!({ pane_id: "p1", name: "no such skill", confirmed: false, message: "x" });
  });
});

test("R122: the node with no learning service follows nothing", async () => {
  const port = nodeStepPort();
  assert.equal(await port.learnBegin!({ pane_id: "p1", step: { n: 1, instruction: "x", goal: "", done_when: "", kind: "once" } }), undefined);
  await port.skillResult!({ pane_id: "p1", name: "x", confirmed: true, message: "" });
});

test("R122: the skill's spoken name is the step's own words, short", () => {
  assert.equal(stepSkillTitle({ instruction: "Turn on Live Flights." }), "Turn on Live Flights");
  assert.equal(stepSkillTitle({ instruction: "x".repeat(200) }).length, 80);
});

test("R160: the step port lists only the app's WORKING skills for the step prompt (an untested or failed one is not offered)", async () => {
  await withWiring(async (w, pane) => {
    const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
    await w.service.events(s.id, [{ type: "down", x: 150, y: 35, button: "left", clicks: 1 }, ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c }))]);
    await w.service.stop(s.id);
    void pane;
    const port = nodeStepPort();
    const name = (await nodeLearnSkillCard(APP))[0]!.name;
    await port.skillResult!({ pane_id: "p1", name, confirmed: false, message: "the page changed" });
    assert.deepEqual(await port.appSkills!({ app: APP }), [], "a skill that failed its test is not offered");
    await port.skillResult!({ pane_id: "p1", name, confirmed: true, message: "Done." });
    const list = await port.appSkills!({ app: APP });
    assert.deepEqual(list.map((k) => k.name), [name]);
    assert.ok(typeof list[0]!.goal === "string" && Array.isArray(list[0]!.inputs));
    assert.deepEqual(await port.appSkills!({ app: "http://other.test" }), [], "another app's skills are never offered");
  });
});
