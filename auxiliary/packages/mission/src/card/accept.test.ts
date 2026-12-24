// Overlord card acceptance (docs/v1.3.0/mission-cards-design.md 2.5 point 2, 8.3 "Results ride the review lane" and
// "from_cards is filled at send time"; item MC7 slice S4a). Real SQLite queue (fleet.db in a temp dir), a fake core ledger.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { FleetTasks, TaskStore, dispatch } from "@trellis/fleet";
import { CardBook, CardLane, acceptCard, cardAnswerWord, cardAskId, cardReportQueue, returnNotes, type CardAsk } from "./accept.ts";
import type { CardReport, MissionCard } from "./types.ts";

function card(no: number, over: Partial<MissionCard> = {}): MissionCard {
  return {
    card_version: 1,
    card_id: `m1/c${no}`,
    mission_id: "m1",
    mission_name: "Flight check",
    card_no: no,
    cards: 2,
    title: no === 1 ? "Find the callsign of the flight" : "Track the flight by its callsign",
    objective: "One plain sentence.",
    apps: [{ app_id: "fr", source: "web", origin: "https://fr.example", name: "Radar", where: "canvas", owner_tab_rules: false }],
    constraints: [],
    limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
    information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [
      { id: "G1", says: "The flight is shown on the page", check: "page", expect: ["QFA"], required: true },
      { id: "G2", says: "The report gives the callsign", check: "answer", fields: ["callsign"], required: true },
      { id: "G3", says: "Nice to have", check: "page", expect: ["x"], required: false },
    ],
    returns: { callsign: "string", eta: "number?" },
    watch: null,
    mode: "operator",
    plan_approved: true,
    after: no === 1 ? [] : [1],
    ...over,
  };
}

function report(over: Partial<CardReport> = {}): CardReport {
  return {
    card_id: "m1/c1",
    status: "done",
    summary: "Found it",
    result: { callsign: "QFA2" },
    gates: [
      { id: "G1", met: "yes", by: "runner", evidence: "page shows QFA2" },
      { id: "G2", met: "yes", by: "runner", evidence: "callsign=QFA2" },
      { id: "G3", met: "no", by: "runner", evidence: "not shown" },
    ],
    ...over,
  };
}

test("acceptCard: every required gate yes by the runner with evidence and the returns match -> accept", () => {
  const d = acceptCard(card(1), report(), 1);
  assert.equal(d.to, "accept");
  assert.deepEqual(d.failed, []);
  assert.match(d.line, /card 1 of 2/i);
});

test("acceptCard: a gate only the agent claims, no evidence, a missing field or no report is a miss", () => {
  const agentOnly = report({ gates: [{ id: "G1", met: "yes", by: "agent", evidence: "trust me", claimed: "yes" }, { id: "G2", met: "yes", by: "runner", evidence: "callsign=QFA2" }] });
  assert.deepEqual(acceptCard(card(1), agentOnly, 1).failed.map((f) => f.id), ["G1"]);
  const noEvidence = report({ gates: [{ id: "G1", met: "yes", by: "runner", evidence: " " }, { id: "G2", met: "yes", by: "runner", evidence: "ok" }] });
  assert.deepEqual(acceptCard(card(1), noEvidence, 1).failed.map((f) => f.id), ["G1"]);
  // k62n: an unsure gate WITH evidence is no longer a miss (see the next tests); one with no evidence still is
  const unsureNoEvidence = report({ gates: [{ id: "G1", met: "unsure", by: "runner", evidence: " " }, { id: "G2", met: "yes", by: "runner", evidence: "ok" }] });
  const u = acceptCard(card(1), unsureNoEvidence, 1);
  assert.equal(u.to, "return");
  assert.match(u.failed[0]!.evidence, /no evidence/);
  // the answer fields are checked against `returns` again here: the runner's yes does not cover a missing callsign
  const wrongKind = report({ result: { callsign: 42 } });
  assert.deepEqual(acceptCard(card(1), wrongKind, 1).failed.map((f) => f.id), ["callsign"]);
  const optionalLeftOut = report({ result: { callsign: "QFA2" } });
  assert.equal(acceptCard(card(1), optionalLeftOut, 1).to, "accept");
  const none = acceptCard(card(1), null, 1);
  assert.equal(none.to, "return");
  assert.match(none.failed[0]!.evidence, /no card report/);
});

