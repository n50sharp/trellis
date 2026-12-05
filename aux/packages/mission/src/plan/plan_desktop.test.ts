// R113l (docs/69-mission-apps.md): a plan with a desktop-app step is checked before the run: a machine without desktop support is refused
// in plain words, a machine with it is accepted. Fakes at the edge only (fleet.status, the planner's reply).
import { test } from "node:test";
import assert from "node:assert/strict";
import { missionPlan, parsePlanReply, planningPrompt, type MissionRecord } from "./index.ts";
import { planMission } from "./turn.ts";

const WEB = "https://mail.test";
const mission: MissionRecord = {
  mission_id: "m-1",
  objective: "copy the newest mail into Notepad",
  success_criteria: ["the mail text is in Notepad"],
  apps: [WEB, { app_id: "notepad", source: "desktop", name: "Notepad", command: "notepad" }],
  constraints: [],
  state: "draft",
  plan_revision: 0,
};
const missions = { get: () => ({ mission, tasks: [] }), transition: async () => ({}), record: async () => ({}) };
const status = (winCaps: string[]) => ({
  nodes: [
    { node_id: "n-lin", role: "minion", name: "linbox", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [WEB] },
    { node_id: "n-win", role: "minion", name: "winbox", state: "active", scopes: ["work"], capabilities: winCaps, pane_apps: [WEB] },
  ],
});
const reply = (assignee: string) => JSON.stringify({ steps: [{ instruction: "Type the mail text into Notepad", assignee, app_origin: "notepad" }] });

test("a desktop step on a machine without desktop support is refused at plan time, in plain words", async () => {
  const ctx = await missionPlan({ missions: missions as never, fleetStatus: async () => status(["web", "desktop"]) }, { mission_id: "m-1" });
  const r = parsePlanReply(reply("minion:n-lin"), ctx);
  assert.equal(r.ok, false);
  const msg = (r as { error: string }).error;
  assert.match(msg, /linbox/);
  assert.match(msg, /desktop apps/i);
  assert.match(msg, /Notepad/);
  assert.doesNotMatch(msg.split("|")[0]!, /capabilit/i, "the owner reads the part before the bar: no jargon");
});

test("a desktop step on a machine with desktop support is accepted and keeps its app id", async () => {
  const ctx = await missionPlan({ missions: missions as never, fleetStatus: async () => status(["web", "desktop"]) }, { mission_id: "m-1" });
  const r = parsePlanReply(reply("minion:n-win"), ctx);
  assert.ok(r.ok);
  assert.equal((r as { steps: Array<{ app_id?: string }> }).steps[0]!.app_id, "notepad");
});

test("a desktop step given by capability stays planned (the capability gap asks the owner), as before", async () => {
  const ctx = await missionPlan({ missions: missions as never, fleetStatus: async () => status(["web"]) }, { mission_id: "m-1" });
  assert.ok(parsePlanReply(reply("capability:desktop"), ctx).ok);
});

test("planning ends in a plain plan_invalid when every attempt names a machine without desktop support, and tells the planner which machine to use", async () => {
  const prompts: string[] = [];
  const api = { get: () => ({ mission, tasks: [] }), transition: async () => ({}), record: async () => ({}) };
  const out = await planMission(
    { missions: api as never, fleetStatus: async () => status(["web", "desktop"]), runTurn: async (a: { prompt: string }) => (prompts.push(a.prompt), { text: reply("minion:n-lin") }) } as never,
    "m-1",
  );
  assert.equal(out.state, "draft");
  const said = (out as { said: string }).said;
  assert.match(said, /^I could not plan this mission: step 1: /);
  assert.match(said, /linbox cannot run desktop apps/);
  assert.ok(!said.includes("\n") && !/capabilit|minion|app_origin/i.test(said), "R69: one plain line, no field names");
  assert.match(prompts[1] ?? "", /desktop/i, "the repair note tells the planner what was wrong");
});

test("the planning prompt tells the planner that a desktop app goes to a machine with desktop support", async () => {
  const ctx = await missionPlan({ missions: missions as never, fleetStatus: async () => status(["web", "desktop"]) }, { mission_id: "m-1" });
  assert.match(planningPrompt(ctx), /desktop app/i);
});
