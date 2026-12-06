// R134 SRC-3: the planner's app card lists skills whose first way is an app command first, marked "(command)" (design section 5).
import assert from "node:assert/strict";
import test from "node:test";
import { plannerSkillCard } from "./params.ts";
import type { LearnedSkillData, LearnedSkillInfo } from "./types.ts";

const APP = { name: "Weather desk", origin: "https://weather.example.test" };
const mk = (name: string, o: { tool?: boolean; direct?: boolean; status?: "working" | "not_working" | "untested" } = {}) => {
  const data: LearnedSkillData = {
    v: 1,
    app: APP,
    name,
    start_url: `${APP.origin}/`,
    steps: [],
    goal: { text: `Goal of ${name}`, objective: name },
    ...(o.tool ? { tool: { via: "mcp" as const, endpoint: "/mcp", steps: [{ tool: "t", args: {}, kind: "read" as const }] } } : {}),
    test: { status: o.status ?? "working", at: "2026-12-06T10:00:00.000Z" },
  };
  const info = { id: `learned-weather-${name}`, name, app: APP, inputs: [] } as unknown as LearnedSkillInfo;
  return { info, data };
};

test("planner card: skills that start with an app command come first and say so; others keep their order", () => {
  const list = [mk("Click path"), mk("Cities", { tool: true }), mk("Another click path"), mk("Forecast", { tool: true })];
  const card = plannerSkillCard(list);
  assert.deepEqual(card.map((c) => c.name), ["Cities", "Forecast", "Click path", "Another click path"]);
  assert.deepEqual(card.map((c) => c.goal), ["Goal of Cities (command)", "Goal of Forecast (command)", "Goal of Click path", "Goal of Another click path"]);
});

test("planner card: the list the caller passed is in the same order, so a caller that pairs by position (service.plannerAbilities) stays right", () => {
  const list = [mk("Click path", { status: "not_working" }), mk("Cities", { tool: true, status: "working" })];
  const card = plannerSkillCard(list);
  assert.equal(card.length, list.length);
  card.forEach((c, i) => assert.equal(c.name, list[i]!.info.name));
});

test("planner card: with no command skill nothing moves and nothing is marked; the app filter still works", () => {
  const plain = [mk("B"), mk("A")];
  assert.deepEqual(plannerSkillCard(plain).map((c) => c.goal), ["Goal of B", "Goal of A"]);
  const other = mk("Elsewhere", { tool: true });
  other.info = { ...other.info, app: { name: "Other", origin: "https://o.example.test" } } as LearnedSkillInfo;
  assert.deepEqual(plannerSkillCard([other, mk("Forecast", { tool: true })], APP.origin).map((c) => c.name), ["Forecast"]);
});