const UNSURE = (evidence = "canvas app, page not readable"): CardReport =>
  report({ gates: [{ id: "G1", met: "unsure", by: "runner", evidence }, { id: "G2", met: "yes", by: "runner", evidence: "callsign=QFA2" }] });

test("k62n (a): an unsure runner gate with its evidence is accepted, marked not fully checked, with the gate and the reason", () => {
  const d = acceptCard(card(1), UNSURE(), 1);
  assert.equal(d.to, "accept");
  assert.deepEqual(d.failed, []);
  assert.deepEqual(d.unchecked.map((u) => u.id), ["G1"]);
  assert.match(d.line, /not fully checked/i);
  assert.match(d.line, /G1 \(The flight is shown on the page\): canvas app, page not readable/);
  // every kind of doubt the runner can have takes the same way: a clock-only quote, an input the page does not show, owner and judge gates
  for (const why of ["the only lines you quoted change by themselves", "the page does not show travel_mode=driving outside a text box", "only the owner can confirm this", "only the main machine can judge this"]) {
    const x = acceptCard(card(1), UNSURE(why), 1);
    assert.equal(x.to, "accept", why);
    assert.match(x.line, new RegExp(why.slice(0, 30)));
  }
  // a card whose gates are all yes is plainly passed, not marked
  const plain = acceptCard(card(1), report(), 1);
  assert.deepEqual(plain.unchecked, []);
  assert.doesNotMatch(plain.line, /not fully checked/i);
  // the same on the second report of a card: still accepted, never asked
  assert.equal(acceptCard(card(1), UNSURE(), 2).to, "accept");
  assert.equal(acceptCard(card(1, { mode: "supervisor" }), UNSURE(), 2).to, "accept");
});

test("k62n (b): a proven mismatch (met=no) still blocks, also beside an unsure gate; the unsure one is not named as the miss", () => {
  const both = report({ gates: [{ id: "G1", met: "unsure", by: "runner", evidence: "page not readable" }, { id: "G2", met: "no", by: "runner", evidence: "callsign=QFA9 is not on the page" }] });
  const first = acceptCard(card(1), both, 1);
  assert.equal(first.to, "return");
  assert.deepEqual(first.failed.map((f) => f.id), ["G2"]);
  assert.deepEqual(returnNotes(first), ["last try: G2 not met: callsign=QFA9 is not on the page"]);
  const sup = acceptCard(card(1, { mode: "supervisor" }), both, 2);
  assert.equal(sup.to, "block");
  assert.equal(sup.block_reason, "gate_unmet");
  assert.doesNotMatch(sup.line, /G1/);
  assert.equal(acceptCard(card(1), both, 2).to, "ask");
});

test("k62n (c): what is not a runner's unsure with evidence behaves as before: agent-only claim, no gate, a wrong-kind field, an unsure with no evidence", () => {
  const agentUnsure = report({ gates: [{ id: "G1", met: "unsure", by: "agent", evidence: "looks fine to me", claimed: "yes" }, { id: "G2", met: "yes", by: "runner", evidence: "ok" }] });
  assert.deepEqual(acceptCard(card(1), agentUnsure, 1).failed.map((f) => f.id), ["G1"]);
  const missingGate = report({ gates: [{ id: "G2", met: "yes", by: "runner", evidence: "ok" }] });
  assert.match(acceptCard(card(1), missingGate, 1).failed[0]!.evidence, /did not check/);
  assert.deepEqual(acceptCard(card(1), report({ ...UNSURE(), result: { callsign: 42 } }), 1).failed.map((f) => f.id), ["callsign"]);
  assert.deepEqual(acceptCard(card(1), report({ ...UNSURE(), result: {} }), 1).failed.map((f) => f.id), ["callsign"]);
  const blank = acceptCard(card(1), UNSURE("  "), 1);
  assert.equal(blank.to, "return");
  assert.deepEqual(blank.unchecked, []);
});

