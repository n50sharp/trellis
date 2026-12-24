// v1.3.0 mission cards S3a (item MC3): the overlord planner writes cards when the mission's plan_style is cards.
// docs/v1.3.0/mission-cards-design.md 2.1 (cut rules), 2.2 (field rules), 2.3 (worked example), 8.3 (storage, no schema change),
// 8.5 (who gets which card). A steps mission (the default) keeps today's prompt and rows.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { Missions } from "../store/api.ts";
import { MissionStore } from "../store/store.ts";
import { MissionProjection, type MissionEvent } from "../store/projection.ts";
import { missionPlan, type PlanContext } from "./parse.ts";
import { planMission, planningPrompt, type PlanStep } from "./turn.ts";
import { CARDS_SHAPE, cardsPromptLines, parseCardsReply, type CardsContext } from "./cards_prompt.ts";
import { validateCard } from "../card/validate.ts";

const OSIRIS = "https://osiris.example.test";
const GEV = "https://gev.example.test";
const APPS = [
  { app_id: "osiris", source: "web" as const, name: "OSIRIS", origin: OSIRIS },
  { app_id: "gev", source: "web" as const, name: "GEV", origin: GEV },
];

async function withApi(fn: (api: Missions, events: MissionEvent[], dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "mission-cards-"));
  const events: MissionEvent[] = [];
  let i = 0;
  const api = new Missions({
    store: new MissionStore(join(dir, "fleet.db")),
    append: async (input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> =>
      input.map((e) => {
        const seq = events.length + 1;
        events.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date(0).toISOString(), payload: structuredClone(e.payload) } as MissionEvent);
        return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
      }),
    newId: () => `m-${String(++i).padStart(26, "0")}`,
  });
  try {
    await fn(api, events, dir);
  } finally {
    api.store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const status = async () => ({
  nodes: [
    { node_id: "n1", name: "effibit01", state: "active", scopes: ["view", "work"], capabilities: ["web"], pane_apps: [OSIRIS] },
    { node_id: "n2", name: "ryzen", state: "active", scopes: ["view", "work"], capabilities: ["web"], pane_apps: [GEV] },
  ],
  health: [
    { node_id: "n1", state: "online", info: {} },
    { node_id: "n2", state: "online", info: {} },
  ],
});

/** The worked example card of design 2.3, as the planner may answer it (its own ids, mode and approval are replaced by the parser). */
function workedCard(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    card_version: 1,
    card_id: "m-EXAMPLE/c1",
    mission_id: "m-EXAMPLE",
    mission_name: "MBS to Sentosa route",
    card_no: 1,
    cards: 1,
    title: "Route Marina Bay Sands to Sentosa in OSIRIS and report time and distance",
    objective: "Find the driving route from Marina Bay Sands to Sentosa in OSIRIS and report its travel time and distance.",
    apps: [{ app_id: "osiris", source: "web", origin: OSIRIS, name: "OSIRIS", where: "attached_tab", owner_tab_rules: true }],
    constraints: [
      "Mode: Operator: no question on the happy path; ask before any save, send, delete, buy or upload",
      "Work only in the attached OSIRIS tab; never close it and never leave OSIRIS",
      "Do not reload the page",
      "Time limit 10 minutes",
    ],
    limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
    information: {
      inputs: { start: "Marina Bay Sands", destination: "Sentosa", travel_mode: "driving" },
      from_cards: {},
      skills_hint: [],
      learned: ["OSIRIS sets a place when you pick it from the suggestion list after typing; Enter alone is not needed (K46/K47)"],
      owner_notes: [],
    },
    gates: [
      { id: "G1", says: "A route from Marina Bay Sands to Sentosa is shown in OSIRIS", check: "page", expect: ["Marina Bay Sands", "Sentosa", "min"], required: true },
      { id: "G2", says: "The report gives the travel time in minutes and the distance in km", check: "answer", fields: { route_minutes: "number", distance_km: "number" }, required: true },
      { id: "G3", says: "The reported time and distance are the ones on the page", check: "page_matches_answer", fields: ["route_minutes", "distance_km"], required: false },
    ],
    returns: { route_minutes: "number", distance_km: "number", via: "string?" },
    watch: null,
    mode: "operator",
    plan_approved: true,
    assignee: "minion:n1",
    after: [],
    criterion_refs: [1],
    ...over,
  };
}

