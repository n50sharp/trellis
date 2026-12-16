// A mission card on the minion (docs/v1.3.0/mission-cards-design.md 2.4, 2.5 point 1, 2.6, 8.3): ONE agent turn for body.card, the gates
// checked in code at the report, ONE rework turn, and a result that ends in review. Real mission runner on the real TaskRunner; a
// fake host, sender, agent and page port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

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
  gates: [{ id: "G1", met: "yes", evidence: "I saw it" }],
};

function rig(o: { agent: Agent; look?: (n: number) => Promise<string[]> | string[]; port?: Partial<StepPort>; allowOrigin?: (origin: string) => boolean }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const plain: string[] = [];
  let looks = 0;
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    node: "effibit01",
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: o.allowOrigin ?? (() => true),
    storeBlob: async () => "sha256:x",
    sender,
    steps: { look: async () => (o.look ?? (() => ROUTE))(++looks), ...(o.port ?? {}) },
    pauseWaitMs: 30,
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
    await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "route it", ...body }) } as never);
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
  assert.match(t.text, /card 1 of 2 \(mis-1\/c1\): Route Marina Bay Sands to Sentosa in OSIRIS/);
  assert.match(t.text, /You are done when:/);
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
  assert.match(r.turns[1]!.text, /Gate G1 is not met: the page shows: .*; finish it or say why/);
  assert.match(r.turns[1]!.text, /Do not repeat anything you already did that saves, sends, deletes, buys or uploads/);
  assert.match(r.turns[1]!.text, /card-report/);
  assert.doesNotMatch(r.turns[1]!.text, /Gate G2 /, "only the gates that are not met are named");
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
  for (const look of [
    () => Promise.reject(new Error("pane gone")),
    () => [] as string[],
    () => ['page "OSIRIS"', 'address "http://127.0.0.1:42003/"'],
  ]) {
    const r = rig({ agent: async () => said(DONE), look });
    await r.run();
    assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
    assert.match(String(r.blocked()?.["detail"]), /G1 \? .*G3 \? /);
    assert.doesNotMatch(String(r.blocked()?.["detail"]), /✗/);
    assert.match(r.turns[1]!.text, /Gate G1 could not be checked: .*; finish it or say why/);
  }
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
    assert.match(r.turns[1]!.text, /Gate G2 is not met: /);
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
    assert.equal(r.result(), undefined);
    assert.equal(r.blocked()?.["block_reason"], "gate_unmet");
    assert.match(String(r.blocked()?.["detail"]), /G1 \? It looks nice/);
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