test("k62o: real G2 unsure text from 20261220T011409-cards and 20261220T091202-cards is accepted as not fully checked", () => {
  const cases = [
    {
      name: "20261220T011409-cards",
      c: card(1, {
        mode: "supervisor",
        gates: [
          { id: "G1", says: "The report gives route_minutes, route_kilometres, route_via", check: "answer", fields: ["route_minutes", "route_kilometres", "route_via"], required: true },
          { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["route_minutes", "route_kilometres", "route_via"], required: true },
        ],
        returns: { route_minutes: "number", route_kilometres: "number", route_via: "string" },
      }),
      evidence: "the page does not show origin=Marina Bay Sands, mode=driving outside a text box, so this result cannot be tied to the card's inputs; only the owner can confirm it",
      result: { route_minutes: 18, route_kilometres: 8.1, route_via: "via Keppel Road/吉宝路" },
      g1Evidence: "route_minutes=18, route_kilometres=8.1, route_via=via Keppel Road/吉宝路",
    },
    {
      name: "20261220T091202-cards",
      c: card(1, {
        mode: "supervisor",
        gates: [
          { id: "G1", says: "The report gives minutes, kilometres, route_summary", check: "answer", fields: ["minutes", "kilometres", "route_summary"], required: true },
          { id: "G2", says: "The page shows the reported result", check: "page_matches_answer", fields: ["minutes", "kilometres", "route_summary"], required: true },
        ],
        returns: { minutes: "number", kilometres: "number", route_summary: "string" },
      }),
      evidence: "the page does not show mode=driving outside a text box, so this result cannot be tied to the card's inputs; only the owner can confirm it",
      result: { minutes: 18, kilometres: 8.1, route_summary: "via Keppel Road/吉宝路" },
      g1Evidence: "minutes=18, kilometres=8.1, route_summary=via Keppel Road/吉宝路",
    },
  ];
  for (const tc of cases) {
    const rep = report({
      result: tc.result,
      gates: [
        { id: "G1", met: "yes", by: "runner", evidence: tc.g1Evidence },
        { id: "G2", met: "unsure", by: "runner", evidence: tc.evidence },
      ],
    });
    for (const tries of [1, 2]) {
      const d = acceptCard(tc.c, rep, tries);
      assert.equal(d.to, "accept", `${tc.name} tries=${tries}`);
      assert.deepEqual(d.failed, [], `${tc.name} tries=${tries}`);
      assert.deepEqual(d.unchecked.map((u) => u.id), ["G2"], `${tc.name} tries=${tries}`);
      assert.match(d.line, /not fully checked/i, `${tc.name} tries=${tries}`);
      assert.match(d.line, /G2/, `${tc.name} tries=${tries}`);
      assert.ok(d.line.includes(tc.evidence), `${tc.name} tries=${tries}: line missing exact reason`);
    }
  }
});

test("acceptCard: status failed is an honest no and is accepted (the mission judge decides)", () => {
  const d = acceptCard(card(1), report({ status: "failed", summary: "No such flight today", gates: [], result: {} }), 1);
  assert.equal(d.to, "accept");
});

test("acceptCard: first miss returns, second miss asks (Advisor, Operator) or blocks gate_unmet (Supervisor)", () => {
  const miss = report({ gates: [{ id: "G1", met: "no", by: "runner", evidence: "page shows no flight" }, { id: "G2", met: "yes", by: "runner", evidence: "ok" }] });
  assert.equal(acceptCard(card(1), miss, 1).to, "return");
  assert.equal(acceptCard(card(1), miss, 2).to, "ask");
  assert.equal(acceptCard(card(1, { mode: "advisor" }), miss, 2).to, "ask");
  const sup = acceptCard(card(1, { mode: "supervisor" }), miss, 2);
  assert.equal(sup.to, "block");
  assert.equal(sup.block_reason, "gate_unmet");
  assert.deepEqual(returnNotes(acceptCard(card(1), miss, 1)), ["last try: G1 not met: page shows no flight"]);
  // the plain line names the gate, never a stack or a code
  assert.match(acceptCard(card(1), miss, 2).line, /Retry .*Accept .*Stop/);
});

