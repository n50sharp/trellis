// REVIEW repro (t_de76af60): keepFirstSkills falls back to the step's POSITION when the words differ and the counts match, so a repair
// that reorders two steps (new words, every hint "direct") gets each step the OTHER step's skill.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type PlanContext } from "./parse.ts";
import { keepFirstSkills, parsePlanReply } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const CARD: AbilitySkill[] = [
  { name: "Search and fly to a place", inputs: ["place"], goal: "The map flies to [place]", status: "working", way: "address" },
  { name: "Turn on live flight", inputs: [], goal: "The Live Flights layer switch says ON", status: "working", way: "clicks" },
];
const status = async () => ({ nodes: [{ node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const ctxOf = (): Promise<PlanContext> =>
  missionPlan(
    {
      missions: { get: () => ({ mission: { mission_id: "m-1", objective: "Track a flight", success_criteria: ["x"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 }, tasks: [] }) } as never,
      fleetStatus: status,
      appAbilities: collectAppAbilities(async () => ({ skills: CARD })),
    },
    { mission_id: "m-1" },
  );
const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };

test("review: a reordered repair with new words gets the skills swapped between steps", async () => {
  const ctx = await ctxOf();
  const first = JSON.stringify({
    steps: [
      { ...on, instruction: "Fly the map to Changi", way_hint: JSON.stringify({ skill: "Search and fly to a place", inputs: { place: "Changi" } }) },
      { ...on, instruction: "Switch the Live Flights layer on", way_hint: JSON.stringify({ skill: "Turn on live flight", inputs: {} }) },
    ],
  });
  // the repair: the planner turns the layer on first, then flies, and writes both as "direct"
  const repaired = parsePlanReply(JSON.stringify({ steps: [{ ...on, instruction: "Turn the Live Flights layer ON", way_hint: "direct" }, { ...on, instruction: "Move the view to Changi airport", way_hint: "direct" }] }), ctx);
  assert.ok(repaired.ok);
  const kept = keepFirstSkills(repaired.steps, first, ctx);
  console.log(kept.map((s) => `${s.step_no}. ${s.instruction} -> ${JSON.stringify(s.way_hint)}`).join("\n"));
  const skillOf = (i: number) => (typeof kept[i]!.way_hint === "object" ? (kept[i]!.way_hint as { skill: string }).skill : kept[i]!.way_hint);
  assert.notEqual(skillOf(0), "Search and fly to a place", "step 1 (turn the layer on) must not get the fly-to skill");
  assert.notEqual(skillOf(1), "Turn on live flight", "step 2 (move the view) must not get the layer skill");
});
