// The plan card in Agent Chat lists every step in full and, once approved, stays a
// full message marked "Approved at hh:mm" (not one collapsed line, not pushed out by later approvals); the mission chat gets the same plan
// when it starts. Real chat approvals, real planner parse, real fan-out over a real Missions store (SQLite in a temp dir) and its chat projection.
// The card and the mission chat show ONE
// short line per step ("Step 2: ... (skill: ...)"), no longer the blocks (machine, skill with inputs, goal, done when, repeats). The full
// blocks are still built, now only on an explicit ask (formatPlanDetail(..., { full: true })), so assertFullPlan stays, run on that. The three
// tests below that read the card / the chat check the short text (assertShortPlan).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { createChatApprovals, type PlanApprovalStep, type PlanDecisionHandler } from "./approvals.ts";
import type { MissionCard } from "../card/types.ts";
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

/** The Changi plan as the owner reads it by default: a head line and one short line per step, the skill named only where one is used. */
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

/** Every detail of the Changi plan, as the owner reads it when the detail is asked for (full: true). */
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

const OSIRIS_ORIGIN = "https://osiris.example.test";
const GEV_ORIGIN = "https://gev.example.test";
const CARD_MACHINES = { n_eff: "trellis-m-effibit01", n_ryz: "Ryzen" };
type CardPlanStep = Omit<PlanApprovalStep, "app"> & {
  app: { app_id: string; source: "web"; origin: string; name: string };
  card: MissionCard;
  after: number[];
};

function makeCardSteps(mission_id = "m-cards"): CardPlanStep[] {
  return [
    {
      step_no: 1,
      instruction: "Route Marina Bay Sands to Sentosa and report time and distance",
      assignee: "minion:n_eff",
      app_origin: OSIRIS_ORIGIN,
      app: { app_id: "osiris", source: "web", origin: OSIRIS_ORIGIN, name: "OSIRIS" },
      after: [],
      card: {
        card_version: 1,
        card_id: `${mission_id}/c1`,
        mission_id,
        mission_name: "MBS to Sentosa route",
        card_no: 1,
        cards: 2,
        title: "Route Marina Bay Sands to Sentosa and report time and distance",
        objective: "Route MBS to Sentosa.",
        apps: [{ app_id: "osiris", source: "web", origin: OSIRIS_ORIGIN, name: "OSIRIS", where: "either", owner_tab_rules: false }],
        constraints: [],
        limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
        information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
        gates: [
          { id: "g1", says: "route shown on the page", check: "page", expect: ["Sentosa"], required: true },
          { id: "g2", says: "minutes and km given", check: "answer", fields: { minutes: "number" }, required: true },
          { id: "g3", says: "they match the page", check: "page_matches_answer", fields: ["minutes"], required: true },
        ],
        returns: { minutes: "number" },
        watch: null,
        mode: "advisor",
        plan_approved: false,
        after: [],
      },
    },
    {
      step_no: 2,
      instruction: "Fly to Sentosa and show it in view",
      assignee: "minion:n_ryz",
      app_origin: GEV_ORIGIN,
      app: { app_id: "gev", source: "web", origin: GEV_ORIGIN, name: "GEV" },
      after: [1],
      card: {
        card_version: 1,
        card_id: `${mission_id}/c2`,
        mission_id,
        mission_name: "MBS to Sentosa route",
        card_no: 2,
        cards: 2,
        title: "Fly to Sentosa and show it in view",
        objective: "Show Sentosa in view.",
        apps: [{ app_id: "gev", source: "web", origin: GEV_ORIGIN, name: "GEV", where: "either", owner_tab_rules: false }],
        constraints: [],
        limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
        information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
        gates: [{ id: "g1", says: "Sentosa in view", check: "page", expect: ["Sentosa"], required: true }],
        returns: {},
        watch: null,
        mode: "advisor",
        plan_approved: false,
        after: [1],
      },
    },
  ];
}