/** A short card as the CARDS_SHAPE asks for it (apps by app_origin; the parser fills the bookkeeping). */
function shortCard(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "Fly to Sentosa and show it in view",
    objective: "Show Sentosa in view in GEV.",
    assignee: "minion:n2",
    after: [],
    apps: [{ app_origin: GEV, where: "canvas" }],
    criterion_refs: [],
    constraints: [],
    information: { inputs: { place: "Sentosa" }, skills_hint: [], learned: [], owner_notes: [] },
    gates: [{ id: "G1", says: "Sentosa is in view", check: "page", expect: ["Sentosa"], required: true }],
    returns: {},
    ...over,
  };
}

const reply = (cards: unknown[]): string => JSON.stringify({ cards });

async function cardsMission(api: Missions, fields: Record<string, unknown> = {}): Promise<string> {
  const { mission } = await api.create({
    text: "On effibit01, use OSIRIS to find the driving route from Marina Bay Sands to Sentosa and tell me how long it takes and how far it is.",
    name: "MBS to Sentosa route",
    fields: { objective: "route MBS to Sentosa", success_criteria: ["time and distance reported"], apps: APPS, plan_style: "cards", ...fields } as never,
  });
  return mission.mission_id;
}

function planner(api: Missions, replies: string[], prompts: string[]) {
  return {
    missions: api as never,
    fleetStatus: status as never,
    runTurn: async (r: { prompt: string }) => {
      prompts.push(r.prompt);
      return { text: replies[Math.min(prompts.length, replies.length) - 1]! };
    },
  } as never;
}

function rebuiltTasks(dir: string, events: MissionEvent[], mission_id: string) {
  const store = new MissionStore(join(dir, "rebuilt.db"));
  try {
    new MissionProjection(store).rebuild(events);
    return { tasks: store.tasks(mission_id), mission: store.get(mission_id) };
  } finally {
    store.close();
  }
}

test("plan_style: set by mission.create and mission.update, kept by the projection, steps by default", async () => {
  await withApi(async (api, events, dir) => {
    const plain = await api.create({ text: "plain", fields: { apps: [OSIRIS] } });
    assert.equal("plan_style" in plain.mission, false, "a steps mission reads back as before (no new key)");
    const id = await cardsMission(api);
    assert.equal(api.get({ mission_id: id }).mission.plan_style, "cards");
    assert.equal((events.find((e) => e.kind === "mission_created" && (e.payload as { mission_id: string }).mission_id === id)!.payload as { plan_style?: string }).plan_style, "cards");
    assert.equal(rebuiltTasks(dir, events, id).mission!.plan_style, "cards");
    await api.update({ mission_id: id, fields: { plan_style: "steps" } as never });
    assert.equal("plan_style" in api.get({ mission_id: id }).mission, false);
    await api.update({ mission_id: plain.mission.mission_id, fields: { plan_style: "cards" } as never });
    assert.equal(api.get({ mission_id: plain.mission.mission_id }).mission.plan_style, "cards");
    assert.equal(rebuiltTasks(dir, events, plain.mission.mission_id).mission!.plan_style, "cards");
    const before = events.length;
    await assert.rejects(api.update({ mission_id: id, fields: { plan_style: "boxes" } as never }), /plan_style must be steps or cards/);
    await assert.rejects(api.create({ text: "x", fields: { plan_style: 3 } as never }), /plan_style must be steps or cards/);
    assert.equal(events.length, before, "nothing appended for a bad plan_style");
  });
});

