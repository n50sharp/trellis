// The evidence done check of a task-level card (docs/v1.3.2/cz0-task-level-card.md option B, "What the done check becomes"; card cz1).
// "Done" is the report's status, its fields, the page lines the agent quoted (each one on a fresh page read, outside text boxes, every
// reported value inside one of them) and the card's inputs on the page: no planner-written page words. Real mission runner on the real
// TaskRunner; a fake host, sender, agent and page port at the edge. The pages are in the runner's own look format (learn/service.ts look).
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import { validateCard } from "../card/validate.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";
const app = { app_id: "app-1", source: "web", origin, name: "OSIRIS" };
type Sent = { kind: string; payload: Record<string, unknown> };
type Agent = (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>;

const RETURNS = { route_minutes: "number", distance_km: "number", via: "string?" };
const FIELDS = Object.keys(RETURNS);

/** A card as cz1's planner path stores it: G1 answer + G2 page_matches_answer made in code, both required. */
function newCard(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    card_version: 1,
    card_id: "mis-1/c1",
    mission_id: "mis-1",
    mission_name: "MBS to Sentosa route",
    card_no: 1,
    cards: 1,
    title: "Route Marina Bay Sands to Sentosa in OSIRIS",
    objective: "Find the driving route from Marina Bay Sands to Sentosa in OSIRIS and report its travel time and distance.",
    apps: [{ ...app, where: "attached_tab", owner_tab_rules: true }],
    constraints: [],
    information: { inputs: { start: "Marina Bay Sands", destination: "Sentosa" }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The report gives route_minutes, distance_km, via", check: "answer", fields: FIELDS, required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: FIELDS, required: true },
    ],
    returns: RETURNS,
    watch: null,
    mode: "supervisor",
    plan_approved: true,
    ...extra,
  };
}

/** The asked route on an app that names the places outside its boxes (a heading). */
const ROUTE = [
  'page "OSIRIS"',
  'heading "Marina Bay Sands to Sentosa"',
  'textbox "Choose a start"',
  'radio "18 min via Keppel Road 8.1 km Fastest" [on]',
  'panel "18 min"',
  'panel "8.1 km"',
  'panel "ZULU 01:15:38Z"',
  'panel "94,671 ENTITIES"',
];
/** OSIRIS as Ryzen's ledger showed it on 18 Dec (seq 79357): the start and destination only in their boxes, which look names by label only. */
const OSIRIS_ROUTE = [
  'page "OSIRIS — Open Source Intelligence Platform"',
  'textbox "Choose a start"',
  'textbox "Choose a destination"',
  'radio "18 min via Keppel Road/吉宝路 8.1 km Fastest" [on]',
  'button "Turn left toward Sentosa Gateway. 1.5 km"',
  'panel "18 min"',
  'panel "8.1 km"',
];
/** PLANTED WRONG PAGE: the page still shows the previous route (evidence 15 of cz0: Bukit Timah Nature Reserve to VivoCity, 25 min / 14 km). */
const OTHER_ROUTE = [
  'page "OSIRIS"',
  'heading "Bukit Timah Nature Reserve to VivoCity"',
  'textbox "Choose a start"',
  'textbox "Choose a destination"',
  'radio "25 min via Bukit Timah Road 14 km Fastest" [on]',
  'panel "25 min"',
  'panel "14 km"',
];

function said(report: Record<string, unknown>): MissionTurnOutcome {
  return { stop_reason: "end", text: `I worked on it.\n\`\`\`card-report\n${JSON.stringify(report)}\n\`\`\`` };
}
const DONE = { status: "done", summary: "18 min, 8.1 km via Keppel Road.", result: { route_minutes: 18, distance_km: 8.1 }, evidence: ["18 min via Keppel Road 8.1 km Fastest"] };

function rig(o: { agent: Agent; look?: (n: number) => string[]; pauseWaitMs?: number }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  let looks = 0;
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    node: "ryzen",
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => (o.look ?? (() => ROUTE))(++looks) },
    pauseWaitMs: o.pauseWaitMs ?? 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (body: Record<string, unknown>): Promise<void> =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "route it", ...body }) } as never);
  const run = async (card: Record<string, unknown> = newCard(), extra: Record<string, unknown> = {}): Promise<void> => {
    await assign({ card, ...extra });
    await runner.idle();
  };
  const of = (kind: string): Record<string, unknown> | undefined => sent.find((s) => s.kind === kind)?.payload;
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return { sent, turns, assign, run, runner, progress, looks: () => looks, result: () => of("task.result"), blocked: () => of("task.blocked") };
}

type ReportGate = { id: string; met: string; by: string; evidence: string };
type Report = { status: string; summary: string; result: Record<string, unknown>; gates: ReportGate[]; evidence?: string[] };
const reportOf = (p: Record<string, unknown> | undefined): Report => (assert.ok(p, "a task.result was sent"), p["report"] as Report);
const mets = (p: Record<string, unknown> | undefined): string[] => reportOf(p).gates.map((g) => `${g.id}:${g.met}`);

test("a stored new card (code-made G1/G2) passes today's validateCard, so a rollback checks it with checkAnswer + checkMatch", () => {
  const res = validateCard(newCard(), { apps: [app as never] });
  assert.equal(res.ok, true, res.ok ? "" : res.error);
});

