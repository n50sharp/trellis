// A mission card on the minion (docs/v1.3.0/mission-cards-design.md 2.4, 2.5 point 1, 2.6, 8.3): ONE agent turn for body.card, the gates
// checked in code at the report, ONE rework turn, and a result that ends in review. Real mission runner on the real TaskRunner; a
// fake host, sender, agent and page port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import type { StepPort } from "./steps.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import { isOwnerQuestion } from "../findings/consume.ts";
import { actionWords, outcomeWords } from "./progress.ts";
import type { AgentStep, MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown> };
type Agent = (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>;

const app = { app_id: "app-1", source: "web", origin, name: "OSIRIS" };

function cardOf(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    card_version: 1,
    card_id: "mis-1/c1",
    mission_id: "mis-1",
    mission_name: "MBS to Sentosa route",
    card_no: 1,
    cards: 2,
    title: "Route Marina Bay Sands to Sentosa in OSIRIS",
    objective: "Find the driving route from Marina Bay Sands to Sentosa and report its travel time and distance.",
    apps: [{ ...app, where: "attached_tab", owner_tab_rules: true }],
    constraints: ["Do not reload the page"],
    limits: { wall_s: 420, idle_s: 150, soft_requests: 30 },
    information: { inputs: { start: "Marina Bay Sands" }, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "A route to Sentosa is shown", check: "page", expect: ["Marina Bay Sands", "Sentosa", "18 min"], required: true },
      { id: "G2", says: "Time and distance are given", check: "answer", fields: { route_minutes: "number", distance_km: "number" }, required: true },
      { id: "G3", says: "They match the page", check: "page_matches_answer", fields: ["route_minutes", "distance_km"], required: false },
    ],
    returns: { route_minutes: "number", distance_km: "number", via: "string?" },
    watch: null,
    mode: "supervisor",
    plan_approved: true,
    ...extra,
  };
}

const ROUTE = ['page "OSIRIS"', 'heading "Marina Bay Sands to Sentosa"', 'text "18 min"', 'text "8.1 km"'];
const NO_ROUTE = ['page "OSIRIS"', 'heading "Welcome"', 'text "Search a place"'];

function said(report: Record<string, unknown>): MissionTurnOutcome {
  return { stop_reason: "end", text: `I worked on it.\n\`\`\`card-report\n${JSON.stringify(report)}\n\`\`\`` };
}
const DONE = {
  card_id: "mis-1/c1",
  status: "done",
  summary: "The drive takes 18 minutes and is 8.1 km.",
  result: { route_minutes: 18, distance_km: 8.1 },
  evidence: ["18 min", "8.1 km"],
  gates: [{ id: "G1", met: "yes", evidence: "I saw it" }],
};

/** cu10: `app` and `open` give a desktop app's card (its window pane, as Open app answers it) instead of OSIRIS. */
function rig(o: {
  agent: Agent;
  look?: (n: number) => Promise<string[]> | string[];
  port?: Partial<StepPort>;
  allowOrigin?: (origin: string) => boolean;
  pauseWaitMs?: number;
  app?: Record<string, unknown> & { app_id: string };
  open?: () => Promise<{ pane_id: string; window_query?: { name: string; process?: string } }>;
}) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const plain: string[] = [];
  let looks = 0;
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    node: "effibit01",
    host: { open: o.open ?? (async () => ({ pane_id: "pane-1" })), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: o.allowOrigin ?? (() => true),
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => (o.look ?? (() => ROUTE))(++looks), ...(o.port ?? {}) },
    pauseWaitMs: o.pauseWaitMs ?? 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "m1" }],
      runTurn: async (req) => (plain.push(req.text), { stop_reason: "end", text: "plain" }),
      cancelTurn: async () => undefined,
    }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assignBody = async (body: Record<string, unknown>): Promise<void> => {
    const a = o.app ?? app;
    await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: a.app_id, app: a, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "route it", ...body }) } as never);
  };
  const run = async (card: Record<string, unknown> = cardOf(), extra: Record<string, unknown> = {}): Promise<void> => {
    await assignBody({ card, ...extra });
    await runner.idle();
  };
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const of = (kind: string): Record<string, unknown> | undefined => sent.find((s) => s.kind === kind)?.payload;
  return { mr, runner, sent, turns, plain, assignBody, run, progress, looks: () => looks, result: () => of("task.result"), blocked: () => of("task.blocked") };
}

/** A turn that does not answer by itself: the runner must end it. After 3 s it ends as an error, so a runner that does not fails the test instead of hanging it. */
function silent(): Promise<MissionTurnOutcome> {
  return new Promise((res) => void setTimeout(() => res({ stop_reason: "error", detail: "nothing cut this turn" }), 3000).unref());
}

type ReportGate = { id: string; met: string; by: string; evidence: string; claimed?: string };
function reportOf(p: Record<string, unknown> | undefined) {
  assert.ok(p, "a task.result was sent");
  return p["report"] as { card_id: string; status: string; summary: string; result: Record<string, unknown>; gates: ReportGate[]; stats: { model_requests: number; tool_calls: number; secs: number } };
}
const mets = (p: Record<string, unknown> | undefined): string[] => reportOf(p).gates.map((g) => `${g.id}:${g.met}`);

test("a card done in one turn ends in review, with the gates checked by the runner", async () => {
  const r = rig({
    agent: async (_req, io) => {
      await io.step({ tools: ["pane_act"], summary: "typed", action: 'typed "Sentosa" into e4', outcome: "ok" });
      await io.step({ tools: ["pane_snapshot"], summary: "read", action: "read the page", outcome: "ok" });
      return said(DONE);
    },
  });
  await r.run();
  assert.equal(r.turns.length, 1, "ONE agent turn");
  assert.equal(r.looks(), 1, "ONE page look for all the gates");
  const res = r.result();
  assert.equal(res?.["outcome"], "review");
  assert.deepEqual(mets(res), ["G1:yes", "G2:yes", "G3:yes"]);
  const rep = reportOf(res);
  assert.equal(rep.card_id, "mis-1/c1");
  assert.equal(rep.status, "done");
  assert.deepEqual(rep.result, { route_minutes: 18, distance_km: 8.1 });
  assert.ok(rep.gates.every((g) => g.by === "runner" && g.evidence !== ""));
  assert.equal(rep.gates[0]?.claimed, "yes", "the agent's own claim is kept beside the runner's check");
  assert.equal(rep.stats.tool_calls, 2);
  assert.equal(rep.stats.model_requests, 3);
  assert.ok(Number.isFinite(rep.stats.secs));
  assert.equal(r.blocked(), undefined);
});

