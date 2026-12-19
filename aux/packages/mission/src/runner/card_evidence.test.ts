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

test("PLANTED WRONG PAGE: the page shows 25 min / 14 km for another route, the report says done 25 / 14 -> not accepted, the rework says why", async () => {
  const stale = { status: "done", summary: "25 min, 14 km.", result: { route_minutes: 25, distance_km: 14 }, evidence: ["25 min", "14 km"] };
  const r = rig({ agent: async () => said(stale), look: () => OTHER_ROUTE });
  await r.run();
  assert.equal(r.turns.length, 2, "one rework turn");
  assert.match(r.turns[1]!.text, /The page shows the reported result/);
  assert.match(r.turns[1]!.text, /start=Marina Bay Sands/, "the rework says which input the page does not show");
  assert.equal(r.result(), undefined, "not accepted");
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /G2 \? The page shows the reported result \(.*start=Marina Bay Sands/);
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

test("OSIRIS shows the start only in its box (Ryzen 18 Dec): the inputs tie cannot be checked, so the owner is asked (Operator)", async () => {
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
  assert.equal(r.turns.length, 2, "the card's turn and its one rework");
  assert.match(r.turns[1]!.text, /Could not check: The page shows the reported result: .*start=Marina Bay Sands/);
  assert.doesNotMatch(r.turns[1]!.text, /destination=Sentosa/, "Sentosa is on the page outside a box (Sentosa Gateway)");
  const gateAsks = r.sent.filter((e) => e.kind === "task.progress" && (e.payload["ask"] as { kind?: string } | undefined)?.kind === "gate");
  assert.equal(gateAsks.length, 1, "the owner is asked");
  const q = String(gateAsks[0]!.payload["text"]);
  assert.match(q, /G2 \? The page shows the reported result/);
  assert.match(q, /start=Marina Bay Sands/);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet", "nobody answered in the test");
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
  assert.equal(r.result(), undefined);
  assert.match(r.turns[1]!.text, /Could not check: The page shows the reported result: .*change by themselves/);
  assert.doesNotMatch(r.turns[1]!.text, /Not met/);
  assert.match(String(r.blocked()?.["detail"]), /G2 \? The page shows the reported result/);
  assert.doesNotMatch(String(r.blocked()?.["detail"]), /G2 ✗/);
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