test("the worked example reply -> one card row with 3 gates, stored and read back equal", async () => {
  await withApi(async (api, events, dir) => {
    const id = await cardsMission(api);
    const prompts: string[] = [];
    const out = await planMission(planner(api, [reply([workedCard()])], prompts), id);
    assert.equal(out.state, "planned", JSON.stringify(out));
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /mission cards/);
    assert.match(prompts[0]!, /Cut a new card only at/);
    assert.ok(prompts[0]!.includes(CARDS_SHAPE));
    assert.doesNotMatch(prompts[0]!, /"steps":\[/, "the cards prompt never asks for steps");
    const steps = (out as { steps: PlanStep[] }).steps;
    assert.equal(steps.length, 1);
    const row = steps[0]!;
    assert.equal(row.step_no, 1);
    assert.equal(row.instruction, "Route Marina Bay Sands to Sentosa in OSIRIS and report time and distance");
    assert.equal(row.assignee, "minion:n1");
    assert.equal(row.app_origin, OSIRIS);
    assert.equal(row.app_id, "osiris");
    assert.deepEqual(row.criterion_refs, [1]);
    assert.deepEqual(row.after, []);
    const card = row.card!;
    assert.equal(card.gates.length, 3, "gates the planner still writes are kept and checked as today (an old-shape reply)");
    assert.equal(card.card_id, `${id}/c1`);
    assert.equal(card.mission_id, id);
    assert.equal(card.mission_name, "MBS to Sentosa route");
    assert.equal(card.card_no, 1);
    assert.equal(card.cards, 1);
    assert.equal(card.plan_approved, false, "the plan is approved later (8.4), never by the planner");
    assert.equal(card.watch, null);
    // stored and read back equal: the store, the ledger payload and a rebuild from the ledger all give the same card
    const [task] = api.get({ mission_id: id }).tasks;
    assert.deepEqual(task!.card, card);
    assert.deepEqual(task!.after, []);
    assert.equal(task!.instruction, row.instruction);
    const planned = events.find((e) => e.kind === "mission_planned")!.payload as { steps: Array<{ card: unknown; after: unknown }> };
    assert.deepEqual(planned.steps[0]!.card, card);
    const rebuilt = rebuiltTasks(dir, events, id);
    assert.deepEqual(rebuilt.tasks, api.get({ mission_id: id }).tasks);
  });
});

test("2 cards with after [1]: card 2 waits for card 1 on its own machine", async () => {
  await withApi(async (api, events, dir) => {
    const id = await cardsMission(api, { objective: "route MBS to Sentosa, then fly to Sentosa" });
    const prompts: string[] = [];
    const out = await planMission(planner(api, [reply([workedCard(), shortCard({ after: [1] })])], prompts), id);
    assert.equal(out.state, "planned", JSON.stringify(out));
    const tasks = api.get({ mission_id: id }).tasks;
    assert.equal(tasks.length, 2);
    assert.deepEqual(tasks.map((t) => t.after), [[], [1]]);
    assert.deepEqual(tasks.map((t) => t.assignee), ["minion:n1", "minion:n2"]);
    assert.equal(tasks[1]!.card!.card_id, `${id}/c2`);
    assert.equal(tasks[1]!.card!.cards, 2);
    assert.deepEqual(tasks[1]!.card!.after, [1]);
    assert.deepEqual(tasks[1]!.card!.apps, [{ app_id: "gev", source: "web", origin: GEV, name: "GEV", where: "canvas", owner_tab_rules: false }]);
    assert.equal(tasks[1]!.app_origin, GEV);
    assert.deepEqual(rebuiltTasks(dir, events, id).tasks, tasks);
  });
});