const EXPECTED_CARD_PLAN = [
  "Plan for MBS to Sentosa route (2 cards, in this order):",
  "1. effibit01 · OSIRIS · Route Marina Bay Sands to Sentosa and report time and distance",
  "   Done when: route shown on the page; minutes and km given; they match the page",
  "2. Ryzen · GEV · Fly to Sentosa and show it in view · waits for card 1",
  "   Done when: Sentosa in view",
].join("\n");

test("MC6: formatPlanDetail and postPlan render a 2-card plan with the design 8.4 lines; steps rows unchanged", async () => {
  const steps = makeCardSteps() as unknown as PlanApprovalStep[];
  assert.equal(formatPlanDetail({ mission_id: "m-cards", title: "MBS to Sentosa route", steps, machines: CARD_MACHINES }), EXPECTED_CARD_PLAN);
  assertShortPlan(formatPlanDetail({ mission_id: "m-1", title: "Changi departure", steps: STEPS, machines: { n_eff: "trellis-m-effibit01" } }));

  const decisions: Parameters<PlanDecisionHandler>[0][] = [];
  const chat = createChatApprovals({
    runApprovals: null,
    decide: async () => {},
    onPlanDecision: (p) => {
      decisions.push(p);
    },
    now: clock(),
  });

  const posted = chat.postPlan({ mission_id: "m-cards", revision: 1, title: "MBS to Sentosa route", steps, machines: CARD_MACHINES });
  assert.equal(posted.approval.state, "pending");
  assert.equal(posted.text, `${EXPECTED_CARD_PLAN}\n\nApprove to run, Change to revise, or Cancel to stop.`);

  const approved = await chat.decide(posted.approval.request_id, "approve", "cheng");
  assert.equal(approved.state, "approved");
  const approvedMsg = chat.messages().find((m) => m.approval.request_id === posted.approval.request_id);
  assert.ok(approvedMsg);
  assert.equal(approvedMsg!.approval.state, "approved");
  assert.equal(approvedMsg!.text, `Approved at ${clockWords(approved.decided_at)}. Running now.\n\n${EXPECTED_CARD_PLAN}`);

  const postedChange = chat.postPlan({ mission_id: "m-cards-chg", revision: 1, title: "MBS to Sentosa route", steps, machines: CARD_MACHINES });
  const changed = await chat.decide(postedChange.approval.request_id, "change", "cheng", "Use Ryzen for card 1");
  assert.equal(changed.state, "changed");
  const changedMsg = chat.messages().find((m) => m.approval.request_id === postedChange.approval.request_id);
  assert.equal(changedMsg?.approval.state, "changed");
  assert.equal(changedMsg?.text, "Change requested: Plan for MBS to Sentosa route (2 cards, in this order): Re-planning.");

  const postedCancel = chat.postPlan({ mission_id: "m-cards-can", revision: 1, title: "MBS to Sentosa route", steps, machines: CARD_MACHINES });
  const cancelled = await chat.decide(postedCancel.approval.request_id, "cancel", "cheng");
  assert.equal(cancelled.state, "cancelled");
  const cancelledMsg = chat.messages().find((m) => m.approval.request_id === postedCancel.approval.request_id);
  assert.equal(cancelledMsg?.approval.state, "cancelled");
  assert.equal(cancelledMsg?.text, "Cancelled: Plan for MBS to Sentosa route (2 cards, in this order): Mission ended.");

  assert.deepEqual(decisions, [
    { mission_id: "m-cards", revision: 1, decision: "approve", by: "cheng" },
    { mission_id: "m-cards-chg", revision: 1, decision: "change", by: "cheng", note: "Use Ryzen for card 1" },
    { mission_id: "m-cards-can", revision: 1, decision: "cancel", by: "cheng" },
  ]);
});