test("the one turn is the rendered card with the pane and the fixed rules, in the mission's session, under the card's wall cap", async () => {
  const r = rig({ agent: async () => said(DONE) });
  await r.run();
  const t = r.turns[0]!;
  assert.equal(t.session_id, "mission:mis-1");
  assert.equal(t.wall_s, 420);
  assert.equal(t.pane_id, "pane-1");
  assert.match(t.text, /Task: Find the driving route from Marina Bay Sands to Sentosa and report its travel time and distance\./);
  assert.doesNotMatch(t.text, /card 1 of 2|mis-1\/c1|You are done when/, "the bookkeeping stays in code (cz0 B)");
  assert.match(t.text, /pane pane-1/);
  assert.match(t.text, /Record anything you find with mission_finding/);
  assert.doesNotMatch(t.text, /Instruction: /, "not the old one-turn text");
  assert.doesNotMatch(t.text, /Now do step/, "not a step prompt");
});

test("the mission chat gets the card's start line, its action lines and one end line with the gates", async () => {
  const r = rig({
    agent: async (_req, io) => {
      await io.step({ tools: ["pane_act"], summary: "typed", action: 'typed "Sentosa" into e4', outcome: "ok" });
      return said(DONE);
    },
  });
  await r.run();
  const lines = r.progress();
  assert.equal(lines[0], "Card 1 of 2 on effibit01: Route Marina Bay Sands to Sentosa in OSIRIS");
  assert.ok(lines.includes('Card 1 · typed "Sentosa" into e4 -> ok'));
  const end = lines.filter((l) => l.startsWith("Card 1 done"));
  assert.equal(end.length, 1);
  assert.match(end[0]!, /18 minutes and is 8\.1 km/);
  assert.match(end[0]!, /G1 ✓ A route to Sentosa is shown, G2 ✓ Time and distance are given, G3 ✓ They match the page/);
  assert.ok(!lines.some((l) => /^Step \d|^Action \d/.test(l)));
});

test("a page gate that is missing gets ONE rework turn in the same session, and is then met", async () => {
  const r = rig({ agent: async () => said(DONE), look: (n) => (n === 1 ? NO_ROUTE : ROUTE) });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.equal(r.turns[1]!.session_id, r.turns[0]!.session_id);
  assert.match(r.turns[1]!.text, /Not met: A route to Sentosa is shown: the page shows: .*; finish it or say why/);
  assert.match(r.turns[1]!.text, /Do not repeat anything you already did that saves, sends, deletes, buys or uploads/);
  assert.match(r.turns[1]!.text, /card-report/);
  assert.doesNotMatch(r.turns[1]!.text, /Time and distance are given/, "only the checks that are not met are named");
  assert.doesNotMatch(r.turns[1]!.text, /\bG\d\b|card 1 of 2/, "no gate ids or bookkeeping: the agent never saw them");
  assert.equal(r.result()?.["outcome"], "review");
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes", "G3:yes"]);
});

test("a page gate still missing after the rework blocks the task gate_unmet with the gate evidence", async () => {
  const r = rig({ agent: async () => said(DONE), look: () => NO_ROUTE });
  await r.run();
  assert.equal(r.turns.length, 2, "one rework, never a third turn");
  assert.equal(r.result(), undefined);
  const b = r.blocked();
  assert.equal(b?.["block_reason"], "gate_unmet");
  assert.match(String(b?.["detail"]), /G1 ✗ A route to Sentosa is shown \(the page shows: /);
  assert.ok(r.progress().some((l) => l.startsWith("Card 1 not done") && l.includes("G1 ✗")));
});

test("a page that cannot be read is unsure, never no", async () => {
  for (const [look, why] of [
    [() => Promise.reject(new Error("pane gone")), /could not be read/],
    [() => [] as string[], /nothing I can read/],
    [() => ['page "OSIRIS"', 'address "http://127.0.0.1:42003/"'], /nothing I can read/],
  ] as const) {
    const r = rig({ agent: async () => said(DONE), look });
    await r.run();
    assert.equal(r.turns.length, 1, "no rework turn for an unreadable page");
    assert.equal(r.blocked(), undefined);
    assert.equal(r.result()?.["outcome"], "review");
    assert.deepEqual(mets(r.result()), ["G1:unsure", "G2:yes", "G3:unsure"]);
    const end = r.progress().find((l) => l.startsWith("Card 1 done"));
    assert.ok(end, `expected a 'Card 1 done' line, got: ${r.progress().join(" | ")}`);
    assert.match(end, /not fully checked/i);
    assert.match(end, /G1 \? .*G3 \? /);
    assert.match(end, why);
    assert.doesNotMatch(end, /✗/);
  }
});

test("k62n (d): an unsure gate is not reworked or blocked by the runner on its own: the card ends in review with the gate unsure", async () => {
  for (const look of [() => Promise.reject(new Error("pane gone")), () => [] as string[]]) {
    const r = rig({ agent: async () => said(DONE), look });
    await r.run();
    assert.equal(r.turns.length, 1, "no rework turn for a doubt");
    assert.equal(r.blocked(), undefined);
    assert.equal(r.result()?.["outcome"], "review");
    assert.deepEqual(mets(r.result()).slice(0, 1), ["G1:unsure"]);
    assert.match(reportOf(r.result()).gates[0]!.evidence, /./);
  }
  const owner = rig({ agent: async () => said(DONE) });
  await owner.run(cardOf({ gates: [{ id: "G1", says: "It looks nice", check: "owner", required: true }] }));
  assert.equal(owner.turns.length, 1);
  assert.equal(owner.blocked(), undefined);
  assert.deepEqual(mets(owner.result()), ["G1:unsure"]);
});

test("k62o: a claimed action missing from the record or a proven mismatch still blocks beside an unsure gate", async () => {
  const unbacked = rig({
    agent: async () => ({ stop_reason: "end", text: `I typed "Sentosa" into the box.\n\`\`\`card-report\n${JSON.stringify(DONE)}\n\`\`\`` }),
  });
  await unbacked.run(cardOf({ gates: [{ id: "G1", says: "It looks nice", check: "owner", required: true }] }));
  assert.equal(unbacked.turns.length, 2);
  assert.equal(unbacked.result(), undefined);
  assert.equal(unbacked.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(unbacked.blocked()?.["detail"]), /typed "Sentosa"/);

  const mismatch = rig({ agent: async () => said(DONE), look: () => NO_ROUTE });
  await mismatch.run(
    cardOf({
      gates: [
        { id: "G1", says: "It looks nice", check: "owner", required: true },
        { id: "G2", says: "A route to Sentosa is shown", check: "page", expect: ["Marina Bay Sands", "Sentosa", "18 min"], required: true },
      ],
    }),
  );
  assert.equal(mismatch.turns.length, 2);
  assert.equal(mismatch.result(), undefined);
  assert.equal(mismatch.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(mismatch.blocked()?.["detail"]), /G2 ✗/);
});

test("a broken or missing report gets the rework turn", async () => {
  for (const first of ["I did it.", "```card-report\n{not json\n```", '```card-report\n{"status":"splendid"}\n```']) {
    const r = rig({ agent: async (_req, _io, n) => (n === 1 ? { stop_reason: "end", text: first } : said(DONE)) });
    await r.run();
    assert.equal(r.turns.length, 2, first);
    assert.match(r.turns[1]!.text, /I could not read your card report/);
    assert.equal(r.result()?.["outcome"], "review");
  }
});

test("a report for another card is not this card's report", async () => {
  const r = rig({ agent: async (_req, _io, n) => said(n === 1 ? { ...DONE, card_id: "mis-1/c9" } : DONE) });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.match(r.turns[1]!.text, /I could not read your card report: it is for another card/);
});

test("no report after the rework blocks gate_unmet, even when the page looks right", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: "All done, trust me." }) });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /no report/i);
});