test("quoted lines on the page, every value inside them, the inputs on the page: accepted in ONE turn and ONE look", async () => {
  const r = rig({ agent: async () => said(DONE) });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.equal(r.looks(), 1);
  assert.equal(r.result()?.["outcome"], "review");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  const g2 = reportOf(r.result()).gates[1]!.evidence;
  assert.match(g2, /route_minutes=18/);
  assert.match(g2, /distance_km=8\.1/);
  assert.match(g2, /18 min via Keppel Road 8\.1 km Fastest/);
  assert.match(g2, /start=Marina Bay Sands/);
  assert.deepEqual(reportOf(r.result()).evidence, DONE.evidence, "the quoted lines ride with the report");
});

test("a line copied from the agent's own page view ([e257] radio ... (checked)) is the same line as the runner's read", async () => {
  const r = rig({ agent: async () => said({ ...DONE, evidence: ['[e257] radio "18 min via Keppel Road 8.1 km Fastest" (checked)'] }) });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
});

test("PLANTED WRONG PAGE: the page shows 25 min / 14 km for another route with inputs unseen -> review as unsure, marked not fully checked", async () => {
  const stale = { status: "done", summary: "25 min, 14 km.", result: { route_minutes: 25, distance_km: 14 }, evidence: ["25 min", "14 km"] };
  const r = rig({ agent: async () => said(stale), look: () => OTHER_ROUTE });
  await r.run();
  assert.equal(r.turns.length, 1, "no rework turn for an unsure gate");
  assert.equal(r.blocked(), undefined);
  assert.equal(r.result()?.["outcome"], "review");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:unsure"]);
  assert.match(reportOf(r.result()).gates[1]!.evidence, /start=Marina Bay Sands/, "the evidence says which input the page does not show");
  const end = r.progress().find((l) => l.startsWith("Card 1 done"));
  assert.ok(end, `expected a 'Card 1 done' line, got: ${r.progress().join(" | ")}`);
  assert.match(end, /not fully checked/i);
  assert.match(end, /start=Marina Bay Sands/);
});

test("a reported value that is not inside any quoted line is not accepted, even when the page shows that number elsewhere", async () => {
  // 8.1 is on the page (its own panel line), but the agent quoted only the minutes
  const r = rig({ agent: async () => said({ ...DONE, evidence: ["18 min"] }) });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.match(r.turns[1]!.text, /Not met: The page shows the reported result: distance_km=8\.1 is not in any line you quoted/);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /G2 ✗/);
});

test("a number that only a clock or a counter shows is not evidence: the value must be in a quoted line", async () => {
  // 15 is on the page only in the clock (ZULU 01:15:38Z): a check over the whole page took that as the minutes
  const r = rig({ agent: async () => said({ ...DONE, result: { route_minutes: 15, distance_km: 8.1 }, evidence: ["8.1 km"] }) });
  await r.run();
  assert.equal(r.result(), undefined);
  assert.match(r.turns[1]!.text, /route_minutes=15 is not in any line you quoted/);
});

test("a quoted line that is not on the page is not accepted, and the rework names it", async () => {
  const r = rig({ agent: async () => said({ ...DONE, evidence: ["18 min via Orchard Road 8.1 km Fastest"] }) });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.match(r.turns[1]!.text, /not on the page as you quoted it: "18 min via Orchard Road 8\.1 km Fastest"/);
  assert.equal(r.result(), undefined);
});

test("a done report with no quoted lines is not accepted: the rework asks for them", async () => {
  const { evidence: _e, ...bare } = DONE;
  const r = rig({ agent: async () => said(bare) });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.match(r.turns[1]!.text, /your report quotes no lines from the page/);
  assert.equal(r.result(), undefined);
});

test("a typed box is never evidence: a quoted line the page shows only in a text box does not count", async () => {
  const r = rig({ agent: async () => said({ ...DONE, evidence: ["Choose a start", "18 min via Keppel Road 8.1 km Fastest"] }) });
  await r.run();
  assert.equal(r.result(), undefined);
  assert.match(r.turns[1]!.text, /not on the page as you quoted it: "Choose a start"/);
});

