import assert from "node:assert/strict";
import { test } from "node:test";
import { createCorrelator } from "./correlate.ts";

function rig(mode = "advisor", answer = '{"recommendations":[{"minion":"m1","app_origin":"https://a.example.test","action":"check it","why":"two consoles agree"}]}') {
  const prompts: string[] = [];
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const c = createCorrelator({
    runTurn: async (p) => (prompts.push(p), answer),
    recent: () => [
      { kind: "finding", minion: "m1", text: "login slow" },
      { kind: "observation", minion: "m2", origin: "https://b.example.test" },
    ],
    mission: () => ({ objective: "ship the checkout fix", interests: ["login latency"] }),
    modeOf: () => mode,
    append: async (e) => void events.push(...e),
    now: () => new Date(0),
    debounceMs: 5,
    log: () => {},
  });
  return { c, prompts, events };
}
const finding = { kind: "mission_finding", payload: { mission_id: "ms1" } };

test("a finding triggers one turn and appends parsed recommendations; prompt lists two minions", async () => {
  const { c, prompts, events } = rig();
  c.onEvent(finding);
  await c.idle();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /m1/);
  assert.match(prompts[0], /m2/);
  assert.match(prompts[0], /ship the checkout fix/);
  assert.match(prompts[0], /login latency/);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "mission_recommendation");
  assert.equal(events[0].payload.source, "correlate");
  assert.equal(events[0].payload.text, "check it");
  assert.equal(events[0].payload.origin, "https://a.example.test");
});

test("debounce merges a burst; every 10th pane_observed triggers", async () => {
  const { c, prompts } = rig();
  c.onEvent(finding);
  c.onEvent(finding);
  c.onEvent(finding);
  await c.idle();
  assert.equal(prompts.length, 1);
  for (let i = 0; i < 9; i++) c.onEvent({ kind: "pane_observed", payload: { mission_id: "ms1" } });
  await c.idle();
  assert.equal(prompts.length, 1);
  c.onEvent({ kind: "pane_observed", payload: { mission_id: "ms1" } });
  await c.idle();
  assert.equal(prompts.length, 2);
});

test("non-advisor mission does nothing", async () => {
  const { c, prompts, events } = rig("operator");
  c.onEvent(finding);
  await c.idle();
  assert.equal(prompts.length, 0);
  assert.equal(events.length, 0);
});

test("bad JSON appends nothing", async () => {
  const { c, prompts, events } = rig("advisor", "not json");
  c.onEvent(finding);
  await c.idle();
  assert.equal(prompts.length, 1);
  assert.equal(events.length, 0);
});