test("an answer gate needs every field present and of the kind returns names", async () => {
  for (const [result, why] of [
    [{ route_minutes: 18 }, /distance_km is missing from your report/],
    [{ route_minutes: "eighteen", distance_km: 8.1 }, /route_minutes should be a number/],
  ] as const) {
    const r = rig({ agent: async (_req, _io, n) => said(n === 1 ? { ...DONE, result } : DONE) });
    await r.run();
    assert.equal(r.turns.length, 2);
    assert.match(r.turns[1]!.text, /Not met: Time and distance are given: /);
    assert.match(r.turns[1]!.text, why);
    assert.equal(r.result()?.["outcome"], "review");
  }
});

test("page_matches_answer catches a number that is not on the page; an optional gate does not cost a rework", async () => {
  const r = rig({ agent: async () => said({ ...DONE, result: { route_minutes: 18, distance_km: 1.1 } }) });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.deepEqual(mets(r.result()), ["G1:yes", "G2:yes", "G3:no"]);
  assert.match(reportOf(r.result()).gates[2]!.evidence, /distance_km=1\.1/);
  assert.ok(r.progress().some((l) => l.includes("G3 ✗ They match the page")));
});

test("a value is matched as a whole number on the page: 8 is not shown by 18 or 8.1", async () => {
  const r = rig({ agent: async () => said({ ...DONE, result: { route_minutes: 18, distance_km: 8 } }) });
  await r.run();
  assert.equal(mets(r.result())[2], "G3:no");
});

test("the agent's claim never decides a gate only the owner or the main machine can check", async () => {
  for (const check of ["owner", "judge"]) {
    const card = cardOf({ gates: [{ id: "G1", says: "It looks nice", check, required: true }] });
    const r = rig({ agent: async () => said(DONE) });
    await r.run(card);
    assert.equal(r.turns.length, 1);
    assert.equal(r.blocked(), undefined);
    assert.equal(r.result()?.["outcome"], "review");
    assert.deepEqual(mets(r.result()), ["G1:unsure"]);
    assert.equal(reportOf(r.result()).gates[0]?.by, "runner");
    const end = r.progress().find((l) => l.startsWith("Card 1 done"));
    assert.ok(end, `expected a 'Card 1 done' line, got: ${r.progress().join(" | ")}`);
    assert.match(end, /not fully checked/i);
    assert.match(end, /G1 \? It looks nice/);
    assert.equal(r.looks(), 0, "no gate needs the page, so it is not read");
  }
});

test("a page gate is met by a state the app was learned to show for it", async () => {
  const card = cardOf({ gates: [{ id: "G1", says: "The route is drawn", check: "page", expect: ["Directions ready"], required: true }] });
  const done_shows = [{ want: "The route is drawn", shows: ['heading "Marina Bay Sands to Sentosa"'] }];
  const r = rig({ agent: async () => said(DONE) });
  await r.run(card, { done_shows });
  assert.equal(r.turns.length, 1);
  assert.deepEqual(mets(r.result()), ["G1:yes"]);
  assert.match(reportOf(r.result()).gates[0]!.evidence, /the way it did before/);
});

test("a failed result is an honest result: outcome review, no rework", async () => {
  const r = rig({ agent: async () => said({ status: "failed", summary: "There is no driving route.", reason: "OSIRIS says no route exists" }), look: () => NO_ROUTE });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.equal(r.result()?.["outcome"], "review");
  assert.equal(reportOf(r.result()).status, "failed");
  assert.equal(r.blocked(), undefined);
});

