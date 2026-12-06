// D109a (Kheira v1.0.8): the planner writes done_when as what the page SHOWS, with no values it made up itself.
import assert from "node:assert/strict";
import { test } from "node:test";

import { planningPrompt } from "./turn.ts";
import type { PlanContext } from "./parse.ts";

const ctx: PlanContext = {
  mission: {
    mission_id: "m-1",
    objective: "Move the map view to an airport",
    success_criteria: ["the view is there"],
    scope: null,
    apps: [],
    time_window: null,
    constraints: [],
    interests: [],
    state: "draft",
    plan_revision: 0,
  },
  allowed_apps: ["https://eye.example.test"],
  minions: [],
};

const prompt = () => planningPrompt(ctx);

test("the prompt says done_when names what the page SHOWS when done", () => {
  const p = prompt();
  assert.match(p, /done_when names what the page SHOWS/);
  assert.match(p, /place name/);
  assert.match(p, /panel title/);
  assert.match(p, /switch (saying )?ON/);
});

test("the prompt forbids coordinates, ids or values the planner made up", () => {
  const p = prompt();
  assert.match(p, /never .*coordinates.*(invented|made up)/i);
  assert.match(p, /never .*\bids\b.*(invented|made up)/i);
  assert.match(p, /never .*values.*(invented|made up)/i);
});

test("the prompt allows numbers only when the owner gave them", () => {
  assert.match(prompt(), /numbers only when the owner gave them/i);
});