test("a gate field missing from returns -> one repair turn carrying the plain error", async () => {
  await withApi(async (api) => {
    const id = await cardsMission(api);
    const bad = workedCard({ returns: { distance_km: "number" } });
    const prompts: string[] = [];
    const out = await planMission(planner(api, [reply([bad]), reply([workedCard()])], prompts), id);
    assert.equal(out.state, "planned", JSON.stringify(out));
    assert.equal(prompts.length, 2, "exactly one repair turn");
    assert.match(prompts[1]!, /Your plan was refused: card 1: Gate "G2" checks field "route_minutes" which is not listed in returns/);
    assert.ok(prompts[1]!.includes(CARDS_SHAPE), "the repair asks for cards again");
    assert.doesNotMatch(prompts[1]!, /"steps":\[/);

    // both answers wrong: the mission stays draft after the one repair, and the owner gets a plain line
    const id2 = await cardsMission(api);
    const prompts2: string[] = [];
    const out2 = await planMission(planner(api, [reply([bad])], prompts2), id2);
    assert.equal(out2.state, "draft");
    assert.equal(prompts2.length, 2);
    assert.match((out2 as { reason: string }).reason, /^plan_invalid: card 1: Gate "G2"/);
    assert.equal((out2 as { said: string }).said, "I could not plan this mission: card 1 was not usable.");
  });
});

test("a watch -> refused (one repair turn, then the plan fails in plain words)", async () => {
  const ctx = cardsCtx();
  const watch = { what: "the flight", every_s: 30, for_min: 5 };
  const parsed = parseCardsReply(reply([shortCard({ watch })]), ctx);
  assert.equal(parsed.ok, false);
  assert.match((parsed as { error: string }).error, /^card 1: Watches are not supported on cards yet/);
  await withApi(async (api) => {
    const id = await cardsMission(api);
    const prompts: string[] = [];
    const out = await planMission(planner(api, [reply([workedCard({ watch })])], prompts), id);
    assert.equal(out.state, "draft");
    assert.equal(prompts.length, 2);
    assert.equal((out as { said: string }).said, "I could not plan this mission: card 1 asks to watch something, and cards cannot watch yet.");
    assert.equal(api.get({ mission_id: id }).mission.state, "draft");
    assert.equal(api.get({ mission_id: id }).tasks.length, 0);
  });
});

test("a steps mission gets today's prompt and rows", async () => {
  await withApi(async (api) => {
    for (const fields of [{ apps: [OSIRIS] }, { apps: [OSIRIS], plan_style: "steps" }]) {
      const { mission } = await api.create({ text: "show Changi", fields: fields as never });
      const deps = { missions: api as never, fleetStatus: status as never };
      const ctx = await missionPlan(deps, { mission_id: mission.mission_id });
      const prompts: string[] = [];
      const stepsReply = JSON.stringify({ steps: [{ instruction: "Open OSIRIS and show Changi", assignee: "minion:n1", app_origin: OSIRIS, criterion_refs: [] }] });
      const out = await planMission(planner(api, [stepsReply], prompts), mission.mission_id);
      assert.equal(out.state, "planned", JSON.stringify(out));
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0], planningPrompt(ctx), "byte-identical steps prompt");
      assert.doesNotMatch(prompts[0]!, /mission cards|Cut a new card/);
      const tasks = api.get({ mission_id: mission.mission_id }).tasks;
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]!.instruction, "Open OSIRIS and show Changi");
      assert.equal("card" in tasks[0]!, false);
      assert.equal("after" in tasks[0]!, false);
      assert.equal("card" in (out as { steps: PlanStep[] }).steps[0]!, false);
    }
  });
});

function cardsCtx(over: Partial<CardsContext> = {}): CardsContext {
  const base: PlanContext = {
    mission: { mission_id: "m-1", objective: "o", success_criteria: ["c1"], scope: null, apps: APPS, time_window: null, constraints: [], interests: [], state: "draft", plan_revision: 0 },
    allowed_apps: [OSIRIS, "osiris", GEV, "gev"],
    minions: [
      { node_id: "n1", name: "effibit01", capabilities: ["web"], pane_apps: [OSIRIS] },
      { node_id: "n2", name: "ryzen", capabilities: ["web"], pane_apps: [GEV] },
    ],
    app_abilities: [
      { app: OSIRIS, node_id: "n1", skills: [{ name: "osiris-directions-route", inputs: ["start", "destination"], goal: "route" }], features: [] },
      { app: GEV, node_id: "n2", skills: [{ name: "gev-fly-to", inputs: ["place"], goal: "fly" }], features: [] },
    ],
  };
  return { ...base, mission_name: "MBS to Sentosa route", mode: "operator", ...over };
}