test("an agent that says why in the rework turn ends as failed, not gate_unmet", async () => {
  const r = rig({ agent: async (_req, _io, n) => said(n === 1 ? DONE : { status: "failed", summary: "OSIRIS has no route.", reason: "no route" }), look: () => NO_ROUTE });
  await r.run();
  assert.equal(r.turns.length, 2);
  assert.equal(reportOf(r.result()).status, "failed");
});

test("a blocked report ends task.blocked capability_gap with the agent's reason", async () => {
  const r = rig({ agent: async () => said({ status: "blocked", reason: "OSIRIS asks for a login I do not have" }) });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.equal(r.blocked()?.["block_reason"], "capability_gap");
  assert.match(String(r.blocked()?.["detail"]), /asks for a login/);
});

test("a needs_info report ends task.blocked needs_info with the question (owner questions are a later card)", async () => {
  const r = rig({ agent: async () => said({ status: "needs_info", question: { ask: "Which Sentosa?", choices: ["Sentosa Island", "Sentosa Cove"] } }) });
  await r.run();
  assert.equal(r.turns.length, 1);
  assert.equal(r.blocked()?.["block_reason"], "needs_info");
  assert.match(String(r.blocked()?.["detail"]), /Which Sentosa\? \(Sentosa Island \/ Sentosa Cove\)/);
});

test("a cap or a crash of the turn ends with today's reason and no rework", async () => {
  for (const reason of ["wall_cap", "tool_cap"]) {
    const r = rig({ agent: async () => ({ stop_reason: reason, detail: reason }) });
    await r.run();
    assert.equal(r.turns.length, 1);
    assert.equal(r.blocked()?.["block_reason"], reason);
  }
  const r = rig({ agent: async () => Promise.reject(new Error("socket closed")) });
  await r.run();
  assert.equal(r.blocked()?.["block_reason"], "agent_crash");
});

test("a turn that does nothing for limits.idle_s is cut, said in the chat, and followed by the rework turn", async () => {
  const r = rig({ agent: (_req, _io, n) => (n === 1 ? silent() : Promise.resolve(said(DONE))) });
  await r.run(cardOf({ limits: { wall_s: 420, idle_s: 0.05, soft_requests: 30 } }));
  assert.equal(r.turns.length, 2);
  assert.ok(r.progress().some((l) => /^Card 1: the agent did nothing for .*, so I stopped its turn\.$/.test(l)));
  assert.match(r.turns[1]!.text, /the agent did nothing for/);
  assert.equal(r.result()?.["outcome"], "review");
});

test("the owner's Stop during the card's turn ends it owner_stopped, with no rework", async () => {
  let started!: () => void;
  const running = new Promise<void>((res) => (started = res));
  const r = rig({ agent: () => (started(), silent()) });
  await r.assignBody({ card: cardOf() });
  await Promise.race([running, r.runner.idle()]);
  await r.mr.steer({ task_id: "t1", text: "Stop", by: "owner" });
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
  assert.equal(r.result(), undefined);
  assert.equal(r.blocked()?.["block_reason"], "owner_stopped");
  assert.match(String(r.blocked()?.["detail"]), /Stopped by the owner at card 1 of 2/);
});

test("words steered to the task reach the card's turn after its tool call", async () => {
  let got: unknown;
  let release!: () => void;
  const gate = new Promise<void>((res) => (release = res));
  let started!: () => void;
  const running = new Promise<void>((res) => (started = res));
  const s = rig({
    agent: async (_req, io) => {
      started();
      await gate;
      got = await io.step({ tools: ["pane_snapshot"], summary: "read" });
      return said(DONE);
    },
  });
  await s.assignBody({ card: cardOf() });
  await running;
  await s.mr.steer({ task_id: "t1", text: "take the coastal road", by: "owner" });
  release();
  await s.runner.idle();
  assert.deepEqual(got, [{ text: "take the coastal road", by: "owner" }]);
});

test("the owner's words that came before the task ride the card's turn", async () => {
  const r = rig({ agent: async () => said(DONE) });
  await r.mr.steer({ task_id: "t1", text: "avoid the toll road", by: "owner" });
  await r.run();
  assert.match(r.turns[0]!.text, /Owner note: avoid the toll road/);
});

test("learning wraps the first turn: kept when the card is done on its own, not kept when it needed the rework", async () => {
  for (const [look, confirmed] of [[() => ROUTE, true], [(n: number) => (n === 1 ? NO_ROUTE : ROUTE), false]] as const) {
    const events: string[] = [];
    const r = rig({
      agent: async (_req, _io, n) => (events.push(`turn ${n}`), said(DONE)),
      look,
      port: {
        learnBegin: async (p) => (events.push(`begin ${p.pane_id} ${p.step.instruction}`), "tok"),
        learnEnd: async (p) => (events.push(`end ${p.token} ${p.confirmed}`), undefined),
      },
    });
    await r.run();
    assert.deepEqual(events, ["begin pane-1 Route Marina Bay Sands to Sentosa in OSIRIS", "turn 1", `end tok ${confirmed}`, ...(confirmed ? [] : ["turn 2"])]);
  }
});

test("the pane origin policy holds for every web app the card lists", async () => {
  const other = { app_id: "app-2", source: "web", origin: "http://127.0.0.1:42999", name: "Other" };
  const card = cardOf({ apps: [{ ...app, where: "either", owner_tab_rules: false }, { ...other, where: "either", owner_tab_rules: false }] });
  const r = rig({ agent: async () => said(DONE), allowOrigin: (o) => o === origin });
  await r.run(card, { apps: [other] });
  assert.equal(r.turns.length, 0);
  assert.equal(r.blocked()?.["block_reason"], "origin_not_allowed");
});

test("a task with planned steps and no card runs exactly as before", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: "Step done: yes" }) });
  await r.assignBody({ steps: ["Open the route"], steps_meta: [{ instruction: "Open the route", done_when: "Sentosa", kind: "once", way_hint: "agent" }], mode: "supervisor" });
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
  assert.match(r.turns[0]!.text, /Now do step 1 of 1|step 1 of 1/i);
  assert.ok(r.progress().includes("Step 1 of 1: Open the route"));
  assert.equal(r.result()?.["outcome"], "done");
  assert.equal(r.result()?.["report"], undefined);
});

