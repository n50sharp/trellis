// R112b (Kheira v1.0.4): run_skill with inputs reaches wire_learn's runSkill and types the filled value.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createLearnWiring, nodeLearnAbilities, type LearnPaneController } from "./wire_learn.ts";

test("R112b: runSkill decodes inputs from run_skill and fills blanks on replay", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trellis-wire-params-"));
  try {
    const typed: string[] = [];
    const view = {
      url: "http://maps.test:8080/world",
      title: "World map",
      viewport: { w: 1280, h: 800 },
      refs: [{ ref: "e1", role: "textbox", name: "Search", box: { x: 100, y: 20, w: 140, h: 30 } }],
    };
    const ctl: LearnPaneController = {
      list: () => [{ pane_id: "p1", app: "World map", url: "http://maps.test:8080/world" }],
      get: (id) =>
        id === "p1"
          ? {
              app: "http://maps.test:8080",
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
    const w = createLearnWiring({
      controller: ctl,
      stateDir: dir,
      append: async () => {},
      settleMs: 0,
      approvals: createRunApprovals(),
      mode: () => "advisor",
      machine: () => "test",
      closePollMs: 20,
    })!;
    assert.ok(w);
    const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
    await w.service.events(s.id, [
      { type: "down", x: 150, y: 35, button: "left", clicks: 1 },
      ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c })),
    ]);
    const saved = await w.service.stop(s.id);
    assert.equal(saved.skill?.name, "Go to [place]");

    const res = await w.runSkill({
      pane_id: "p1",
      name: `Go to [place]\u001f${JSON.stringify({ place: "Tokyo" })}`,
      signal: new AbortController().signal,
      view: async () => view,
      step: async (a) => {
        if (a.kind === "type" && typeof a.text === "string") typed.push(a.text);
        return { ok: true, step: 1, kind: String(a.kind ?? ""), summary: "ok" };
      },
    });
    assert.equal(res.status, "done");
    assert.deepEqual(typed, ["Tokyo"]);
    w.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("R112b: wiring.abilities and nodeLearnAbilities return planner skill cards with inputs", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trellis-wire-abilities-"));
  try {
    const view = {
      url: "http://maps.test:8080/world",
      title: "World map",
      viewport: { w: 1280, h: 800 },
      refs: [{ ref: "e1", role: "textbox", name: "Search", box: { x: 100, y: 20, w: 140, h: 30 } }],
    };
    const ctl: LearnPaneController = {
      list: () => [{ pane_id: "p1", app: "World map", url: "http://maps.test:8080/world" }],
      get: (id) =>
        id === "p1"
          ? {
              app: "http://maps.test:8080",
              actor: {
                driver: { snapshot: async () => view },
                act: async () => ({ ok: true, summary: "ok" }),
              },
              page: { send: async () => ({}) },
            }
          : undefined,
    };
    const w = createLearnWiring({
      controller: ctl,
      stateDir: dir,
      append: async () => {},
      settleMs: 0,
      approvals: createRunApprovals(),
      mode: () => "advisor",
      machine: () => "test",
      closePollMs: 20,
    })!;
    assert.ok(w);
    try {
      const s = await w.service.start({ name: "Go to Changi", pane_id: "p1" });
      await w.service.events(s.id, [
        { type: "down", x: 150, y: 35, button: "left", clicks: 1 },
        ...Array.from("Changi").map((c) => ({ type: "key_down" as const, key: c, code: `Key${c}`, text: c })),
      ]);
      const saved = await w.service.stop(s.id);

      // R141: an untested skill is not offered to the planner; once its test run worked it is
      assert.deepEqual(await w.abilities("http://maps.test:8080"), []);
      await w.service.markTest(saved.skill!.id, { status: "working", at: new Date().toISOString() });
      const expected = [{ name: "Go to [place]", inputs: ["place"], goal: "Go to [place]" }];
      assert.deepEqual(await w.abilities("http://maps.test:8080"), expected);
      assert.deepEqual(await nodeLearnAbilities("http://maps.test:8080"), expected);
    } finally {
      w.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