test("MC6: sayPlan via missionStart posts Running 2 cards header for auto-start and approved start, and falls back to steps on version gate", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc6-say-plan-"));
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

  const makeFleetStatus = (effVersion: string | null = "1.3.0") => async () => ({
    nodes: [
      { node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [OSIRIS_ORIGIN] },
      { node_id: "n_ryz", name: "Ryzen", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [GEV_ORIGIN] },
    ],
    health: [
      { node_id: "n_eff", state: "online", info: effVersion ? { aux_version: effVersion } : {} },
      { node_id: "n_ryz", state: "online", info: { aux_version: "1.3.0" } },
    ],
  });

  const createPlannedCardsMission = async (): Promise<string> => {
    const { mission } = await api.create({
      text: "MBS to Sentosa route",
      name: "MBS to Sentosa route",
      fields: {
        objective: "MBS to Sentosa route",
        plan_style: "cards",
        apps: [
          { app_id: "osiris", source: "web", origin: OSIRIS_ORIGIN, name: "OSIRIS" },
          { app_id: "gev", source: "web", origin: GEV_ORIGIN, name: "GEV" },
        ],
      },
    });
    const id = mission.mission_id;
    await api.record("mission_planned", { mission_id: id, revision: 1, steps: makeCardSteps(id), by: "overlord" });
    await api.transition({ mission_id: id, to: "planned", by: "overlord" });
    return id;
  };

  let n = 0;
  const tasks = { create: async () => ({ task: { task_id: `t-${++n}` }, created: true }) };

  try {
    // Case 1: Operator/Supervisor auto-start (plan_approved omitted)
    const id1 = await createPlannedCardsMission();
    const res1 = await missionStart({ missions: api as never, fleetStatus: makeFleetStatus("1.3.0"), tasks }, { mission_id: id1, by: "overlord" });
    assert.equal(res1.state, "running");
    assert.equal(api.get({ mission_id: id1 }).mission.state, "running");
    const planMsgs1 = projectChat(ledger, { task: () => null }, { mission_id: id1 }).filter((m) => /^Plan started at \d\d:\d\d\./.test(m.text));
    assert.equal(planMsgs1.length, 1);
    assert.match(planMsgs1[0]!.text, /^Plan started at \d\d:\d\d\. Running 2 cards:\n\n/);
    assert.equal(planMsgs1[0]!.text.replace(/^Plan started at \d\d:\d\d\. Running 2 cards:\n\n/, ""), EXPECTED_CARD_PLAN);

    // Case 2: Apprentice approved start (plan_approved: true)
    const id2 = await createPlannedCardsMission();
    const res2 = await missionStart({ missions: api as never, fleetStatus: makeFleetStatus("1.3.0"), tasks }, { mission_id: id2, by: "human:cheng", plan_approved: true });
    assert.equal(res2.state, "running");
    assert.equal(api.get({ mission_id: id2 }).mission.state, "running");
    const planMsgs2 = projectChat(ledger, { task: () => null }, { mission_id: id2 }).filter((m) => /^Plan approved at \d\d:\d\d\./.test(m.text));
    assert.equal(planMsgs2.length, 1);
    assert.match(planMsgs2[0]!.text, /^Plan approved at \d\d:\d\d\. Running 2 cards:\n\n/);
    assert.equal(planMsgs2[0]!.text.replace(/^Plan approved at \d\d:\d\d\. Running 2 cards:\n\n/, ""), EXPECTED_CARD_PLAN);

    // Case 3: Version-gate fallback to steps (n_eff missing aux_version in health)
    const id3 = await createPlannedCardsMission();
    const res3 = await missionStart({ missions: api as never, fleetStatus: makeFleetStatus(null), tasks }, { mission_id: id3, by: "overlord" });
    assert.equal(res3.state, "running");
    assert.equal(api.get({ mission_id: id3 }).mission.state, "running");
    const chat3 = projectChat(ledger, { task: () => null }, { mission_id: id3 });
    assert.ok(chat3.some((m) => m.text === "trellis-m-effibit01 did not say which Kheira it runs, so this mission runs as steps"));
    const planMsgs3 = chat3.filter((m) => /^Plan started at \d\d:\d\d\./.test(m.text));
    assert.equal(planMsgs3.length, 1);
    assert.match(planMsgs3[0]!.text, /^Plan started at \d\d:\d\d\. Running these steps:/);
    assert.doesNotMatch(planMsgs3[0]!.text, /Running 2 cards:/);
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