test("a plain task, and a task whose card validateCard refuses, run as one turn with the old text", async () => {
  for (const extra of [{}, { card: cardOf({ card_version: 2 }) }, { card: cardOf({ mission_id: "mis-other" }) }, { card: "nonsense" }]) {
    const r = rig({ agent: async () => ({ stop_reason: "end", text: "the route is shown" }) });
    await r.assignBody(extra);
    await r.runner.idle();
    assert.equal(r.turns.length, 1);
    assert.match(r.turns[0]!.text, /^Mission mis-1, task t1\.[\s\S]*Instruction: route it/);
    assert.equal(r.looks(), 0);
    assert.equal(r.result()?.["outcome"], "done");
    assert.equal(r.result()?.["report"], undefined);
  }
});

// The owner's part in a card (design 2.4, 2.7, 8.1; card t_6a1e40a5): Apprentice asks once per card, a question of the agent waits for
// the owner's words, a gate still unmet asks Retry / Accept / Stop. Supervisor never asks.

type OwnerMode = "advisor" | "operator" | "supervisor";
type Ask = { kind: string; card_id?: string; question?: string; choices?: string[] };
type Rig = ReturnType<typeof rig>;
const nap = (ms: number): Promise<void> => new Promise((res) => void setTimeout(res, ms));

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (ok()) return;
    await nap(10);
  }
  assert.fail(`never happened: ${what}`);
}

const asksOf = (r: Rig, kind: string): Array<{ text: string; ask: Ask }> =>
  r.sent.filter((e) => e.kind === "task.progress" && (e.payload["ask"] as Ask | undefined)?.kind === kind).map((e) => ({ text: String(e.payload["text"]), ask: e.payload["ask"] as Ask }));
/** The card's own agent turns: a talk turn about the owner's words is not one. */
const cardTurns = (r: Rig) => r.turns.filter((t) => !t.text.includes("The owner is talking to you"));

/** Assigns the card in this mode. Operator has openRun's once-per-run start ask, approved here; Apprentice and Supervisor have none. */
async function start(mode: OwnerMode, o: { agent?: Agent; look?: (n: number) => string[]; wait?: number } = {}) {
  runApprovals.cancelTask("t1");
  const r = rig({ agent: o.agent ?? (async () => said(DONE)), ...(o.look ? { look: o.look } : {}), pauseWaitMs: o.wait ?? 5000 });
  const assigned = r.assignBody({ card: cardOf(), mode });
  if (mode === "operator") {
    const starts = () => runApprovals.pending("mis-1").filter((a) => a.task_id === "t1" && a.kind === "start");
    await until("the start ask", () => starts().length > 0);
    for (const a of starts()) runApprovals.decide(a.id, "approve", "owner");
  }
  const say = async (text: string): Promise<void> => {
    await nap(30); // askPaused waits from just after its line is sent
    await r.mr.steer({ task_id: "t1", text, by: "owner" });
  };
  const asked = async (kind: string) => {
    await until(`the ${kind} ask`, () => asksOf(r, kind).length > 0);
    return asksOf(r, kind)[0]!;
  };
  const end = async (): Promise<void> => {
    await assigned;
    await until("the task's end", () => !!(r.result() || r.blocked()));
    await r.runner.idle();
  };
  return { r, say, asked, end };
}

test("Apprentice asks before the card's turn: Approve / Change / Skip / Stop, in the card's own words, and nothing runs until the answer", async () => {
  const t = await start("advisor");
  const q = await t.asked("card");
  assert.deepEqual(q.ask.choices, ["Approve", "Change", "Skip", "Stop"]);
  assert.ok(q.text.startsWith("Waiting for the owner's approval on effibit01 (Apprentice mode) before card 1 of 2: Route Marina Bay Sands to Sentosa in OSIRIS"), q.text);
  assert.ok(isOwnerQuestion(q.text), "the main machine reads it as a question that waits");
  await nap(100);
  assert.equal(t.r.turns.length, 0);
  await t.say("Approve");
  await t.end();
  assert.equal(cardTurns(t.r).length, 1);
  assert.equal(t.r.result()?.["outcome"], "review");
  assert.equal(asksOf(t.r, "card").length, 1, "ONE ask");
});

test("Apprentice card ask: Change adds the owner's words to the card and runs it without a second ask", async () => {
  const t = await start("advisor");
  await t.asked("card");
  await t.say("change to take the coastal road");
  await t.end();
  assert.equal(cardTurns(t.r).length, 1);
  assert.match(cardTurns(t.r)[0]!.text, /take the coastal road/);
  assert.equal(asksOf(t.r, "card").length, 1);
  assert.equal(t.r.result()?.["outcome"], "review");
});

test("Apprentice card ask: Skip runs nothing and ends the card stopped, skipped by the owner, in review", async () => {
  const t = await start("advisor");
  await t.asked("card");
  await t.say("Skip");
  await t.end();
  assert.equal(t.r.turns.length, 0);
  assert.equal(t.r.result()?.["outcome"], "review");
  assert.equal(reportOf(t.r.result()).status, "stopped");
  assert.equal(reportOf(t.r.result()).summary, "skipped by the owner");
  assert.equal(t.r.blocked(), undefined);
});

test("Apprentice card ask: Stop runs nothing and ends owner_stopped", async () => {
  const t = await start("advisor");
  await t.asked("card");
  await t.say("Stop");
  await t.end();
  assert.equal(t.r.turns.length, 0);
  assert.equal(t.r.result(), undefined);
  assert.equal(t.r.blocked()?.["block_reason"], "owner_stopped");
});

test("Apprentice card ask: words that are no answer leave it waiting, and Approve still runs it", async () => {
  const t = await start("advisor");
  await t.asked("card");
  await t.say("what will this card cost me in time?");
  await nap(200);
  assert.equal(cardTurns(t.r).length, 0, "the card has not started");
  assert.equal(t.r.result() ?? t.r.blocked(), undefined);
  await t.say("Approve");
  await t.end();
  assert.equal(cardTurns(t.r).length, 1);
  assert.equal(t.r.result()?.["outcome"], "review");
});