/** The cz0 example card as cz1's planner writes it: 9 fields, no gates, no skills_hint, no learned, only the owner's own rule. */
function cz0Card(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "Route Marina Bay Sands to Sentosa in OSIRIS",
    objective: "Find the driving route from Marina Bay Sands to Sentosa in OSIRIS and report its travel time and distance.",
    assignee: "minion:n1",
    after: [],
    apps: [{ app_origin: OSIRIS, where: "attached_tab" }],
    criterion_refs: [1],
    constraints: ["Do not book anything"],
    information: { inputs: { start: "Marina Bay Sands", destination: "Sentosa", travel_mode: "driving" }, owner_notes: [] },
    returns: { route_minutes: "number", distance_km: "number", via: "string?" },
    ...over,
  };
}

test("parseCardsReply: a reply with no gates gets G1 answer + G2 page_matches_answer over every returns field, both required, and passes validateCard", () => {
  const parsed = parseCardsReply(reply([cz0Card()]), cardsCtx());
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const card = (parsed as { steps: PlanStep[] }).steps[0]!.card!;
  const fields = ["route_minutes", "distance_km", "via"];
  assert.deepEqual(card.gates, [
    { id: "G1", says: "The report gives route_minutes, distance_km, via", check: "answer", fields, required: true },
    { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields, required: true },
  ]);
  assert.ok(card.gates.every((g) => g.expect === undefined), "no planner-written page words anywhere");
  // a stored new card is a valid v1 card for today's validateCard: a rollback checks it with checkAnswer + checkMatch, not as steps
  const again = validateCard(JSON.parse(JSON.stringify(card)), { apps: APPS, cardNo: 1 });
  assert.equal(again.ok, true, again.ok ? "" : again.error);
  if (again.ok) assert.deepEqual(again.card, card);
  assert.equal(card.card_version, 1);
  // what the agent no longer reads is not kept from the planner either
  assert.deepEqual(card.information.skills_hint, []);
  assert.deepEqual(card.information.learned, []);
});