test("report status failed with numbers is an honest no, not done: no result numbers, no gate marks, no page look", async () => {
  const failed = {
    status: "failed",
    summary: "I couldn't do this one. The last thing I actually saw: Bukit Timah Nature Reserve to VivoCity, 25 min / 14 km.",
    reason: "the route did not change",
    result: { route_minutes: 25, distance_km: 14 },
    evidence: ["25 min", "14 km"],
  };
  const r = rig({ agent: async () => said(failed), look: () => OTHER_ROUTE });
  await r.run();
  assert.equal(r.turns.length, 1, "no rework: failed is an answer");
  assert.equal(r.looks(), 0, "a failed card's numbers are not looked for");
  assert.equal(r.result()?.["outcome"], "review");
  const rep = reportOf(r.result());
  assert.equal(rep.status, "failed");
  assert.deepEqual(rep.result, {}, "the stale numbers are not the card's result");
  assert.deepEqual(rep.gates, []);
  assert.ok(r.progress().some((l) => /^Card 1 ended without the result: I couldn't do this one/.test(l)), r.progress().join("\n"));
  assert.ok(!r.progress().some((l) => l.includes("✓")), "no check reads as met");
});

test("OSIRIS shows the start only in its box (Ryzen 18 Dec): the inputs tie cannot be checked, so it ends in review as unsure, marked not fully checked (Operator)", async () => {
  runApprovals.cancelTask("t1");
  const quoted = { ...DONE, evidence: ["18 min via Keppel Road/吉宝路 8.1 km Fastest"] };
  const r = rig({ agent: async () => said(quoted), look: () => OSIRIS_ROUTE, pauseWaitMs: 400 });
  const assigned = r.assign({ card: newCard(), mode: "operator" });
  const until = async (what: string, ok: () => boolean): Promise<void> => {
    for (let i = 0; i < 300 && !ok(); i++) await new Promise((res) => setTimeout(res, 10));
    assert.ok(ok(), `never happened: ${what}`);
  };
  const starts = () => runApprovals.pending("mis-1").filter((a) => a.task_id === "t1" && a.kind === "start");
  await until("the start ask", () => starts().length > 0);
  for (const a of starts()) runApprovals.decide(a.id, "approve", "owner");
  await assigned;
  await until("the task's end", () => !!(r.result() || r.blocked()));
  await r.runner.idle();
  assert.equal(r.turns.length, 1, "no rework turn for an unsure gate");
  assert.equal(r.blocked(), undefined);
  assert.equal(r.result()?.["outcome"], "review");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:unsure"]);
  assert.match(reportOf(r.result()).gates[1]!.evidence, /start=Marina Bay Sands/);
  assert.doesNotMatch(reportOf(r.result()).gates[1]!.evidence, /destination=Sentosa/, "Sentosa is on the page outside a box (Sentosa Gateway)");
  const gateAsks = r.sent.filter((e) => e.kind === "task.progress" && (e.payload["ask"] as { kind?: string } | undefined)?.kind === "gate");
  assert.equal(gateAsks.length, 0, "the owner is not asked about an unsure gate");
  const end = r.progress().find((l) => l.startsWith("Card 1 done"));
  assert.ok(end, `expected a 'Card 1 done' line, got: ${r.progress().join(" | ")}`);
  assert.match(end, /not fully checked/i);
  assert.match(end, /start=Marina Bay Sands/);
});

test("an old stored card with a page gate still loads and its page gate is checked by its words, as today", async () => {
  const old = newCard({
    gates: [
      { id: "G1", says: "A route to Sentosa is shown", check: "page", expect: ["Marina Bay Sands", "Sentosa", "18 min"], required: true },
      { id: "G2", says: "Time and distance are given", check: "answer", fields: { route_minutes: "number", distance_km: "number" }, required: true },
    ],
  });
  assert.equal(validateCard(old, { apps: [app as never] }).ok, true);
  const r = rig({ agent: async () => said({ ...DONE, evidence: undefined }) });
  await r.run(old);
  assert.equal(r.turns.length, 1);
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  assert.match(reportOf(r.result()).gates[0]!.evidence, /^page: /);
  const missing = rig({ agent: async () => said(DONE), look: () => ['page "OSIRIS"', 'heading "Welcome"', 'text "Search a place"'] });
  await missing.run(old);
  assert.equal(missing.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(missing.blocked()?.["detail"]), /G1 ✗ A route to Sentosa is shown \(the page shows: /);
});

// k62j (v1.3.2): a line that changes on its own (a clock, a ticking counter) is never proof and never a failure by itself.
// Ryzen 19 Dec 15:17: Card 1 was blocked with 'not on the page as you quoted it: "ZULU 07:18:58Z"' (the clock had ticked on).
const CLOCK = "ZULU 07:18:58Z";
const CLOCK_MOVED_ON = (l: string): string => l.replace("ZULU 01:15:38Z", "ZULU 07:19:41Z");
const CLOCK_QUOTED = (...rest: string[]) => ({ ...DONE, evidence: [...rest, CLOCK] });

test("k62j: a quoted clock that has since moved on is not a failure: the other quoted line decides (ONE turn, ONE look)", async () => {
  const r = rig({ agent: async () => said(CLOCK_QUOTED(...DONE.evidence)), look: () => ROUTE.map(CLOCK_MOVED_ON) });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.equal(r.looks(), 1, "a time of day is known to tick: no second read");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  assert.doesNotMatch(reportOf(r.result()).gates[1]!.evidence, /07:18/, "the clock line is not what proved the result");
});

test("k62j: a report whose only quoted line is a clock is unsure, never no: nothing was shown wrong", async () => {
  const r = rig({ agent: async () => said({ ...DONE, evidence: [CLOCK] }), look: () => ROUTE.map(CLOCK_MOVED_ON) });
  await r.run();
  assert.equal(r.turns.length, 1, "no rework turn for an unsure gate");
  assert.equal(r.blocked(), undefined);
  assert.equal(r.result()?.["outcome"], "review");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:unsure"]);
  assert.match(reportOf(r.result()).gates[1]!.evidence, /change by themselves/);
  const end = r.progress().find((l) => l.startsWith("Card 1 done"));
  assert.ok(end, `expected a 'Card 1 done' line, got: ${r.progress().join(" | ")}`);
  assert.match(end, /not fully checked/i);
  assert.match(end, /G2 \?/);
  assert.doesNotMatch(end, /G2 ✗/);
});

test("k62j: a clock line that is still on the page never proves a reported value (the 15 in ZULU 01:15:38Z is not 15 minutes)", async () => {
  const r = rig({ agent: async () => said({ ...DONE, result: { route_minutes: 15, distance_km: 8.1 }, evidence: ["ZULU 01:15:38Z", "8.1 km"] }) });
  await r.run();
  assert.equal(r.result(), undefined);
  assert.match(r.turns[1]!.text, /Not met: The page shows the reported result: route_minutes=15 is not in any line you quoted/);
});

test("k62j: a counter that moved since the runner's earlier read of the page is ignored, like a clock: the other quoted line decides", async () => {
  // read 1 (the card's own check) shows 94,703, read 2 (the rework's) shows 94,711: the agent quoted 94,671 from its own view in between
  const entities = (n: number) => ROUTE.map((l) => l.replace("94,671", n === 1 ? "94,703" : "94,711"));
  const r = rig({ agent: async () => said({ ...DONE, evidence: [...DONE.evidence, "94,671 ENTITIES"] }), look: entities });
  await r.run();
  assert.equal(r.looks(), 2, "one look per check: no extra read is taken");
  assert.equal(r.turns.length, 2, "the first check has no earlier read, so the counter line fails it once; the rework's check sees it moved");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
});

test("k62j: a quoted number line that is NOT on the page and stays the same between two reads is still unmet (no)", async () => {
  const r = rig({ agent: async () => said({ ...DONE, evidence: [...DONE.evidence, "94,500 ENTITIES"] }) });
  await r.run();
  assert.equal(r.looks(), 2);
  assert.equal(r.result(), undefined);
  assert.match(r.turns[1]!.text, /Not met: The page shows the reported result: not on the page as you quoted it: "94,500 ENTITIES"/);
  assert.match(String(r.blocked()?.["detail"]), /G2 ✗/);
});

// ---- k62m (v1.3.5): a card is checked on its outcome and the agent's action record (Cheng 19 Dec) ----
// Replays of Ryzen 19 Dec with the agent's own card reports (read from Ryzen's ledger, verbatim but for the rig's app port) and the
// OSIRIS page as the runner's look read it at 20:53:25Z in the same pane (step check log of 20261219T204911-steps, trimmed).
const OSIRIS_LIVE = [
  'page "OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, OSINT T"',
  'address "http://127.0.0.1:42003/?layers=maritime,satellites,cctv"',
  'button "Directions"',
  'button "Swap start and destination"',
  'tab "DRIVE"',
  'textbox "Choose a start"',
  'button "Clear choose a start"',
  'textbox "Choose a destination"',
  'button "START NAVIGATION"',
  'button "Drive southwest on Bayfront Avenue. 873 m"',
  'button "Turn left toward Sentosa Gateway. 1.5 km"',
  'button "Your destination is on the left."',
  'panel "via Keppel Road/吉宝路"',
  'title "OSIRIS"',
  'panel "Page: OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, OSINT Tools & More"',
  'panel "LIVE"',
  'panel "18 min"',
  'panel "8.1 km"',
  'panel "TURN BY TURN · 17"',
  'panel "ZULU 12:53:25Z"',
  'panel "STATUS:"',
  'panel "14"',
  'panel "LAYERS"',
  'panel "94,688"',
  'panel "ENTITIES"',
];
const TITLE = "OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, OSINT Tools & More";
/** 20261219T205330-cards card 1 as Ryzen's mission store holds it (the rig's app origin in place of 127.0.0.1:3000). */
const loadCard = () =>
  newCard({
    title: "Open OSIRIS and get the map ready",
    information: { inputs: { app_url: `${origin}/` }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The report gives app_loaded, page_title", check: "answer", fields: ["app_loaded", "page_title"], required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["app_loaded", "page_title"], required: true },
    ],
    returns: { app_loaded: "boolean", page_title: "string" },
  });
/** The agent's first report of 205330 card 1 (Ryzen ledger, 12:55:13Z): app_loaded is a real yes/no. */
const LOADED_1 = {
  status: "done",
  summary: "OSIRIS is loaded in the owner's tab and its Directions (route search) panel is open and working, already showing a Marina Bay Sands to Sentosa drive route.",
  result: { app_loaded: true, page_title: TITLE },
  evidence: ["STATUS:", "LIVE", "94,688", "ENTITIES", "Directions", 'textbox "Choose a start" (value "Marina Bay Sands")', 'textbox "Choose a destination" (value "Sentosa")', "18 min", "8.1 km", "via Keppel Road/吉宝路", "START NAVIGATION"],
};
/** Its second report, after the rework said app_loaded "cannot be looked for on the page": the agent turned the yes/no into "LIVE". */
const LOADED_2 = { ...LOADED_1, result: { app_loaded: "LIVE", page_title: TITLE }, evidence: ["LIVE", "94,688", "ENTITIES", "Directions", "START NAVIGATION", "18 min", "8.1 km"] };

test("k62m E (205330-cards replay): a yes/no field is checked by its kind only, never looked for on the page: the first report is accepted in ONE turn", async () => {
  const r = rig({ agent: async () => said(LOADED_1), look: () => OSIRIS_LIVE });
  await r.run(loadCard());
  assert.equal(r.turns.length, 1, r.turns.map((t) => t.text.slice(0, 300)).join("\n---\n"));
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  const g2 = reportOf(r.result()).gates[1]!.evidence;
  assert.match(g2, /page_title=OSIRIS/, "the title is on a fresh page line (Page: ...), so it is shown");
  assert.doesNotMatch(g2, /cannot be looked for/);
});

test("k62m E: a wrong-kind field goes back to the agent ONCE naming the field and its kind; a second wrong answer fails", async () => {
  const r = rig({ agent: async () => said(LOADED_2), look: () => OSIRIS_LIVE });
  await r.run(loadCard());
  assert.equal(r.turns.length, 2, "one rework, never a third turn");
  assert.match(r.turns[1]!.text, /Not met: The report gives app_loaded, page_title: app_loaded should be a boolean, the report says "LIVE"/);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /G1 ✗/);
  const fixed = rig({ agent: async (_req, _io, n) => said(n === 1 ? LOADED_2 : LOADED_1), look: () => OSIRIS_LIVE });
  await fixed.run(loadCard());
  assert.equal(fixed.turns.length, 2);
  assert.deepEqual(mets(fixed.result()), ["G1:yes", "G2:yes"]);
});

test("k62m (175748-cards replay): the rework names the values the page does not show, not the yes/no field", async () => {
  const card = newCard({
    information: { inputs: { start: "Marina Bay Sands", destination: "Sentosa", app_url: `${origin}/` }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The report gives route, fastest_option, driving_minutes, driving_kilometres, page_shows_route", check: "answer", fields: ["route", "fastest_option", "driving_minutes", "driving_kilometres", "page_shows_route"], required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["route", "fastest_option", "driving_minutes", "driving_kilometres", "page_shows_route"], required: true },
    ],
    returns: { route: "string", fastest_option: "string", driving_minutes: "number", driving_kilometres: "number", page_shows_route: "boolean" },
  });
  const first = {
    status: "done",
    summary: "OSIRIS shows a driving route from Marina Bay Sands to Sentosa: 18 min, 8.1 km, via Keppel Road.",
    result: { route: "Marina Bay Sands → Sentosa (DRIVE)", fastest_option: "DRIVE — 18 min · 8.1 km · via Keppel Road/吉宝路", driving_minutes: 18, driving_kilometres: 8.1, page_shows_route: true },
    evidence: ["DRIVE", "18 min", "8.1 km", "via Keppel Road/吉宝路", "Drive southwest on Bayfront Avenue. 873 m", "Your destination is on the left."],
  };
  const r = rig({ agent: async () => said(first), look: () => OSIRIS_LIVE });
  await r.run(card);
  assert.equal(r.turns.length, 2);
  assert.doesNotMatch(r.turns[1]!.text, /page_shows_route/, "the yes/no field is not sent back: its kind is right");
  assert.match(r.turns[1]!.text, /route=Marina Bay Sands → Sentosa \(DRIVE\)/);
});

test("k62m C (191149-cards replay): a quoted text box counts when the box is on a fresh read and its value stands for the app's only display of it; only the planner's travel_mode input is left unsure", async () => {
  const card = newCard({
    information: { inputs: { start: "Marina Bay Sands", destination: "Sentosa", app_url: origin, travel_mode: "driving" }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The report gives route_shown, start_place, destination_place, fastest_option", check: "answer", fields: ["route_shown", "start_place", "destination_place", "fastest_option"], required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["route_shown", "start_place", "destination_place", "fastest_option"], required: true },
    ],
    returns: { route_shown: "string", start_place: "string", destination_place: "string", fastest_option: "string" },
  });
  // the agent's second report of 191149 card 1 (Ryzen ledger), verbatim
  const report = {
    status: "done",
    summary: "OSIRIS Directions shows a driving route from Marina Bay Sands to Sentosa with the DRIVE tab selected: 18 min, 8.1 km, via Keppel Road.",
    result: { route_shown: "via Keppel Road/吉宝路", start_place: "Marina Bay Sands", destination_place: "Sentosa", fastest_option: "18 min" },
    evidence: ['[e49] tab "DRIVE" (selected)', '[e56] textbox "Choose a start" (value "Marina Bay Sands")', '[e59] textbox "Choose a destination" (value "Sentosa")', "18 min", "8.1 km", "via Keppel Road/吉宝路", "TURN BY TURN · 17", '[e159] button "Your destination is on the left."'],
  };
  const r = rig({ agent: async () => said(report), look: () => OSIRIS_LIVE });
  await r.run(card);
  // the box lines and the start are no longer "not on the page"; the card's travel_mode=driving input is on no page line (the tab says
  // DRIVE), so G2 is unsure and k62o ends the card in review marked "not fully checked" with no rework or block
  assert.equal(r.turns.length, 1);
  assert.equal(r.blocked(), undefined);
  assert.equal(r.result()?.["outcome"], "review");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:unsure"]);
  const g2 = reportOf(r.result()).gates[1]!.evidence;
  assert.doesNotMatch(g2, /not on the page as you quoted it/);
  assert.doesNotMatch(g2, /start=Marina Bay Sands/);
  assert.match(g2, /the page does not show travel_mode=driving outside a text box/);
  const end = r.progress().find((l) => l.startsWith("Card 1 done"));
  assert.ok(end, `expected a 'Card 1 done' line, got: ${r.progress().join(" | ")}`);
  assert.match(end, /not fully checked/i);
  assert.match(end, /travel_mode=driving/);
  // the same report on a card without that input is accepted, the start counted in its box
  const { travel_mode: _t, ...inputs } = (card["information"] as { inputs: Record<string, string> }).inputs;
  const plain = rig({ agent: async () => said(report), look: () => OSIRIS_LIVE });
  await plain.run({ ...card, information: { ...(card["information"] as object), inputs } });
  assert.equal(plain.turns.length, 1);
  assert.deepEqual(mets(plain.result()), ["G1:yes", "G2:yes"]);
  assert.match(reportOf(plain.result()).gates[1]!.evidence, /start_place=Marina Bay Sands in its box/);
});

test("k62m C: a quoted box the fresh page does not have is still not on the page; a box value never proves a number", async () => {
  const r = rig({ agent: async () => said({ ...DONE, evidence: ['textbox "Choose a start" (value "Marina Bay Sands")', 'textbox "Pick a date" (value "18")', "8.1 km"] }) });
  await r.run();
  assert.equal(r.result(), undefined);
  assert.match(r.turns[1]!.text, /not on the page as you quoted it: "textbox "Pick a date"/);
  assert.match(r.turns[1]!.text, /route_minutes=18 is not in any line you quoted/);
});

// ---- k62r (v1.3.7): a text box quoted as the agent's page view writes its label and value, without the role word ----
// 20261220T121428-cards (Ryzen, v1.3.6): G2 failed with 'not on the page as you quoted it: "Choose a start (value "Marina Bay Sands")"'.
// The runner's look names a box by role and label only (learn/service.ts look), so a box's value is never on the fresh read.
const boxCard = (): Record<string, unknown> =>
  newCard({
    information: { inputs: { start: "Marina Bay Sands", destination: "Sentosa", app_url: origin }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The report gives route_shown, start_place, destination_place, fastest_option", check: "answer", fields: ["route_shown", "start_place", "destination_place", "fastest_option"], required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["route_shown", "start_place", "destination_place", "fastest_option"], required: true },
    ],
    returns: { route_shown: "string", start_place: "string", destination_place: "string", fastest_option: "string" },
  });
const BOX_RESULT = { route_shown: "via Keppel Road/吉宝路", start_place: "Marina Bay Sands", destination_place: "Sentosa", fastest_option: "18 min" };
const boxReport = (evidence: string[], result: Record<string, unknown> = BOX_RESULT) => ({ status: "done", summary: "OSIRIS shows a drive from Marina Bay Sands to Sentosa: 18 min, 8.1 km, via Keppel Road.", result, evidence });
const STEADY = ["18 min", "8.1 km", "via Keppel Road/吉宝路"];

test("k62r (a): a box quoted as 'Choose a start (value \"Marina Bay Sands\")' with no role word counts as seen when the fresh read has that box", async () => {
  const r = rig({ agent: async () => said(boxReport(['Choose a start (value "Marina Bay Sands")', 'Choose a destination (value "Sentosa")', ...STEADY])), look: () => OSIRIS_LIVE });
  await r.run(boxCard());
  assert.equal(r.turns.length, 1, r.turns.map((t) => t.text.slice(0, 400)).join("\n---\n"));
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  const g2 = reportOf(r.result()).gates[1]!.evidence;
  assert.doesNotMatch(g2, /not on the page as you quoted it/);
  assert.match(g2, /start_place=Marina Bay Sands in its box/);
  assert.match(g2, /destination_place=Sentosa/, "Sentosa is also on a page line (Gateway), so it needs no box");
});

test("k62r (b): the same with the role word and the ref kept, and with loose case and spacing, counts as seen", async () => {
  const r = rig({ agent: async () => said(boxReport(['[e56] textbox "Choose a start" (value "Marina Bay Sands")', '[e59] textbox "Choose a destination" (value "Sentosa")', ...STEADY])), look: () => OSIRIS_LIVE });
  await r.run(boxCard());
  assert.equal(r.turns.length, 1);
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  const loose = rig({ agent: async () => said(boxReport(['[e56]  CHOOSE  a start (value "marina bay  sands")', 'choose a destination (value "SENTOSA")', ...STEADY])), look: () => OSIRIS_LIVE });
  await loose.run(boxCard());
  assert.equal(loose.turns.length, 1);
  assert.deepEqual(mets(loose.result()), ["G1:yes", "G2:yes"]);
});

// a page read whose box lines carry the value (the agent's own view does; the runner's look does not yet)
const WITH_VALUES = OSIRIS_LIVE.map((l) => (l === 'textbox "Choose a start"' ? 'textbox "Choose a start" (value "Marina Bay Sands")' : l === 'textbox "Choose a destination"' ? 'textbox "Choose a destination" (value "Sentosa")' : l));

test("k62r (c): a bare value counts when a text box on the fresh read holds exactly it and no other line does", async () => {
  const r = rig({ agent: async () => said(boxReport(["Marina Bay Sands", "Sentosa", ...STEADY])), look: () => WITH_VALUES });
  await r.run(boxCard());
  assert.equal(r.turns.length, 1, r.turns.map((t) => t.text.slice(0, 400)).join("\n---\n"));
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  // and the full quote of a box that holds that value on the read
  const both = rig({ agent: async () => said(boxReport(['Choose a start (value "Marina Bay Sands")', 'Choose a destination (value "Sentosa")', ...STEADY])), look: () => WITH_VALUES });
  await both.run(boxCard());
  assert.equal(both.turns.length, 1);
  assert.deepEqual(mets(both.result()), ["G1:yes", "G2:yes"]);
});

test("k62r (d): a quote naming a box the page lacks, a box holding another value, or a text shown nowhere STILL fails", async () => {
  const lacks = rig({ agent: async () => said(boxReport(['Choose a start (value "Marina Bay Sands")', 'Pick a date (value "18 Dec")', ...STEADY])), look: () => OSIRIS_LIVE });
  await lacks.run(boxCard());
  assert.equal(lacks.result(), undefined);
  assert.match(lacks.turns[1]!.text, /not on the page as you quoted it: "Pick a date \(value "18 Dec"\)"/);
  assert.doesNotMatch(lacks.turns[1]!.text, /not on the page as you quoted it: "Choose a start/);
  // the read has the box with a different value: that is a proven miss
  const other = rig({ agent: async () => said(boxReport(['Choose a start (value "Raffles Place")', 'Choose a destination (value "Sentosa")', ...STEADY], { ...BOX_RESULT, start_place: "Raffles Place" })), look: () => WITH_VALUES });
  await other.run(boxCard());
  assert.equal(other.result(), undefined);
  assert.match(other.turns[1]!.text, /not on the page as you quoted it: "Choose a start \(value "Raffles Place"\)"/);
  // a bare text that is on no line and in no box
  const bare = rig({ agent: async () => said(boxReport(["Raffles Place", ...STEADY])), look: () => WITH_VALUES });
  await bare.run(boxCard());
  assert.equal(bare.result(), undefined);
  assert.match(bare.turns[1]!.text, /not on the page as you quoted it: "Raffles Place"/);
  // a text-box name alone, with no value, is still no quote of a line the page shows
  const name = rig({ agent: async () => said(boxReport(["Choose a start", ...STEADY])), look: () => OSIRIS_LIVE });
  await name.run(boxCard());
  assert.equal(name.result(), undefined);
});

test("k62r (e): a claimed typing with no matching OK action in the record still fails, whatever the quotes are", async () => {
  const prose = 'I typed "Marina Bay Sands" into the start box and picked "Sentosa Island" from the list.';
  const r = rig({ agent: async () => saidWith(prose, boxReport(['Choose a start (value "Marina Bay Sands")', 'Choose a destination (value "Sentosa")', ...STEADY])), look: () => OSIRIS_LIVE });
  await r.run(boxCard());
  assert.equal(r.turns.length, 2);
  assert.match(r.turns[1]!.text, /You said you typed "Marina Bay Sands", but the record of your actions shows no such action/);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
});

test("k62r (f): a box value never proves a number, and a clock quote stays dropped (k62j)", async () => {
  const r = rig({ agent: async () => said({ ...DONE, result: { route_minutes: 18, distance_km: 8.1 }, evidence: ['Choose a start (value "18")', "8.1 km"] }), look: () => OSIRIS_LIVE });
  await r.run();
  assert.equal(r.result(), undefined);
  assert.match(r.turns[1]!.text, /route_minutes=18 is not in any line you quoted/);
  const clock = rig({ agent: async () => said({ ...DONE, evidence: ["ZULU 12:53:25Z", '[e56] textbox "Choose a start" (value "Marina Bay Sands")'] }), look: () => OSIRIS_LIVE });
  await clock.run();
  assert.equal(clock.result(), undefined, "a box and a clock prove no number");
});

// B: what the agent says it did is held to the record of its actions (the runner's own action lines), loosely, by the target's words
const CLAIMS = 'I typed "Sentosa" into the destination box and picked "Sentosa Island" from the list. The route shows 18 min, 8.1 km.';
const saidWith = (prose: string, report: Record<string, unknown>): MissionTurnOutcome => ({ stop_reason: "end", text: `${prose}\n\`\`\`card-report\n${JSON.stringify(report)}\n\`\`\`` });

test("k62m B: a done card whose reply claims typing with no such action in the record fails: the rework names it, then gate_unmet", async () => {
  const r = rig({ agent: async () => saidWith(CLAIMS, DONE) });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.match(r.turns[1]!.text, /You said you typed "Sentosa", but the record of your actions shows no such action/);
  assert.match(r.turns[1]!.text, /You said you picked "Sentosa Island"/);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /you said you typed "Sentosa"/);
});

test("k62m B: the same claims with matching OK actions in the record are accepted in ONE turn; a failed action is no receipt", async () => {
  const r = rig({
    agent: async (_req, io) => {
      await io.step({ tools: ["pane_act"], summary: "Type the destination", action: 'typed "Sentosa" into e59', outcome: "ok" });
      await io.step({ tools: ["pane_act"], summary: "Pick Sentosa Island from the suggestions", action: "clicked e1127", outcome: "ok: click e1127 (result ok)" });
      return saidWith(CLAIMS, DONE);
    },
  });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
  const failed = rig({
    agent: async (_req, io) => {
      await io.step({ tools: ["pane_act"], summary: "Type the destination", action: 'typed "Sentosa" into e59', outcome: "failed: E_STALE_REF", ok: false });
      await io.step({ tools: ["pane_act"], summary: "Pick Sentosa Island from the suggestions", action: "clicked e1127", outcome: "ok" });
      return saidWith(CLAIMS, DONE);
    },
  });
  await failed.run();
  assert.match(failed.turns[1]!.text, /You said you typed "Sentosa"/);
  assert.doesNotMatch(failed.turns[1]!.text, /You said you picked/);
});

test("k62m B: words that are not a claim of an action are not held to the record (negations, states, what the page reads)", async () => {
  const prose = 'I did not type anything. The start box is set to "Marina Bay Sands" and the route is selected; the page reads "18 min".';
  const r = rig({ agent: async () => saidWith(prose, DONE) });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes"]);
});

// ---- k62o: text-box-only / unseen input unsure G2 passes as review marked "not fully checked" ----

const k62oRun2Card = () =>
  newCard({
    information: { inputs: { mode: "driving" }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The report gives minutes, kilometres, route_summary", check: "answer", fields: ["minutes", "kilometres", "route_summary"], required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["minutes", "kilometres", "route_summary"], required: true },
    ],
    returns: { minutes: "number", kilometres: "number", route_summary: "string" },
  });

const k62oRun2Report = (evidence = ["18 min", "8.1 km", "via Keppel Road/吉宝路"]) => ({
  status: "done",
  summary: "18 min, 8.1 km via Keppel Road/吉宝路.",
  result: { minutes: 18, kilometres: 8.1, route_summary: "via Keppel Road/吉宝路" },
  evidence,
});

test("k62o (20261220T011409-cards and 20261220T091202-cards replay): an unsure text-box-only G2 passes as review marked not fully checked", async () => {
  const cases = [
    {
      name: "20261220T011409-cards",
      card: newCard({
        information: { inputs: { origin: "Marina Bay Sands", destination: "Sentosa", mode: "driving" }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
        gates: [
          { id: "G1", says: "The report gives route_minutes, route_kilometres, route_via", check: "answer", fields: ["route_minutes", "route_kilometres", "route_via"], required: true },
          { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["route_minutes", "route_kilometres", "route_via"], required: true },
        ],
        returns: { route_minutes: "number", route_kilometres: "number", route_via: "string" },
      }),
      report: {
        status: "done",
        summary: "18 min, 8.1 km via Keppel Road/吉宝路.",
        result: { route_minutes: 18, route_kilometres: 8.1, route_via: "via Keppel Road/吉宝路" },
        evidence: ["18 min", "8.1 km", "via Keppel Road/吉宝路"],
      },
      expectedEvidence: "the page does not show origin=Marina Bay Sands, mode=driving outside a text box, so this result cannot be tied to the card's inputs; only the owner can confirm it",
      expectedInput: "origin=Marina Bay Sands",
    },
    {
      name: "20261220T091202-cards",
      card: k62oRun2Card(),
      report: k62oRun2Report(),
      expectedEvidence: "the page does not show mode=driving outside a text box, so this result cannot be tied to the card's inputs; only the owner can confirm it",
      expectedInput: "mode=driving",
    },
  ];
  for (const tc of cases) {
    const r = rig({ agent: async () => said(tc.report), look: () => OSIRIS_LIVE });
    await r.run(tc.card);
    assert.equal(r.turns.length, 1, tc.name);
    assert.equal(r.blocked(), undefined, tc.name);
    assert.equal(r.result()?.["outcome"], "review", tc.name);
    assert.deepEqual(mets(r.result()), ["G1:yes", "G2:unsure"], tc.name);
    assert.equal(reportOf(r.result()).gates[1]!.evidence, tc.expectedEvidence, tc.name);
    const end = r.progress().find((l) => l.startsWith("Card 1 done"));
    assert.ok(end, `${tc.name}: expected a 'Card 1 done' progress line, got: ${r.progress().join(" | ")}`);
    assert.match(end, /not fully checked/i, tc.name);
    assert.match(end, /G2 \?/, tc.name);
    assert.ok(end.includes(tc.expectedInput), `${tc.name}: expected end line to name ${tc.expectedInput}, got: ${end}`);
  }
});

test("k62o: a claimed action missing from the record still blocks when G2 is unsure", async () => {
  const r = rig({ agent: async () => saidWith('I typed "Sentosa" into the box.', k62oRun2Report()), look: () => OSIRIS_LIVE });
  await r.run(k62oRun2Card());
  assert.equal(r.turns.length, 2);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /typed "Sentosa"/);
});

test("k62o: a proven mismatch still blocks when inputs are unseen", async () => {
  const r = rig({ agent: async () => said(k62oRun2Report(["19 min", "8.1 km", "via Keppel Road/吉宝路"])), look: () => OSIRIS_LIVE });
  await r.run(k62oRun2Card());
  assert.equal(r.turns.length, 2);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /G2 ✗/);
});