test("Apprentice card ask: nobody answers, so the card does not start", async () => {
  const t = await start("advisor", { wait: 150 });
  await t.asked("card");
  await t.end();
  assert.equal(t.r.turns.length, 0);
  assert.equal(t.r.blocked()?.["block_reason"], "owner_denied");
  assert.match(String(t.r.blocked()?.["detail"]), /did not start/);
});

test("Operator and Supervisor get no card ask: the card just runs", async () => {
  for (const mode of ["operator", "supervisor"] as const) {
    const t = await start(mode);
    await t.end();
    assert.equal(asksOf(t.r, "card").length, 0, mode);
    assert.equal(cardTurns(t.r).length, 1, mode);
    assert.equal(t.r.result()?.["outcome"], "review", mode);
  }
});

test(
  "Apprentice asks once before a card: no Approve / Deny start ask in front of the card's own ask",
  async () => {
    runApprovals.cancelTask("t1");
    const r = rig({ agent: async () => said(DONE), pauseWaitMs: 5000 });
    const assigned = r.assignBody({ card: cardOf(), mode: "advisor" });
    const starts = () => runApprovals.pending("mis-1").filter((a) => a.task_id === "t1" && a.kind === "start");
    try {
      await until("the card ask or a start ask", () => asksOf(r, "card").length > 0 || starts().length > 0);
      assert.deepEqual(starts(), [], "no start ask in front of the card's own ask");
      assert.equal(asksOf(r, "card").length, 1);
    } finally {
      await nap(30); // askPaused waits from just after its line is sent
      await r.mr.steer({ task_id: "t1", text: "Stop", by: "owner" });
      runApprovals.cancelTask("t1");
      await assigned;
      await r.runner.idle();
    }
  },
);

const ASKS = { card_id: "mis-1/c1", status: "needs_info", question: { ask: "Which Sentosa?", choices: ["Sentosa Island", "Sentosa Cove"] } };
const asksFirst: Agent = async (req, _io, _n) => (req.text.includes("Which Sentosa?") || req.text.includes("The owner is talking to you") ? said(DONE) : said(ASKS));

for (const mode of ["advisor", "operator"] as const) {
  const begin = async (o: { wait?: number } = {}) => {
    const t = await start(mode, { agent: asksFirst, ...o });
    if (mode === "advisor") {
      await t.asked("card");
      await t.say("Approve");
    }
    return { ...t, q: await t.asked("needs_info") };
  };

  test(`needs_info (${mode}): the question waits for the owner, the answer goes into the same session and the card finishes`, async () => {
    const t = await begin();
    assert.equal(t.q.ask.card_id, "mis-1/c1");
    assert.equal(t.q.ask.question, "Which Sentosa?");
    assert.deepEqual(t.q.ask.choices, ["Sentosa Island", "Sentosa Cove"]);
    assert.match(t.q.text, /Which Sentosa\?/);
    assert.ok(isOwnerQuestion(t.q.text));
    assert.equal(t.r.result() ?? t.r.blocked(), undefined, "it waits");
    await t.say("Sentosa Island");
    await t.end();
    const turns = cardTurns(t.r);
    assert.equal(turns.length, 2);
    assert.equal(turns[1]!.session_id, turns[0]!.session_id);
    assert.match(turns[1]!.text, /Sentosa Island/);
    assert.match(turns[1]!.text, /Which Sentosa\?/);
    assert.equal(t.r.result()?.["outcome"], "review");
    assert.deepEqual(mets(t.r.result()), ["G1:yes", "G2:yes", "G3:yes"], "the gates are checked at the next report");
  });

  test(`needs_info (${mode}): a sentence that happens to hold the word stop is the answer, not a Stop`, async () => {
    const t = await begin();
    await t.say("the one next to the big bus stop");
    await t.end();
    assert.equal(cardTurns(t.r).length, 2);
    assert.match(cardTurns(t.r)[1]!.text, /the one next to the big bus stop/);
    assert.equal(t.r.result()?.["outcome"], "review");
  });

  test(`needs_info (${mode}): Skip ends the card stopped, skipped by the owner`, async () => {
    const t = await begin();
    await t.say("Skip");
    await t.end();
    assert.equal(cardTurns(t.r).length, 1);
    assert.equal(t.r.result()?.["outcome"], "review");
    assert.equal(reportOf(t.r.result()).status, "stopped");
    assert.equal(reportOf(t.r.result()).summary, "skipped by the owner");
  });

  test(`needs_info (${mode}): Stop ends owner_stopped`, async () => {
    const t = await begin();
    await t.say("Stop");
    await t.end();
    assert.equal(cardTurns(t.r).length, 1);
    assert.equal(t.r.blocked()?.["block_reason"], "owner_stopped");
  });

  test(`needs_info (${mode}): nobody answers, so the task blocks needs_info with the question`, async () => {
    // Apprentice also waits this long for its card ask, which begin() answers at once
    const t = await begin({ wait: 400 });
    await t.end();
    assert.equal(cardTurns(t.r).length, 1);
    assert.equal(t.r.blocked()?.["block_reason"], "needs_info");
    assert.match(String(t.r.blocked()?.["detail"]), /Which Sentosa\?/);
  });
}

test("needs_info (supervisor): nobody is asked, the task blocks needs_info with the question at once", async () => {
  const t = await start("supervisor", { agent: asksFirst });
  await t.end();
  assert.equal(cardTurns(t.r).length, 1);
  assert.equal(t.r.blocked()?.["block_reason"], "needs_info");
  assert.match(String(t.r.blocked()?.["detail"]), /Which Sentosa\?/);
  assert.equal(asksOf(t.r, "needs_info").length, 0);
});