test("parseCardsReply: skills_hint and learned are not kept (the agent no longer reads them); gates the planner still writes are kept, as today", () => {
  const parsed = parseCardsReply(
    reply([cz0Card({
      gates: [{ id: "G1", says: "A route is shown", check: "page", expect: ["Marina Bay Sands", "18 min"], required: true }],
      information: { inputs: { start: "Marina Bay Sands" }, skills_hint: ["osiris-directions-route"], learned: ["pick from the list"], owner_notes: [] },
    })]),
    cardsCtx(),
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const card = (parsed as { steps: PlanStep[] }).steps[0]!.card!;
  assert.deepEqual(card.information.skills_hint, []);
  assert.deepEqual(card.information.learned, []);
  assert.deepEqual(card.gates, [{ id: "G1", says: "A route is shown", check: "page", expect: ["Marina Bay Sands", "18 min"], required: true }]);
});

test("parseCardsReply: a card with no returns gets one gate, G1 page_matches_answer (the quoted page lines and the inputs)", () => {
  const parsed = parseCardsReply(reply([shortCard({ gates: undefined })]), cardsCtx());
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const card = (parsed as { steps: PlanStep[] }).steps[0]!.card!;
  assert.deepEqual(card.gates, [{ id: "G1", says: "The page shows the reported result", check: "page_matches_answer", required: true }]);
});

test("parseCardsReply: 1 to 3 cards, an online assignee, only the mission's apps, only earlier cards in after", () => {
  const ctx = cardsCtx();
  const err = (text: string): string => (parseCardsReply(text, ctx) as { error: string }).error;
  assert.match(err(reply([])), /cards must be a list of 1 to 3 cards/);
  assert.match(err(reply([shortCard(), shortCard(), shortCard(), shortCard()])), /cards must be a list of 1 to 3 cards/);
  assert.match(err(reply([shortCard({ assignee: "minion:nX" })])), /^card 1: minion:nX is not an online minion/);
  assert.match(err(reply([shortCard({ assignee: "n2" })])), /^card 1: assignee must be minion:<id> or capability:<c>/);
  assert.match(err(reply([shortCard({ apps: [{ app_origin: "https://evil.example.test", where: "canvas" }] })])), /^card 1: app https:\/\/evil\.example\.test is not one of the mission's apps/);
  assert.match(err(reply([shortCard({ apps: [] })])), /^card 1: apps must name at least one of the mission's apps/);
  assert.match(err(reply([shortCard(), shortCard({ after: [2] })])), /^card 2: Card 2 cannot wait for card 2/);
  assert.match(err("no json here"), /^invalid JSON/);
  const cap = parseCardsReply(reply([shortCard({ assignee: "capability:web" })]), ctx);
  assert.equal(cap.ok, true, JSON.stringify(cap));
});

test("cardsPromptLines: the cut rules, the field rules, 1-3 cards, no watches; no gates, skills or learned asked for", () => {
  const text = cardsPromptLines(cardsCtx()).join("\n");
  for (const want of [
    /One card = one machine, the apps it needs there, and one result that can be checked/,
    /machine boundary/,
    /owner boundary/,
    /hand-off/,
    /about 10 minutes/,
    /1 to 3 cards/,
    /after: the numbers of the earlier cards/,
    /minion:<id> of an online machine/,
    /capability:<c>/,
    /No watches/,
    /constraints: only the owner's own rules; never mode, tab, reload or time limits/,
    /returns: the result fields the card reports/,
  ]) assert.match(text, want);
  assert.ok(text.includes(CARDS_SHAPE));
  for (const gone of [/gates/, /skills_hint/, /learned/, /\bexpect\b/, /words the page shows/]) {
    assert.doesNotMatch(text, gone, `the planner is no longer asked for ${gone}`);
  }
  assert.equal(cardsPromptLines(cardsCtx({ app_abilities: [] })).join("\n"), text, "the machine's skills no longer change the cards prompt");
});

// cu34: replay the two saved 22 Dec runs that blocked on prose return fields (20261222T125408-cards and 20261222T003814-cards).
test("cu34: codeGates leaves prose summary fields (chat_report, route_source) out of G2 while keeping route values", () => {
  const run143 = parseCardsReply(
    reply([
      cz0Card({
        title: "Get the fastest driving route from Marina Bay Sands to Sentosa in OSIRIS and report its minutes and kilometres",
        returns: { fastest_route_minutes: "number", fastest_route_kilometres: "number", chat_report: "string" },
      }),
    ]),
    cardsCtx(),
  );
  assert.equal(run143.ok, true, JSON.stringify(run143));
  const c143 = (run143 as { steps: PlanStep[] }).steps[0]!.card!;
  assert.deepEqual(c143.gates, [
    { id: "G1", says: "The report gives fastest_route_minutes, fastest_route_kilometres, chat_report", check: "answer", fields: ["fastest_route_minutes", "fastest_route_kilometres", "chat_report"], required: true },
    { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["fastest_route_minutes", "fastest_route_kilometres"], required: true },
  ]);

  const run003814 = parseCardsReply(
    reply([
      cz0Card({
        title: "Get the fastest driving route from Marina Bay Sands to Sentosa in OSIRIS and report its minutes and kilometres",
        returns: { route_minutes: "number", route_km: "number", route_source: "string", chat_report: "string" },
      }),
    ]),
    cardsCtx(),
  );
  assert.equal(run003814.ok, true, JSON.stringify(run003814));
  const c003814 = (run003814 as { steps: PlanStep[] }).steps[0]!.card!;
  assert.deepEqual(c003814.gates, [
    { id: "G1", says: "The report gives route_minutes, route_km, route_source, chat_report", check: "answer", fields: ["route_minutes", "route_km", "route_source", "chat_report"], required: true },
    { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["route_minutes", "route_km"], required: true },
  ]);

  const prompt = cardsPromptLines(cardsCtx()).join("\n");
  assert.match(prompt, /returns:.*word for word on the page/i);
});
