// R112d (Kheira v1.0.4): what the mission runner gets from this node's learning service to run a planned once step: run a learned skill by
// name with its inputs, look at the page structure (names and on/off states, never pixels), and the planner's skill card with test status.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, nodeLearnSkillCard, nodeStepPort, type LearnPaneController } from "./wire_learn.ts";

const APP = "http://maps.test:8080";

test("R112d: nodeStepPort runs a learned skill with its inputs, looks at the page, and the skill card says its status", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trellis-wire-steps-"));
  try {
    const typed: string[] = [];
    const view = {
      url: `${APP}/world`,
      title: "World map",
      viewport: { w: 1280, h: 800 },
      refs: [
        { ref: "e1", role: "textbox", name: "Search", box: { x: 100, y: 20, w: 140, h: 30 } },
        { ref: "e2", role: "switch", name: "Live Flights", checked: true },
        { ref: "e3", role: "switch", name: "Weather", checked: false },
        { ref: "e4", role: "textbox", name: "Password", sensitive: true },
      ],
    };
    const ctl: LearnPaneController = {
      list: () => [{ pane_id: "p1", app: "World map", url: `${APP}/world` }],
      get: (id) =>
        id === "p1"
          ? {
              app: APP,
              actor: {
                driver: { snapshot: async () => view },
                act: async (req) => {
                  const r = req as { kind?: string; text?: string };
                  if (r.kind === "type" && typeof r.text === "string") typed.push(r.text);
                  return { ok: true, summary: "typed" };
                },
              },
              page: { send: async () => ({}) },
            }
          : undefined,
    };
    const w = createLearnWiring({ controller: ctl, stateDir: dir, append: async () => {}, settleMs: 0, approvals: createRunApprovals(), mode: () => "advisor", machine: () => "test", closePollMs: 20 })!;
    assert.ok(w);
    try {
      const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
      await w.service.events(s.id, [
        { type: "down", x: 150, y: 35, button: "left", clicks: 1 },
        ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c })),
      ]);
      await w.service.stop(s.id);
      typed.length = 0;

      const port = nodeStepPort();
      const res = await port.runSkill!({ pane_id: "p1", name: "Go to [place]", inputs: { place: "Tokyo" } });
      assert.equal(res.status, "done");
      assert.deepEqual(typed, ["Tokyo"], "the blank was filled with the step's input");

      const page = await port.look("p1");
      assert.ok(page.includes('page "World map"'));
      assert.ok(page.includes('switch "Live Flights" [on]'));
      assert.ok(page.includes('switch "Weather" [off]'));
      assert.ok(page.includes('textbox "Search"'));
      assert.ok(!page.some((l) => /Password/.test(l)), "a password field is never read out");

      const card = await nodeLearnSkillCard(APP);
      assert.equal(card.length, 1);
      assert.equal(card[0]!.name, "Go to [place]");
      assert.deepEqual(card[0]!.inputs, ["place"]);
      assert.ok(["working", "not_working", "untested"].includes(card[0]!.status));
      assert.deepEqual(await nodeLearnSkillCard("http://other.test"), []);
    } finally {
      w.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("R112d: with no learning service on the node, the step port cannot run a skill and sees an empty page", async () => {
  const port = nodeStepPort();
  await assert.rejects(() => port.runSkill!({ pane_id: "p1", name: "x", inputs: {} }), /learning service is not running/);
  assert.deepEqual(await port.look("p1"), []);
  assert.deepEqual(await nodeLearnSkillCard(), []);
});