for (const mode of ["advisor", "operator"] as const) {
  const begin = async (o: { wait?: number } = {}) => {
    const t = await start(mode, { look: (n) => (n <= 2 ? NO_ROUTE : ROUTE), ...o });
    if (mode === "advisor") {
      await t.asked("card");
      await t.say("Approve");
    }
    return { ...t, q: await t.asked("gate") };
  };

  test(`gate unmet after the rework (${mode}): the owner is asked Retry / Accept / Stop; Retry gives the card one more turn`, async () => {
    const t = await begin();
    assert.deepEqual(t.q.ask.choices, ["Retry", "Accept", "Stop"]);
    assert.match(t.q.text, /G1/);
    assert.ok(isOwnerQuestion(t.q.text));
    assert.equal(cardTurns(t.r).length, 2);
    assert.equal(t.r.result() ?? t.r.blocked(), undefined, "it waits");
    await t.say("Retry");
    await t.end();
    assert.equal(cardTurns(t.r).length, 3);
    assert.equal(t.r.result()?.["outcome"], "review");
    assert.equal(mets(t.r.result())[0], "G1:yes");
  });

  test(`gate unmet after the rework (${mode}): Accept takes the card as it is, the runner's verdict kept`, async () => {
    const t = await begin();
    await t.say("Accept");
    await t.end();
    assert.equal(cardTurns(t.r).length, 2);
    assert.equal(t.r.result()?.["outcome"], "review");
    const rep = reportOf(t.r.result()) as ReturnType<typeof reportOf> & { reason: string };
    assert.equal(rep.status, "done");
    assert.equal(rep.reason, "accepted by the owner");
    const g1 = rep.gates.find((g) => g.id === "G1");
    assert.equal(g1?.met, "no");
    assert.equal(g1?.by, "runner");
  });

  test(`gate unmet after the rework (${mode}): Stop ends owner_stopped`, async () => {
    const t = await begin();
    await t.say("Stop");
    await t.end();
    assert.equal(cardTurns(t.r).length, 2);
    assert.equal(t.r.blocked()?.["block_reason"], "owner_stopped");
  });

  test(`gate unmet after the rework (${mode}): nobody answers, so the task blocks gate_unmet`, async () => {
    const t = await begin({ wait: 400 });
    await t.end();
    assert.equal(cardTurns(t.r).length, 2);
    assert.equal(t.r.result(), undefined);
    assert.equal(t.r.blocked()?.["block_reason"], "gate_unmet");
  });
}

test("gate unmet after the rework (supervisor): gate_unmet, and nobody is asked", async () => {
  const t = await start("supervisor", { look: () => NO_ROUTE });
  await t.end();
  assert.equal(cardTurns(t.r).length, 2);
  assert.equal(t.r.blocked()?.["block_reason"], "gate_unmet");
  assert.equal(asksOf(t.r, "gate").length, 0);
});

// ---- v1.4.0 cu10 (design 7; k62m/k62n): a card whose outcome is a native window ----
// Its desktop_act results are receipts in the run's action record, and its outcome is checked from a fresh desktop read (the node's
// desktopLook, wire_learn.ts): the window's controls as lines plus ONE picture hash line, which is evidence for the owner, never a line
// the words check reads. A window that is gone, a locked screen or a helper that is down at check time is "unsure" with that reason.
const CALC = { app_id: "app-calc", source: "desktop", command: "calc", name: "Calculator" };
const CALC_OPEN = async () => ({ pane_id: "desktop:100", window_query: { name: "Calculator" } });
const CALC_PICTURE = "picture sha256:9f86d081884c7d65";
const CALC_WINDOW = ['text "Display is 7"', 'button "Seven"', 'button "Equals"', CALC_PICTURE];
function calcCard(): Record<string, unknown> {
  return cardOf({
    title: "Add 3 and 4 in Calculator",
    objective: "Add 3 and 4 in Calculator and report the total.",
    apps: [{ ...CALC, where: "canvas", owner_tab_rules: false }],
    constraints: [],
    information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The total is given", check: "answer", fields: { total: "number" }, required: true },
      { id: "G2", says: "The window shows it", check: "page_matches_answer", fields: ["total"], required: true },
    ],
    returns: { total: "number" },
  });
}
const CALC_DONE = { card_id: "mis-1/c1", status: "done", summary: "I clicked Equals and the display shows 7.", result: { total: 7 }, evidence: ["Display is 7"], gates: [{ id: "G2", met: "yes", evidence: "I saw it" }] };
/** One desktop_act as wire_turns.ts hands it to the runner (progress.ts words). */
function deskAct(args: Record<string, unknown>, ok: boolean, answer: string): AgentStep {
  return { tools: ["desktop_act"], summary: answer, action: actionWords("desktop_act", args), outcome: outcomeWords("desktop_act", ok, answer), ok };
}
const EQUALS = { window: { name: "Calculator" }, verb: "invoke", locator: { name: "Equals" } };
const EQUALS_OK = deskAct(EQUALS, true, "invoke done on the control. Take a new desktop_snapshot before the next act: the refs moved on.");
const EQUALS_REFUSED = deskAct(EQUALS, false, "verdict: failed. uia_stale control not found: Equals");
const gateOf = (p: Record<string, unknown> | undefined, id: string): ReportGate => reportOf(p).gates.find((g) => g.id === id)!;

test("cu10: a desktop card: an OK desktop_act on Equals backs 'I clicked Equals'; the window's fresh read meets the gate, its picture hash beside it", async () => {
  const r = rig({ app: CALC, open: CALC_OPEN, look: () => CALC_WINDOW, agent: async (_req, io) => (await io.step(EQUALS_OK), said(CALC_DONE)) });
  await r.run(calcCard());
  assert.equal(r.turns.length, 1, `no rework: the claim has its receipt\n${r.progress().join("\n")}`);
  assert.equal(r.turns[0]!.pane_id, "desktop:100");
  const res = r.result();
  assert.equal(res?.["outcome"], "review", r.progress().join("\n"));
  assert.deepEqual(mets(res), ["G1:yes", "G2:yes"]);
  const g2 = gateOf(res, "G2");
  assert.match(g2.evidence, /total=7 in "Display is 7"/);
  assert.match(g2.evidence, /picture of the window: sha256:9f86d081884c7d65/, "the picture is the owner's evidence beside the words");
  assert.ok(r.progress().some((l) => l.includes('clicked "Equals" -> ok')), r.progress().join("\n"));
});