test("cardAnswerWord: Retry, Accept (Skip) and a bare Stop answer a card's question; other words do not", () => {
  assert.equal(cardAnswerWord("Retry"), "retry");
  assert.equal(cardAnswerWord("try it again"), "retry");
  assert.equal(cardAnswerWord("Accept"), "accept");
  assert.equal(cardAnswerWord("accept it as it is."), "accept");
  assert.equal(cardAnswerWord("skip"), "accept");
  assert.equal(cardAnswerWord("Stop"), "stop");
  assert.equal(cardAnswerWord("retry with the other airport"), null);
  assert.equal(cardAnswerWord(undefined), null);
});

// ---------------------------------------------------------------------------------------------------------------
// The lane over a real queue: what the overlord records, what the dispatcher then sends.

interface Ev { seq: number; event_id: string; kind: string; payload: Record<string, unknown> }

class Ledger {
  events: Ev[] = [];
  async append(input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> {
    return input.map((e) => {
      const seq = this.events.length + 1;
      this.events.push({ seq, event_id: `ev-${seq}`, kind: e.kind, payload: structuredClone(e.payload) as Record<string, unknown> });
      return { seq, event_id: `ev-${seq}`, hash: `h${seq}`, ts: new Date(0).toISOString() };
    });
  }
}

const { Dispatcher, consumeTaskEvent } = dispatch;
const MINIONS: dispatch.MinionInfo[] = [{ node_id: "n-a", online: true, agents: [] }];

function rig(mode: MissionCard["mode"] = "operator") {
  const dir = mkdtempSync(join(tmpdir(), "card-accept-"));
  const ledger = new Ledger();
  let i = 0;
  const tasks = new FleetTasks({ store: new TaskStore(join(dir, "fleet.db")), append: (e) => ledger.append(e), newId: () => `id-${++i}` });
  const book = new CardBook();
  const asks: CardAsk[] = [];
  const errors: unknown[] = [];
  const sent: Array<Record<string, unknown>> = [];
  let r = 0;
  const dispatcher = new Dispatcher({
    queue: tasks as never,
    fleet: { send: async (m) => (sent.push(m.payload as Record<string, unknown>), { msg_id: "x" }) },
    minions: () => MINIONS,
    newId: () => `run-${++r}`,
    bodyFor: book.bodyFor(tasks.store),
  });
  const newLane = () => new CardLane({ store: tasks.store, record: (k, p) => tasks.record(k, p), book, ask: async (q) => void asks.push(q), onError: (e) => errors.push(e) });
  let lane = newLane();
  let applied = 0;
  /** The overlord's poll: new ledger events into the lane, then one settle, until nothing new comes. */
  const poll = async () => {
    for (;;) {
      const fresh = ledger.events.slice(applied);
      applied = ledger.events.length;
      for (const ev of fresh) lane.apply(ev);
      await lane.settle();
      if (ledger.events.length === applied) return;
    }
  };
  /** The minion's side of one card run: claim the last assign, then its task.result in review with the report. */
  const minionReports = async (rep: CardReport | null) => {
    const a = sent.at(-1)!;
    const task_id = a.task_id as string;
    const run_id = a.run_id as string;
    const deps = { queue: tasks as never, dispatcher };
    assert.equal((await consumeTaskEvent({ kind: "task.claim", from: "n-a", payload: { task_id, run_id } }, deps)).applied, true);
    const payload = { task_id, run_id, outcome: "review", ...(rep ? { report: rep } : {}) };
    const res = await consumeTaskEvent({ kind: "task.result", from: "n-a", payload }, { ...deps, queue: cardReportQueue(tasks as never, payload) as never });
    assert.equal(res.applied, true, res.reason);
  };
  const create = async () => {
    const c1 = await tasks.create({ idempotency_key: "m1/c1", title: "c1", body: JSON.stringify({ mission_id: "m1", card: card(1, { mode }) }), assignee: "minion:n-a", mission_id: "m1" });
    const c2 = await tasks.create({ idempotency_key: "m1/c2", title: "c2", body: JSON.stringify({ mission_id: "m1", card: card(2, { mode }) }), assignee: "minion:n-a", mission_id: "m1", parents: [c1.task.task_id] });
    return { c1: c1.task.task_id, c2: c2.task.task_id };
  };
  return {
    tasks, ledger, book, asks, errors, sent, dispatcher, poll, minionReports, create,
    restart: () => { lane = newLane(); applied = 0; },
    lane: () => lane,
    close: () => { tasks.store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

const bodyCard = (assign: Record<string, unknown>): MissionCard => (JSON.parse(assign.body as string) as { card: MissionCard }).card;

test("accept -> done: the child goes ready and its assign carries from_cards {c1.callsign: QFA2}", async () => {
  const t = rig();
  try {
    const { c1, c2 } = await t.create();
    await t.dispatcher.dispatchReady();
    assert.equal(t.sent.length, 1);
    assert.equal(t.sent[0]!.task_id, c1);
    // the first card goes out with today's body: nothing to fill yet
    assert.deepEqual(bodyCard(t.sent[0]!).information.from_cards, {});
    assert.equal(t.tasks.store.get(c2)!.state, "todo");
    await t.minionReports(report());
    // the overlord's own task_result carries the report (both paths: minion bus and the main machine's runner)
    const review = t.ledger.events.find((e) => e.kind === "task_result" && e.payload.outcome === "review")!;
    assert.equal((review.payload.report as CardReport).result.callsign, "QFA2");
    await t.poll();
    const outcomes = t.ledger.events.filter((e) => e.kind === "task_result" && e.payload.task_id === c1).map((e) => e.payload.outcome);
    assert.deepEqual(outcomes, ["review", "accepted", "done"]);
    assert.equal(t.tasks.store.get(c1)!.state, "done");
    assert.equal(t.tasks.store.get(c2)!.state, "ready");
    await t.dispatcher.dispatchReady();
    const child = t.sent.at(-1)!;
    assert.equal(child.task_id, c2);
    assert.deepEqual(bodyCard(child).information.from_cards, { "c1.callsign": "QFA2" });
    // nothing is rewritten in the queue: the stored body keeps the card as planned
    assert.deepEqual((JSON.parse(t.tasks.store.get(c2)!.body) as { card: MissionCard }).card.information.from_cards, {});
    assert.deepEqual(t.errors, []);
  } finally {
    t.close();
  }
});

test("k62n: a card with an unsure runner gate goes done through the lane; the owner's text says not fully checked, the result stays the plain fields", async () => {
  const t = rig();
  try {
    const { c1, c2 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(UNSURE("the page does not show travel_mode=driving outside a text box"));
    await t.poll();
    const outcomes = t.ledger.events.filter((e) => e.kind === "task_result" && e.payload.task_id === c1).map((e) => e.payload.outcome);
    assert.deepEqual(outcomes, ["review", "accepted", "done"], "no return, no block, no question");
    const accepted = t.ledger.events.find((e) => e.kind === "task_result" && e.payload.task_id === c1 && e.payload.outcome === "accepted")!;
    assert.match(String(accepted.payload.text), /not fully checked/i);
    assert.match(String(accepted.payload.text), /G1 .*travel_mode=driving/);
    assert.deepEqual(accepted.payload.result, { callsign: "QFA2" }, "the mark rides the text, never the result a later card reads");
    assert.equal(t.tasks.store.get(c1)!.state, "done");
    assert.equal(t.tasks.store.get(c2)!.state, "ready");
    assert.deepEqual(t.asks, []);
    assert.deepEqual(t.errors, []);
  } finally {
    t.close();
  }
});

test("a failed report with numbers is an honest no: accepted, but its numbers are not a result for the next card (cz0 B, evidence 15)", async () => {
  const t = rig();
  try {
    const { c1, c2 } = await t.create();
    await t.dispatcher.dispatchReady();
    // the agent could not do it and quoted what it saw last, from another flight
    await t.minionReports(report({ status: "failed", summary: "I could not find it; the last one I saw was QFA9", result: { callsign: "QFA9" }, gates: [] }));
    await t.poll();
    const accepted = t.ledger.events.find((e) => e.kind === "task_result" && e.payload.task_id === c1 && e.payload.outcome === "accepted")!;
    assert.deepEqual(accepted.payload.result, {}, "a failed card has no result");
    assert.match(String(accepted.payload.text), /honest no/);
    assert.equal(t.tasks.store.get(c2)!.state, "ready");
    await t.dispatcher.dispatchReady();
    assert.deepEqual(bodyCard(t.sent.at(-1)!).information.from_cards, {}, "QFA9 never reaches card 2");
  } finally {
    t.close();
  }
});

test("a failed gate -> returned and re-sent once with the note in owner_notes", async () => {
  const t = rig();
  try {
    const { c1 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(report({ gates: [{ id: "G1", met: "no", by: "runner", evidence: "page shows no flight" }, { id: "G2", met: "yes", by: "runner", evidence: "callsign=QFA2" }] }));
    await t.poll();
    const outcomes = t.ledger.events.filter((e) => e.payload.task_id === c1 && (e.kind === "task_result" || (e.kind === "task_assigned" && e.payload.op === "assign"))).map((e) => `${e.kind}:${String(e.payload.outcome ?? e.payload.op)}`);
    assert.deepEqual(outcomes, ["task_result:review", "task_result:returned", "task_assigned:assign"]);
    assert.equal(t.tasks.store.get(c1)!.state, "ready");
    await t.dispatcher.dispatchReady();
    const again = t.sent.at(-1)!;
    assert.equal(again.task_id, c1);
    assert.notEqual(again.run_id, t.sent[0]!.run_id);
    assert.deepEqual(bodyCard(again).information.owner_notes, ["last try: G1 not met: page shows no flight"]);
    // a good second try is accepted
    await t.minionReports(report());
    await t.poll();
    assert.equal(t.tasks.store.get(c1)!.state, "done");
  } finally {
    t.close();
  }
});

const MISS = (): CardReport => report({ gates: [{ id: "G1", met: "no", by: "runner", evidence: "page shows no flight" }, { id: "G2", met: "yes", by: "runner", evidence: "ok" }] });

test("second miss in Supervisor -> task_blocked gate_unmet, nobody asked", async () => {
  const t = rig("supervisor");
  try {
    const { c1, c2 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    const task = t.tasks.store.get(c1)!;
    assert.equal(task.state, "blocked");
    assert.equal(task.block_reason, "gate_unmet");
    const blocked = t.ledger.events.find((e) => e.kind === "task_blocked")!;
    assert.match(String(blocked.payload.detail), /G1/);
    assert.deepEqual(t.asks, []);
    assert.equal(t.tasks.store.get(c2)!.state, "todo");
  } finally {
    t.close();
  }
});

test("second miss in Operator -> one owner question (Retry / Accept / Stop); Accept takes it as it is", async () => {
  const t = rig("operator");
  try {
    const { c1, c2 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    await t.poll();
    assert.equal(t.asks.length, 1);
    assert.equal(t.asks[0]!.mission_id, "m1");
    assert.equal(t.asks[0]!.msg_id, cardAskId(c1, t.sent.at(-1)!.run_id as string));
    assert.match(t.asks[0]!.text, /Retry .*Accept .*Stop/);
    assert.equal(t.tasks.store.get(c1)!.state, "review");
    assert.deepEqual(t.lane().waiting("m1"), { task_id: c1, card_no: 1 });
    const said = await t.lane().answer("m1", "accept", "owner");
    assert.match(said ?? "", /card 1/i);
    await t.poll();
    assert.equal(t.tasks.store.get(c1)!.state, "done");
    assert.equal(t.tasks.store.get(c2)!.state, "ready");
    assert.equal(t.lane().waiting("m1"), undefined);
    assert.equal(await t.lane().answer("m1", "retry", "owner"), null);
  } finally {
    t.close();
  }
});

test("Retry after the question sends the card once more with the note", async () => {
  const t = rig("operator");
  try {
    const { c1 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    await t.lane().answer("m1", "retry", "owner");
    await t.poll();
    assert.equal(t.tasks.store.get(c1)!.state, "ready");
    await t.dispatcher.dispatchReady();
    assert.deepEqual(bodyCard(t.sent.at(-1)!).information.owner_notes, ["last try: G1 not met: page shows no flight"]);
  } finally {
    t.close();
  }
});

test("a replayed review acts once: the same event twice, and a catch-up after a restart", async () => {
  const t = rig("operator");
  try {
    const { c1 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(report());
    const review = t.ledger.events.find((e) => e.kind === "task_result" && e.payload.outcome === "review")!;
    t.lane().apply(review); // delivered twice before the poll
    await t.poll();
    const decided = () => t.ledger.events.filter((e) => e.payload.task_id === c1 && e.kind === "task_result" && e.payload.outcome !== "review").length;
    assert.equal(decided(), 2); // accepted, done
    const n = t.ledger.events.length;
    // a restart: the lane reads the whole ledger again; nothing new is recorded
    t.restart();
    await t.poll();
    assert.equal(t.ledger.events.length, n);
    assert.equal(decided(), 2);
  } finally {
    t.close();
  }
});

test("catch-up after a restart: a review nobody decided yet is decided once, and the owner is asked only once", async () => {
  const t = rig("operator");
  try {
    const { c1, c2 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    assert.equal(t.asks.length, 1);
    // the question is in the ledger as the mission chat line with its fixed id
    await t.ledger.append([{ kind: "mission_msg" as LedgerAppendEventInput["kind"], payload: { mission_id: "m1", msg_id: t.asks[0]!.msg_id, from: "mission", text: t.asks[0]!.text }, sensitivity: "internal" }]);
    t.restart();
    await t.poll();
    assert.equal(t.asks.length, 1);
    assert.deepEqual(t.lane().waiting("m1"), { task_id: c1, card_no: 1 });
    void c2;
  } finally {
    t.close();
  }
});

test("from_cards waits after a restart until the ledger was read (CardBook.expect / primed)", async () => {
  const t = rig();
  try {
    const { c1, c2 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(report());
    await t.poll();
    // a fresh book (the node restarted): the child is ready, its parents' results are not read yet
    const book = new CardBook();
    book.expect();
    const bodyFor = book.bodyFor(t.tasks.store);
    const child = t.tasks.store.get(c2)!;
    assert.equal(bodyFor(child), null);
    // a task with no card is never held back
    assert.equal(bodyFor({ ...child, body: "plain step" }), undefined);
    for (const ev of t.ledger.events) new CardLane({ store: t.tasks.store, record: async () => ({}), book, ask: async () => {}, onError: () => {} }).apply(ev);
    book.primed();
    const filled = bodyFor(child);
    assert.equal(typeof filled, "string");
    assert.deepEqual((JSON.parse(filled!) as { card: MissionCard }).card.information.from_cards, { "c1.callsign": "QFA2" });
    void c1;
  } finally {
    t.close();
  }
});

// ---- v1.4.7 nc3: a task that goes out again after its machine dropped out --------------------------------------------

/** The minion claims the last assign of `task_id`, then its lease runs out: what reclaim.ts records. */
async function claimAndDrop(t: ReturnType<typeof rig>, task_id: string): Promise<void> {
  const run_id = t.sent.filter((a) => a.task_id === task_id).at(-1)!.run_id as string;
  assert.equal((await consumeTaskEvent({ kind: "task.claim", from: "n-a", payload: { task_id, run_id } }, { queue: t.tasks as never, dispatcher: t.dispatcher })).applied, true);
  await t.tasks.record("task_blocked", { task_id, run_id, block_reason: "lease_expired", failure: true });
  await t.tasks.record("task_assigned", { op: "assign", task_id });
  t.dispatcher.settle(task_id);
}

const stepBody = JSON.stringify({ mission_id: "m1", instruction: "Do the form", steps: ["A", "B", "C"] });

test("nc3: a card returned once whose second run drops gets the return note first, then the drop note", async () => {
  const t = rig();
  try {
    const { c1 } = await t.create();
    await t.dispatcher.dispatchReady();
    await t.minionReports(MISS());
    await t.poll();
    await t.dispatcher.dispatchReady();
    await claimAndDrop(t, c1);
    await t.poll();
    await t.dispatcher.dispatchReady();
    assert.equal(t.sent.length, 3);
    const notes = bodyCard(t.sent.at(-1)!).information.owner_notes as string[];
    assert.equal(notes.length, 2, JSON.stringify(notes));
    assert.equal(notes[0], "last try: G1 not met: page shows no flight");
    assert.match(notes[1]!, /dropped out/);
  } finally {
    t.close();
  }
});

test("nc3: before the ledger is read a re-sent step task waits and a first dispatch does not; after, it goes out with its step", async () => {
  const t = rig();
  try {
    t.book.expect();
    const a = (await t.tasks.create({ idempotency_key: "m1/a", title: "a", body: stepBody, assignee: "minion:n-a", mission_id: "m1" })).task.task_id;
    await t.dispatcher.dispatchReady();
    const run_id = t.sent[0]!.run_id as string;
    assert.equal((await consumeTaskEvent({ kind: "task.claim", from: "n-a", payload: { task_id: a, run_id } }, { queue: t.tasks as never, dispatcher: t.dispatcher })).applied, true);
    await t.tasks.record("task_progress", { task_id: a, run_id, text: "Step 2 of 3: B" });
    await t.tasks.record("task_blocked", { task_id: a, run_id, block_reason: "lease_expired", failure: true });
    await t.tasks.record("task_assigned", { op: "assign", task_id: a });
    t.dispatcher.settle(a);
    const b = (await t.tasks.create({ idempotency_key: "m1/b", title: "b", body: stepBody, assignee: "minion:n-a", mission_id: "m1" })).task.task_id;
    await t.dispatcher.dispatchReady();
    assert.deepEqual(t.sent.map((s) => s.task_id), [a, b], "only the first dispatch goes out");
    assert.equal(t.sent[1]!.body, stepBody);
    await t.poll();
    t.book.primed();
    await t.dispatcher.dispatchReady();
    assert.equal(t.sent.length, 3);
    assert.equal(t.sent[2]!.task_id, a);
    assert.deepEqual(JSON.parse(t.sent[2]!.body as string), { ...JSON.parse(stepBody), resume_from_step: 2, resume_after_drop: true });
  } finally {
    t.close();
  }
});

test("nc3: the step leaves the book once the task ended, and is kept through a drop", () => {
  const t = rig();
  try {
    let seq = 0;
    const apply = (kind: string, payload: Record<string, unknown>) => t.lane().apply({ seq: ++seq, event_id: `e${seq}`, kind, payload: { task_id: "x", run_id: "r", ...payload } } as never);
    const step = () => apply("task_progress", { text: "Step 2 of 3: B" });
    step();
    assert.deepEqual(t.book.stepOf("x"), { step: 2, steps: 3 });
    apply("task_blocked", { block_reason: "lease_expired", failure: true });
    assert.deepEqual(t.book.stepOf("x"), { step: 2, steps: 3 }, "kept through a drop");
    apply("task_blocked", { block_reason: "failure_breaker", failure: true });
    assert.equal(t.book.stepOf("x"), undefined, "gone after another block reason");
    step();
    apply("task_result", { outcome: "done" });
    assert.equal(t.book.stepOf("x"), undefined, "gone after the result");
  } finally {
    t.close();
  }
});
