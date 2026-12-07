// R147 (Cheng: "i want to know the steps from the planning in details and the skills to use to execute the plan.") and R148(b) ("the plan
// when approved should remain the chat and not disappear"): the plan card in Agent Chat lists every step in full and, once approved, stays a
// full message marked "Approved at hh:mm" (not one collapsed line, not pushed out by later approvals); the mission chat gets the same plan
// when it starts. Real chat approvals, real planner parse, real fan-out over a real Missions store (SQLite in a temp dir) and its chat projection.
// R161 (Cheng 7 Dec: "The planner output should be straight forward ...") changed this file on purpose: the card and the mission chat show ONE
// short line per step ("Step 2: ... (skill: ...)"), no longer the R147 blocks (machine, skill with inputs, goal, done when, repeats). The R147
// blocks are still built, now only on an explicit ask (formatPlanDetail(..., { full: true })), so assertFullPlan stays, run on that. The three
// tests below that read the card / the chat check the short text (assertShortPlan).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { createChatApprovals, type PlanApprovalStep } from "./approvals.ts";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import { projectChat, type ChatEvent } from "../chat/project.ts";
import { missionStart } from "../plan/fanout.ts";
import { clockWords, formatPlanDetail } from "../plan/plan_words.ts";

const APP = "https://gev.example.test";
const STEPS: PlanApprovalStep[] = [
  { step_no: 1, instruction: "Put Singapore Changi Airport in view", assignee: "minion:n_eff", app_origin: APP, goal: "the map shows Changi", done_when: "the place readout shows Singapore Changi Airport", kind: "once", way_hint: { skill: "Search and fly to a place", inputs: { place: "Singapore Changi Airport" } } },
  { step_no: 2, instruction: "Find one aircraft leaving Changi", assignee: "minion:n_eff", app_origin: APP, done_when: "the answer names its callsign", kind: "once", way_hint: { skill: "command:Aircraft in area", inputs: { "area.place": "Singapore Changi Airport", "area.radius_km": "30", pick: "on_ground=false; lowest altitude_m" } } },
  { step_no: 3, instruction: "Open the chosen aircraft's details panel. No tested skill yet.", assignee: "minion:n_eff", app_origin: APP, done_when: "the details panel shows its callsign", kind: "once", way_hint: "agent" },
  { step_no: 4, instruction: "Track the chosen aircraft for 10 minutes", assignee: "minion:n_eff", app_origin: APP, done_when: "each answer has newer track points", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@id" } } },
];

function clock(start = "2026-12-07T00:15:00.000Z") {
  let t = Date.parse(start);
  return () => new Date((t += 1000));
}

/** R161: the Changi plan as the owner reads it by default: a head line and one short line per step, the skill named only where one is used. */
function assertShortPlan(text: string): void {
  const lines = text.split("\n").filter((l) => /^(Plan for|Step \d+:)/.test(l));
  assert.deepEqual(lines, [
    "Plan for Changi departure (4 steps; agents use a learned skill when one fits):",
    "Step 1: Put Singapore Changi Airport in view (skill: Search and fly to a place)",
    "Step 2: Find one aircraft leaving Changi (skill: Aircraft in area)",
    "Step 3: Open the chosen aircraft's details panel",
    "Step 4: Track the chosen aircraft for 10 minutes (skill: Get aircraft track)",
  ]);
  assert.doesNotMatch(text, /Machine:|Done when|Goal:|Repeats:|No skill|No tested skill|way_hint|"skill"|\{|minion:|n_eff|gev\.example/, "plain words: no blocks, JSON, ids or addresses");
}

/** Every R147 detail of the Changi plan, as the owner reads it when the detail is asked for (full: true). */
function assertFullPlan(text: string): void {
  assert.match(text, /Plan for Changi departure \(4 steps\):/);
  assert.match(text, /1\. Put Singapore Changi Airport in view\n   Machine: effibit01, in https:\/\/gev\.example\.test\n   Skill: "Search and fly to a place" with place: Singapore Changi Airport\.\n   Goal: the map shows Changi\n   Done when: the place readout shows Singapore Changi Airport/);
  assert.match(text, /2\. Find one aircraft leaving Changi\n   Machine: effibit01, .*\n   App command: "Aircraft in area" \(the app answers by itself, no clicks\) with area place: Singapore Changi Airport, area radius km: 30, choose by "on_ground=false; lowest altitude_m"\.\n   Done when: the answer names its callsign/);
  assert.match(text, /3\. Open the chosen aircraft's details panel\. No tested skill yet\.\n   Machine: effibit01, .*\n   No skill: the agent works the page itself, because no tested skill of this app does this step yet\.\n   Done when: the details panel shows its callsign/);
  assert.match(text, /4\. Track the chosen aircraft for 10 minutes\n.*\n   App command: "Get aircraft track" .* with icao24: the id an earlier step found, run again at every check\.\n   Done when: each answer has newer track points\n   Repeats: checks every 30 s for 10 min$/m);
  assert.doesNotMatch(text, /way_hint|"skill"|\{|minion:|n_eff/, "plain words, no JSON or ids");
}

test("R147 / R161: the plan card in Agent Chat is one short line per step; the R147 detail is built only when asked for", () => {
  const chat = createChatApprovals({ runApprovals: null, decide: async () => {}, now: clock() });
  const msg = chat.postPlan({ mission_id: "m-1", revision: 1, title: "Changi departure", steps: STEPS, machines: { n_eff: "trellis-m-effibit01" } });
  assertShortPlan(msg.text);
  assert.match(msg.text, /\n\nApprove to run, Change to revise, or Cancel to stop\.$/);
  assertFullPlan(formatPlanDetail({ mission_id: "m-1", title: "Changi departure", steps: STEPS, machines: { n_eff: "trellis-m-effibit01" } }, { full: true }));
});

test("R148(b): after Approve the plan stays in the chat as a full message marked Approved at hh:mm, even past the message limit", async () => {
  const now = clock();
  const chat = createChatApprovals({ runApprovals: null, decide: async () => {}, now, max: 5 });
  chat.postPlan({ mission_id: "m-1", revision: 1, title: "Changi departure", steps: STEPS, machines: { n_eff: "trellis-m-effibit01" } });
  const out = await chat.decide("plan:m-1:r1", "approve", "cheng");
  assert.equal(out.state, "approved");
  // the mission's clicks then ask for many approvals (more than the chat keeps; closed ones, a pending card is never dropped): the approved plan is not the one pushed out
  for (let i = 0; i < 12; i++) chat.notice({ request_id: `pane-${i}`, state: "approved", pane_id: "p1", step: 1, kind: "click", label: "click", summary: `click ${i}`, wait_ms: 60_000, deadline: now().getTime() + 60_000 });
  const msgs = chat.messages();
  assert.equal(msgs.length, 5);
  const plan = msgs.find((m) => m.approval.kind === "plan");
  assert.ok(plan, "the approved plan is still in the chat history");
  assert.equal(plan!.approval.state, "approved");
  assert.ok(plan!.text.startsWith(`Approved at ${clockWords(out.decided_at)}. Running now.\n\n`), plan!.text.slice(0, 80));
  assertShortPlan(plan!.text);
});

test("R147 / R148(b): once the approved plan starts, the mission chat holds the whole plan as a normal message", async () => {
  const dir = mkdtempSync(join(tmpdir(), "r147-plan-chat-"));
  const ledger: ChatEvent[] = [];
  let i = 0;
  const now = clock();
  const api = new Missions({
    store: new MissionStore(join(dir, "mission.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        const seq = ledger.length + 1;
        ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: now().toISOString(), payload: structuredClone(e.payload) });
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: now().toISOString() };
      }),
    newId: () => `m-${String(++i).padStart(26, "0")}`,
    now,
  });
  try {
    const { mission } = await api.create({ text: "Changi departure", fields: { objective: "Changi departure", systems: [APP] } });
    const id = mission.mission_id;
    await api.record("mission_planned", { mission_id: id, revision: 1, steps: STEPS, by: "overlord" });
    await api.transition({ mission_id: id, to: "planned", by: "overlord" });
    const fleetStatus = async () => ({ nodes: [{ node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
    let n = 0;
    const tasks = { create: async () => ({ task: { task_id: `t-${++n}` }, created: true }) };
    await missionStart({ missions: api as never, fleetStatus, tasks }, { mission_id: id, by: "human:cheng", plan_approved: true });
    const said = projectChat(ledger, { task: () => null }, { mission_id: id }).filter((m) => /^Plan approved at \d\d:\d\d\. Running these steps:/.test(m.text));
    assert.equal(said.length, 1, "one plan message in the mission chat");
    assertShortPlan(said[0]!.text);
    // starting again (resume) does not say it twice
    await missionStart({ missions: api as never, fleetStatus, tasks }, { mission_id: id, by: "human:cheng" });
    assert.equal(projectChat(ledger, { task: () => null }, { mission_id: id }).filter((m) => /^Plan approved at/.test(m.text)).length, 1);
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