test("cu10: a failed desktop_act is no receipt: 'I clicked Equals' over a refused act is reworked once, then the card is not done", async () => {
  const r = rig({ app: CALC, open: CALC_OPEN, look: () => CALC_WINDOW, agent: async (_req, io) => (await io.step(EQUALS_REFUSED), said(CALC_DONE)) });
  await r.run(calcCard());
  assert.equal(r.turns.length, 2, "ONE rework turn");
  assert.match(r.turns[1]!.text, /You said you clicked Equals, but the record of your actions shows no such action/);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /you said you clicked Equals/);
});

test("cu10: a window showing the wrong value is 'no' (same quote rules as a page): the card is reworked, then not done", async () => {
  const r = rig({ app: CALC, open: CALC_OPEN, look: () => ['text "Display is 8"', 'button "Equals"', CALC_PICTURE], agent: async (_req, io) => (await io.step(EQUALS_OK), said(CALC_DONE)) });
  await r.run(calcCard());
  assert.equal(r.turns.length, 2);
  assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
  assert.match(String(r.blocked()?.["detail"]), /G2 ✗ The window shows it \(not on the page as you quoted it: "Display is 7"/);
});

test("cu10: the window gone, the screen locked or the helper down at check time is 'unsure' with that reason: the card ends done, not fully checked", async () => {
  for (const why of ["the window is gone: it was closed on the machine", "the screen is locked, so the window could not be read", "the desktop helper is not running, so the window could not be read"]) {
    const r = rig({
      app: CALC,
      open: CALC_OPEN,
      look: () => {
        throw new Error(why);
      },
      agent: async (_req, io) => (await io.step(EQUALS_OK), said(CALC_DONE)),
    });
    await r.run(calcCard());
    const res = r.result();
    assert.equal(res?.["outcome"], "review", `${why}\n${r.progress().join("\n")}`);
    assert.deepEqual(mets(res), ["G1:yes", "G2:unsure"], why);
    assert.equal(gateOf(res, "G2").evidence, why);
    assert.equal(r.turns.length, 1, "unsure is never reworked");
    assert.ok(r.progress().some((l) => l.startsWith("Card 1 done, not fully checked") && l.includes(why)), r.progress().join("\n"));
  }
});

test("cu10: the picture is never a line the words check reads: a read of only its hash is unsure, and quoting the hash proves nothing", async () => {
  const only = rig({ app: CALC, open: CALC_OPEN, look: () => [CALC_PICTURE], agent: async (_req, io) => (await io.step(EQUALS_OK), said(CALC_DONE)) });
  await only.run(calcCard());
  assert.deepEqual(mets(only.result()), ["G1:yes", "G2:unsure"], only.progress().join("\n"));
  const quoted = rig({ app: CALC, open: CALC_OPEN, look: () => CALC_WINDOW, agent: async (_req, io) => (await io.step(EQUALS_OK), said({ ...CALC_DONE, evidence: [CALC_PICTURE] })) });
  await quoted.run(calcCard());
  assert.equal(quoted.blocked()?.["block_reason"], "gate_unmet", quoted.progress().join("\n"));
  assert.match(String(quoted.blocked()?.["detail"]), /not on the page as you quoted it: "picture sha256/);
});

test("cu10: a web card's look that fails is still 'the page could not be read' (the reason words are the desktop read's only)", async () => {
  const r = rig({
    look: () => {
      throw new Error("E_NOT_FOUND pane pane-1 detached");
    },
    agent: async () => said(DONE),
  });
  await r.run();
  assert.equal(gateOf(r.result(), "G1").evidence, "the page could not be read");
});

// cu34: replay 20261222T125408-cards (prose chat_report) and confirm wrong minutes are still blocked.
test("cu34: card_loop passes prose chat_report when route values match page, and still blocks wrong minutes", async () => {
  const card = cardOf({
    returns: { fastest_route_minutes: "number", fastest_route_kilometres: "number", chat_report: "string" },
    gates: [
      { id: "G1", says: "The report gives fastest_route_minutes, fastest_route_kilometres, chat_report", check: "answer", fields: ["fastest_route_minutes", "fastest_route_kilometres", "chat_report"], required: true },
      { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["fastest_route_minutes", "fastest_route_kilometres"], required: true },
    ],
  });

  const ok = rig({
    agent: async () =>
      said({
        card_id: "mis-1/c1",
        status: "done",
        summary: "OSIRIS shows 18 min and 8.1 km.",
        result: {
          fastest_route_minutes: 18,
          fastest_route_kilometres: 8.1,
          chat_report: "OSIRIS shows the fastest driving route as 18 min and 8.1 km, via Keppel Road.",
        },
        evidence: ["18 min", "8.1 km"],
        gates: [],
      }),
  });
  await ok.run(card);
  assert.equal(ok.blocked(), undefined, ok.progress().join("\n"));
  assert.equal(gateOf(ok.result(), "G1").met, "yes");
  assert.equal(gateOf(ok.result(), "G2").met, "yes");

  const wrong = rig({
    agent: async () =>
      said({
        card_id: "mis-1/c1",
        status: "done",
        summary: "OSIRIS shows 99 min and 8.1 km.",
        result: {
          fastest_route_minutes: 99,
          fastest_route_kilometres: 8.1,
          chat_report: "OSIRIS shows the fastest driving route as 99 min and 8.1 km.",
        },
        evidence: ["18 min", "8.1 km"],
        gates: [],
      }),
  });
  await wrong.run(card);
  assert.equal(wrong.blocked()?.["block_reason"], "gate_unmet", wrong.progress().join("\n"));
  assert.match(String(wrong.blocked()?.["detail"]), /fastest_route_minutes=99 is not in any line you quoted/);
});
