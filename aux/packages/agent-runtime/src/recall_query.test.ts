// Better recall, rules only in the turn: docs/78-v110-design.md section 1 M3 points 1-3, 6.1 and 6.9.
// Unit tests for recall_query.ts and the MEMEVAL run over the baseline fixture (before = raw query, items only, the
// baseline path; after = the recall plan: [raw, expanded] queries, items + capsules, capsule cap, date boost).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { BuiltinProvider, ProviderRegistry, openNodeDb, remember } from "../../memory/src/index.ts";
import { FIXTURE_NOW, loadEvalCases, loadFixtureEvents, projectFixture, type EvalCase } from "../../memory/src/eval.ts";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import {
  classifyIntent,
  expandFollowUp,
  extractTemporal,
  FOLLOW_UP_MAX_CHARS,
  isFollowUp,
  planRecall,
  recallParams,
  extractAsOf,
} from "./recall_query.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";
import { fixture } from "../../memory/src/testdata/helpers.ts";
import * as recallQuery from "./recall_query.ts";

// FIXTURE_NOW = 2026-11-22T12:00Z, a Sunday.
const NOW = FIXTURE_NOW;

test("isFollowUp: short prompts and prompts leaning on the previous turn", () => {
  assert.equal(FOLLOW_UP_MAX_CHARS, 60);
  assert.equal(isFollowUp("How many minutes is it?"), true);
  assert.equal(isFollowUp("Do that again"), true);
  assert.equal(
    isFollowUp("Please give me the same numbers as before but for the second datacenter in the north region"),
    true,
  );
  assert.equal(
    isFollowUp("Please write a deployment checklist for the new payments service with rollback steps included"),
    false,
  );
  assert.equal(isFollowUp(""), false);
});

test("expandFollowUp: previous user text head + current prompt; none without a previous turn", () => {
  const prev = "Check the WireGuard VPN gateway in Frankfurt.";
  const ex = expandFollowUp("What MTU and listen port are configured?", prev);
  assert.ok(ex !== null);
  assert.ok(ex.startsWith("Check the WireGuard VPN gateway in Frankfurt."));
  assert.ok(ex.endsWith("What MTU and listen port are configured?"));
  assert.equal(expandFollowUp("What MTU and listen port are configured?", undefined), null);
  assert.equal(expandFollowUp("What MTU and listen port are configured?", "   "), null);
  // the head is bounded so a long previous message cannot flood the query
  const long = "word ".repeat(400);
  const ex2 = expandFollowUp("and again?", long)!;
  assert.ok(ex2.length < 400, `expanded query too long: ${ex2.length}`);
  // not a follow-up: no expansion
  assert.equal(
    expandFollowUp("Please write a deployment checklist for the new payments service with rollback steps included", prev),
    null,
  );
});

test("classifyIntent (mnemosyne query_intent port): temporal phrases", () => {
  for (const q of [
    "What did we do last week?",
    "What happened on Tuesday?",
    "What did we decide about the feature flags?",
    "What did we benchmark on 2026-11-03?",
    "Which day summary mentions Aurora vacuum tuning?",
  ]) {
    assert.equal(classifyIntent(q).temporal, true, q);
  }
  for (const q of ["What port does the Prometheus alertmanager use?", "Which Python version does the SDK require?"]) {
    assert.equal(classifyIntent(q).temporal, false, q);
  }
  assert.equal(classifyIntent("how do I deploy the service").category, "procedural");
});

test("extractTemporal (mnemosyne temporal_parser port): dates resolve to a window", () => {
  assert.deepEqual(pick(extractTemporal("What did we benchmark on 2026-11-03?", NOW)), {
    precision: "day",
    from: "2026-11-03",
    to: "2026-11-03",
  });
  // last week from Sunday 2026-11-22: the ISO week Monday 2026-11-09 .. Sunday 2026-11-15
  assert.deepEqual(pick(extractTemporal("What did we decide last week?", NOW)), {
    precision: "week",
    from: "2026-11-09",
    to: "2026-11-15",
  });
  // bare day name: the most recent past Tuesday
  assert.deepEqual(pick(extractTemporal("What happened on Tuesday?", NOW)), {
    precision: "day",
    from: "2026-11-17",
    to: "2026-11-17",
  });
  assert.deepEqual(pick(extractTemporal("what did we do yesterday", NOW)), {
    precision: "day",
    from: "2026-11-21",
    to: "2026-11-21",
  });
  assert.deepEqual(pick(extractTemporal("anything from 3 days ago", NOW)), {
    precision: "day",
    from: "2026-11-19",
    to: "2026-11-19",
  });
  assert.deepEqual(pick(extractTemporal("what changed last month", NOW)), {
    precision: "month",
    from: "2026-10-01",
    to: "2026-10-31",
  });
  assert.equal(extractTemporal("What port does it use?", NOW).precision, "unknown");
  assert.equal(extractTemporal("What port does it use?", NOW).from, undefined);
});

function pick(t: { precision: string; from?: string; to?: string }) {
  return { precision: t.precision, from: t.from, to: t.to };
}

test("planRecall: raw query always first; follow-up adds the expansion; capsules capped 1, 2 when temporal", () => {
  const p1 = planRecall("Please write a deployment checklist for the new payments service with rollback steps", {
    prevUserText: "Check the WireGuard VPN gateway in Frankfurt.",
    now: NOW,
  });
  assert.deepEqual(p1.queries, ["Please write a deployment checklist for the new payments service with rollback steps"]);
  assert.deepEqual(p1.sources, ["item", "capsule"]);
  assert.equal(p1.max_capsules, 1);
  assert.equal(p1.temporal, false);
  assert.equal(p1.date_hint, undefined);

  const p2 = planRecall("What MTU and listen port are configured?", {
    prevUserText: "Check the WireGuard VPN gateway in Frankfurt.",
    now: NOW,
  });
  assert.equal(p2.follow_up, true);
  assert.equal(p2.queries.length, 2);
  assert.equal(p2.queries[0], "What MTU and listen port are configured?");
  assert.match(p2.queries[1]!, /WireGuard/);

  const p3 = planRecall("What did we decide last week?", { now: NOW });
  assert.equal(p3.temporal, true);
  assert.equal(p3.max_capsules, 2);
  assert.deepEqual(p3.date_hint, { from: "2026-11-09", to: "2026-11-15" });

  const params = recallParams(p2, { k: 5, max_tokens: 3000, session_id: "s1" });
  assert.deepEqual(params, {
    query: "What MTU and listen port are configured?",
    queries: p2.queries,
    sources: ["item", "capsule"],
    max_capsules: 1,
    k: 5,
    max_tokens: 3000,
    session_id: "s1",
  });
  const params3 = recallParams(p3, { k: 5, max_tokens: 3000 });
  assert.deepEqual(params3.date_hint, { from: "2026-11-09", to: "2026-11-15" });
  assert.equal(params3.max_capsules, 2);
  assert.equal("queries" in params3, false, "a single query is sent as query only");
});

// ---- MEMEVAL over the baseline fixture ------------------------------------------------------------------------------

/** Extra rule cases (kept here: a cases-*.json file in evalset/ would change the 50-case set eval.test.ts pins). */
const M3_EXTRA: EvalCase[] = [
  { id: "m3-tp-lastweek", ability: "temporal", ask: "What did we do last week?", agent_id: "overlord", expect_refs: ["cap-day-3", "cap-day-4"], expect_absent_refs: [] },
  { id: "m3-tp-tuesday", ability: "temporal", ask: "What happened on Tuesday?", agent_id: "overlord", expect_refs: ["cap-day-5"], expect_absent_refs: [] },
  { id: "m3-fu-again", ability: "follow_up", ask: "Tell me that again", prev_turn: "Look at the backup cron job for pg-analytics.", agent_id: "ops", expect_refs: ["it-fu-02"], expect_absent_refs: [] },
  { id: "m3-fu-same", ability: "follow_up", ask: "The same for its timeout?", prev_turn: "Review the Enterprise tier support escalation SLA.", agent_id: "overlord", expect_refs: ["it-fu-04"], expect_absent_refs: [] },
];

interface CaseOut { ability: string; answerable: boolean; hit5: boolean; rr: number; abstained: boolean; tokens: number }

function score(c: EvalCase, perAgent: Array<Array<{ ref: string; tokens: number }>>): CaseOut {
  const answerable = c.unanswerable !== true && c.expect_refs.length > 0;
  const hit5 = answerable && perAgent.every((hits) => hits.slice(0, 5).some((h) => c.expect_refs.includes(h.ref)));
  const rrs = perAgent.map((hits) => {
    const i = hits.findIndex((h) => c.expect_refs.includes(h.ref));
    return i >= 0 ? 1 / (i + 1) : 0;
  });
  const rr = answerable ? rrs.reduce((a, b) => a + b, 0) / rrs.length : 0;
  const abstained = !answerable && perAgent.every((h) => h.length === 0);
  const tokens = (perAgent[0] ?? []).reduce((s, h) => s + h.tokens, 0);
  return { ability: c.ability, answerable, hit5, rr, abstained, tokens };
}

function summarize(outs: CaseOut[]) {
  const by: Record<string, { n: number; hit: number; rr: number }> = {};
  for (const o of outs) {
    const g = (by[o.ability] ??= { n: 0, hit: 0, rr: 0 });
    if (o.ability === "unanswerable") {
      g.n += 1;
      g.hit += o.abstained ? 1 : 0; // the unanswerable ability scores abstention
    } else if (o.answerable) {
      g.n += 1;
      g.hit += o.hit5 ? 1 : 0;
      g.rr += o.rr;
    }
  }
  const ans = outs.filter((o) => o.answerable);
  const tokens = outs.map((o) => o.tokens).sort((a, b) => a - b);
  return {
    recall_at5: ans.filter((o) => o.hit5).length / ans.length,
    mrr: ans.reduce((s, o) => s + o.rr, 0) / ans.length,
    ability: Object.fromEntries(Object.entries(by).map(([k, g]) => [k, g.n ? g.hit / g.n : 0])),
    injected_tokens: Math.round(tokens.reduce((a, b) => a + b, 0) / Math.max(1, tokens.length)),
    injected_tokens_p95: tokens[Math.min(tokens.length - 1, Math.floor(tokens.length * 0.95))] ?? 0,
  };
}

test("MEMEVAL m3: follow-up and temporal recall@5 above the C2 path, no ability down more than 0.02, tokens <= 3000", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-m3-"));
  const db = openNodeDb(join(dir, "node.db"), { vectors: false });
  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await projectFixture(db, await loadFixtureEvents());
  const registry = new ProviderRegistry();
  registry.register(new BuiltinProvider({ db, append: async () => [], now: () => NOW }));

  const cases = [...(await loadEvalCases()), ...M3_EXTRA];
  const before: CaseOut[] = [];
  const after: CaseOut[] = [];
  for (const c of cases) {
    const agents = c.agents && c.agents.length > 0 ? c.agents : [c.agent_id ?? "overlord"];
    const b: Array<Array<{ ref: string; tokens: number }>> = [];
    const a: Array<Array<{ ref: string; tokens: number }>> = [];
    for (const agent of agents) {
      // before: the baseline path (eval.ts runEval): the raw prompt, items only
      b.push(await registry.recall({ text: c.ask, k: 5, max_tokens: 3000, now: NOW }, { agent_id: agent }));
      // after: the recall plan, sent the way loop.ts sends it and aux-node memory.ts passes it on
      const plan = planRecall(c.ask, { ...(c.prev_turn ? { prevUserText: c.prev_turn } : {}), now: NOW });
      const p = recallParams(plan, { k: 5, max_tokens: 3000 });
      a.push(
        await registry.recall(
          {
            text: String(p.query),
            ...(p.queries ? { queries: p.queries as string[] } : {}),
            sources: p.sources as Array<"item" | "capsule">,
            max_capsules: p.max_capsules as number,
            ...(p.date_hint ? { date_hint: p.date_hint as { from: string; to: string } } : {}),
            k: 5,
            max_tokens: 3000,
            now: NOW,
          },
          { agent_id: agent },
        ),
      );
    }
    before.push(score(c, b));
    after.push(score(c, a));
  }
  const sb = summarize(before);
  const sa = summarize(after);
  const f = (n: number) => n.toFixed(3);
  console.log(
    `MEMEVAL m3_recall_at5=${f(sa.recall_at5)} m3_mrr=${f(sa.mrr)} m3_follow_up=${f(sa.ability.follow_up ?? 0)} ` +
      `m3_temporal=${f(sa.ability.temporal ?? 0)} m3_abstain=${f(sa.ability.unanswerable ?? 0)} ` +
      `m3_injected_tokens=${sa.injected_tokens} m3_injected_tokens_p95=${sa.injected_tokens_p95} m3_recall_model_calls=0 cases=${cases.length}`,
  );
  console.log(
    `MEMEVAL m3_before recall_at5=${f(sb.recall_at5)} mrr=${f(sb.mrr)} follow_up=${f(sb.ability.follow_up ?? 0)} temporal=${f(sb.ability.temporal ?? 0)}`,
  );
  for (const ability of Object.keys(sb.ability).sort()) {
    console.log(`MEMEVAL m3 ability=${ability} before=${f(sb.ability[ability]!)} after=${f(sa.ability[ability] ?? 0)}`);
  }

  assert.ok((sa.ability.follow_up ?? 0) > (sb.ability.follow_up ?? 0), "follow-up recall@5 must rise above the C2 path");
  assert.ok((sa.ability.temporal ?? 0) > (sb.ability.temporal ?? 0), "temporal recall@5 must rise above the C2 path");
  for (const [ability, v] of Object.entries(sb.ability)) {
    assert.ok((sa.ability[ability] ?? 0) >= v - 0.02, `${ability} dropped: ${f(v)} -> ${f(sa.ability[ability] ?? 0)}`);
  }
  assert.ok(sa.mrr >= sb.mrr - 0.02, `MRR dropped: ${f(sb.mrr)} -> ${f(sa.mrr)}`);
  assert.ok(sa.injected_tokens_p95 <= 3000, `injected tokens p95 ${sa.injected_tokens_p95} > 3000`);
});

// ---- the turn: expansion from the previous user text, 0 model calls for recall --------------------------------

const CATALOG: CatalogModel[] = [
  {
    id: "claude-m3",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools"],
  },
];
const PROFILE: AgentProfile = {
  persona: "You are a concise assistant.",
  role: "worker",
  model: "claude-m3",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
};

test("runTurn: a follow-up sends [raw, previous head + prompt] to memory.recall; one model call per turn; hits shown with since/sure", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-m3-loop-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord", "m3-launch"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "m3-launch", version: "0.0.0" });

  const recalls: Array<Record<string, unknown>> = [];
  // memory.recall goes over the agent bus to aux (auxBus.onRequest), like sprint4.test.ts step 4
  auxBus.onRequest((method, params) => {
    if (method === "memory.recall") {
      recalls.push(params);
      return {
        hits: [
          { ref: "it-9", text: "WireGuard gw-fra MTU 1420, listen port 51820", provider: "builtin", source: "item", valid_from: "2026-11-30T10:00:00.000Z", confidence: 0.8, importance: 0.5 },
          { ref: "cap-1", text: "Day summary: set up the Frankfurt gateway", provider: "builtin", source: "capsule", valid_from: "2026-11-29T08:50:00.000Z", importance: 0.5 },
        ],
      };
    }
    throw Object.assign(new Error(`unexpected ${method}`), { code: "E_NOT_FOUND" });
  });
  const runtime = new AgentRuntime({
    agentId: "overlord",
    workspace: join(dir, "ws"),
    home: mkdtempSync(join(dir, "home-")),
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: PROFILE,
    catalog: CATALOG,
    retryBackoffsMs: [10, 20],
  });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const prompts = ["Check the WireGuard VPN gateway in Frankfurt.", "What MTU and listen port are configured?"];
  const results: unknown[] = [];
  for (let i = 0; i < prompts.length; i++) {
    fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Done."],
      usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      delayMs: 0,
    });
    results.push(await auxBus.call("turn.run", { session_id: "m3-s1", turn_id: `m3-t-${i + 1}`, text: prompts[i] }));
  }

  assert.equal(fake.upstreamRequests.length, 2, `recall must not call a model: one model request per turn; turns: ${JSON.stringify(results)}`);
  assert.equal(recalls.length, 2);
  assert.equal(recalls[0]!.query, prompts[0]);
  assert.deepEqual(recalls[0]!.sources, ["item", "capsule"]);
  assert.equal(recalls[1]!.query, prompts[1]);
  const qs = recalls[1]!.queries as string[];
  assert.equal(qs.length, 2);
  assert.equal(qs[0], prompts[1]);
  assert.match(qs[1]!, /WireGuard VPN gateway in Frankfurt/);
  assert.match(qs[1]!, /MTU and listen port/);

  const body = fake.upstreamRequests[1]!.body;
  assert.ok(body.includes("(memory it-9, since 2026-11-30, sure 0.8)"), "recall line shows since and sure");
  assert.ok(body.includes("(past episode cap-1, since 2026-11-29, sure 0.5)"), "capsule line is a past episode");
});

// When memory.recall returns no hits, the turn injects nothing and makes only one model call.
const CATALOG_abstain: CatalogModel[] = [{ ...CATALOG[0]!, id: "claude-d4" }];

const PROFILE_abstain: AgentProfile = { ...PROFILE, model: "claude-d4" };

test("runTurn: when memory.recall returns no hits, the turn injects nothing and makes only one model call", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-d4-loop-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord", "d4-launch"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE_abstain, catalog: CATALOG_abstain }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "d4-launch", version: "0.0.0" });

  auxBus.onRequest((method) => {
    if (method === "memory.recall") {
      return { hits: [] };
    }
    throw Object.assign(new Error(`unexpected ${method}`), { code: "E_NOT_FOUND" });
  });

  const runtime = new AgentRuntime({
    agentId: "overlord",
    workspace: join(dir, "ws"),
    home: mkdtempSync(join(dir, "home-")),
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: PROFILE_abstain,
    catalog: CATALOG_abstain,
    retryBackoffsMs: [10, 20],
  });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });

  fake.enqueueStep({
    type: "anthropic_text",
    chunks: ["I don't have that stored."],
    usage: { input_tokens: 100, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    delayMs: 0,
  });

  await auxBus.call("turn.run", {
    session_id: "d4-s1",
    turn_id: "d4-t-1",
    text: "What is the Wi-Fi password for the Tokyo office?",
  });

  assert.equal(fake.upstreamRequests.length, 1);
  const body = fake.upstreamRequests[0]!.body;
  assert.equal(body.includes("(memory "), false);
  assert.equal(body.includes("(past episode "), false);
});

// The turn's recall rules (no model) turn "what was true on
// <date>" into as_of on memory.recall: "on <date>", "back on <date>", "as of <date>", "what was ... in <month>", "back in
// <month>". Episode questions (what happened / what did we decide / what was audited) keep date_hint only. End to end: the
// plan's params through the builtin provider find the value that was true then.
// 2026-12-10T08:00Z, a Thursday.
const NOW_m8 = Date.parse("2026-12-10T08:00:00.000Z");

test("D1 extractAsOf: on / back on / as of a date, what was ... in a month, back in a month", () => {
  const cases: Array<[string, string | null]> = [
    ["What was the owner timezone on 5 Dec?", "2026-12-05"],
    ["Which host did we use back on December 2nd?", "2026-12-02"],
    ["As of 2026-11-30, what was the plan?", "2026-11-30"],
    ["what was the standup time on the 4th of November", "2026-11-04"],
    ["What was the owner timezone on Monday?", "2026-12-07"],
    ["What was my timezone in November?", "2026-11-30"],
    ["Where did the build run back in March?", "2026-03-31"],
    ["what was the price on 12/01/2026", "2026-12-01"],
    // no year and later than today: the last one before today
    ["What was the owner timezone on 15 Dec?", "2025-12-15"],
    // never after today
    ["What will the timezone be on 5 Dec 2030?", "2026-12-10"],
    // not a "what was true" question
    ["What is the owner timezone?", null],
    ["Turn on the light in the hall", null],
    ["What was in the email?", null],
    ["What happened on Tuesday?", null],
    ["What did we decide on 5 Dec?", null],
    ["What was audited on 2026-11-13?", null],
  ];
  for (const [ask, want] of cases) assert.equal(extractAsOf(ask, NOW_m8), want, ask);
});

test("D1 planRecall / recallParams carry as_of; a plain prompt sends none", () => {
  const plan = planRecall("What was the owner timezone on 5 Dec?", { now: NOW_m8 });
  assert.equal(plan.as_of, "2026-12-05");
  const p = recallParams(plan, { k: 5, max_tokens: 3000 });
  assert.equal(p.as_of, "2026-12-05");
  assert.equal(p.query, "What was the owner timezone on 5 Dec?");
  const plain = recallParams(planRecall("What is the owner timezone?", { now: NOW_m8 }), { k: 5 });
  assert.equal("as_of" in plain, false);
});

test("D1 end to end: the plan's params through the builtin provider give the value true on that day, and today's without a date", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const clock = { now: Date.parse("2026-12-02T10:00:00.000Z") };
  const say = async (text: string) => {
    const src = ledger.userMsg(text);
    return remember(db, { text, agent_id: "overlord", session_id: "s1", source_event_ids: [src.event_id], subject: "owner", kind: "timezone" }, { append: ledger.append, now: () => clock.now });
  };
  const paris = await say("The owner timezone is Europe/Paris (UTC+1).");
  clock.now = Date.parse("2026-12-09T10:00:00.000Z");
  const bangkok = await say("The owner timezone is Asia/Bangkok (UTC+7) now.");
  const registry = new ProviderRegistry();
  registry.register(new BuiltinProvider({ db, append: async () => [], now: () => NOW_m8 }));

  const ask = async (prompt: string) => {
    const p = recallParams(planRecall(prompt, { now: NOW_m8 }), { k: 5, max_tokens: 3000 });
    const hits = await registry.recall(
      {
        text: String(p.query),
        sources: p.sources as Array<"item" | "capsule">,
        max_capsules: p.max_capsules as number,
        ...(p.date_hint ? { date_hint: p.date_hint as { from: string; to: string } } : {}),
        ...(typeof p.as_of === "string" ? { as_of: p.as_of } : {}),
        k: 5,
        max_tokens: 3000,
        now: NOW_m8,
      },
      { agent_id: "overlord" },
    );
    return hits.map((h) => h.ref);
  };
  assert.deepEqual(await ask("What was the owner timezone on 5 Dec?"), [paris.item_id]);
  assert.deepEqual(await ask("What was the owner timezone back in November?"), []);
  assert.deepEqual(await ask("What is the owner timezone?"), [bangkok.item_id]);
});

// Recall runs on the owner's own words (turn.run recall_text),
// never on the wrapped chat prompt; it starts beside the user_msg ledger write and is limited to 800 ms.
// Harness copied from turn_timing_r200.test.ts / recall_abstain.test.ts.
// read through the namespace so each test fails on its own while the exports do not exist
const rq = recallQuery as unknown as {
  RECALL_LIMIT_MS?: number;
  recallTextOf?: (p: { text: string; recall_text?: unknown }) => string;
};

const CATALOG_r200: CatalogModel[] = [{ ...CATALOG[0]!, id: "claude-recall-r200" }];

const PROFILE_r200: AgentProfile = { ...PROFILE, model: "claude-recall-r200", learning: { review: false, curator: false } };

const MARKER = "WRAPPER_RULES_R200";
/** The chat's shape: about 5k characters of rules around the owner's words. */
const wrapped = (words: string): string => `${MARKER}\n${"Always answer in plain words and follow the page rules. ".repeat(90)}\nOwner: ${words}`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref());

interface Result {
  stop_reason?: string;
  timing?: { pre_ms?: number; recall_ms?: number };
}

async function setup(t: TestContext, opts: { recallMs?: number; onRecall?: () => void } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "trellis-recall-text-r200-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord", "recall-launch"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE_r200, catalog: CATALOG_r200 }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "recall-launch", version: "0.0.0" });

  const recalls: Array<Record<string, unknown>> = [];
  auxBus.onRequest(async (method, params) => {
    if (method === "memory.recall") {
      recalls.push(params);
      opts.onRecall?.();
      if (opts.recallMs) await sleep(opts.recallMs);
      return { hits: [] };
    }
    throw Object.assign(new Error(`unexpected ${method}`), { code: "E_NOT_FOUND" });
  });

  const runtime = new AgentRuntime({
    agentId: "overlord",
    workspace: join(dir, "ws"),
    home: mkdtempSync(join(dir, "home-")),
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: PROFILE_r200,
    catalog: CATALOG_r200,
    retryBackoffsMs: [10, 20],
  });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let turns = 0;
  const modelAt: number[] = [];
  const run = async (params: { text: string; recall_text?: string }, session_id = "s-recall-r200"): Promise<Result> => {
    turns += 1;
    fake.enqueueStep(() => {
      modelAt.push(performance.now());
      return { type: "anthropic_text", chunks: ["Done."], usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, delayMs: 0 };
    });
    return (await auxBus.call("turn.run", { session_id, turn_id: `t-recall-${turns}`, ...params })) as Result;
  };
  const recallNotices = () =>
    fake.ledgerEvents.filter((e) => e.kind === "guard_notice" && String((e.payload as { detail?: unknown }).detail).includes("memory.recall unavailable"));

  return { fake, core, recalls, run, modelAt, recallNotices };
}

test("R200 F3: recall_query exports RECALL_LIMIT_MS = 800", () => {
  assert.equal(rq.RECALL_LIMIT_MS, 800);
});

test("R200 F3: recallTextOf is the trimmed recall_text when it is a non-blank string, else text", () => {
  assert.equal(typeof rq.recallTextOf, "function", "recallTextOf is exported");
  const of = rq.recallTextOf!;
  assert.equal(of({ text: "full prompt", recall_text: "  owner words \n" }), "owner words");
  assert.equal(of({ text: "full prompt", recall_text: "OK" }), "OK");
  assert.equal(of({ text: "full prompt" }), "full prompt");
  assert.equal(of({ text: "full prompt", recall_text: "" }), "full prompt");
  assert.equal(of({ text: "full prompt", recall_text: "   " }), "full prompt");
  assert.equal(of({ text: "full prompt", recall_text: 42 }), "full prompt");
  assert.equal(of({ text: "full prompt", recall_text: null }), "full prompt");
});

test("R200 F3: 'OK' as recall_text with a 5k wrapped prompt: memory.recall is never called", async (t) => {
  const h = await setup(t);
  const text = wrapped("OK");
  assert.ok(text.length > 4500, `wrapped prompt is ${text.length} chars`);
  const res = await h.run({ text, recall_text: "OK" });
  assert.equal(res.stop_reason, "end");
  assert.equal(h.fake.upstreamRequests.length, 1, "the model was called");
  assert.equal(h.recalls.length, 0, "a trivial owner message needs no recall");
});

test("R200 F3: recall searches the owner's words only; model and ledger keep the full text", async (t) => {
  const h = await setup(t);
  const words = "What is the Wi-Fi password for the Tokyo office?";
  const res = await h.run({ text: wrapped(words), recall_text: words });
  assert.equal(res.stop_reason, "end");
  assert.equal(h.recalls.length, 1);
  assert.equal(h.recalls[0]!.query, words);
  assert.equal(JSON.stringify(h.recalls[0]).includes(MARKER), false, "no wrapper text in the recall params");
  assert.ok(h.fake.upstreamRequests[0]!.body.includes(MARKER), "the model gets the full prompt");
  const user = h.fake.ledgerEvents.find((e) => e.kind === "user_msg");
  assert.ok(JSON.stringify(user?.payload).includes(MARKER), "the ledger keeps the full prompt");
});

test("R200 F3: a follow-up is expanded with the previous owner words, not the previous wrapped prompt", async (t) => {
  const h = await setup(t);
  const first = "please restart the staging web server";
  const second = "do it again please";
  await h.run({ text: wrapped(first), recall_text: first });
  await h.run({ text: wrapped(second), recall_text: second });
  assert.equal(h.recalls.length, 2);
  assert.equal(h.recalls[1]!.query, second);
  assert.deepEqual(h.recalls[1]!.queries, [second, `${first} ${second}`]);
});

test("R200 F3: without recall_text the query is the full text", async (t) => {
  const h = await setup(t);
  const text = "What is the Wi-Fi password for the Tokyo office?";
  await h.run({ text });
  assert.equal(h.recalls.length, 1);
  assert.equal(h.recalls[0]!.query, text);
});

test("R200 F3: a 2 s memory.recall is cut at about 800 ms and the turn goes on", async (t) => {
  const h = await setup(t, { recallMs: 2000 });
  const words = "What is the Wi-Fi password for the Tokyo office?";
  const t0 = performance.now();
  const res = await h.run({ text: wrapped(words), recall_text: words });
  assert.equal(res.stop_reason, "end");
  assert.equal(h.fake.upstreamRequests.length, 1, "the model was called");
  const before = Math.round(h.modelAt[0]! - t0);
  const recallMs = res.timing?.recall_ms ?? -1;
  t.diagnostic(`model called after ${before} ms, recall_ms ${recallMs}`);
  assert.ok(before < 1700, `the model call waited ${before} ms for a 2 s recall (limit 800 ms)`);
  assert.ok(recallMs >= 700 && recallMs <= 1500, `recall_ms ${recallMs} (limit 800 ms)`);
  assert.equal(h.recallNotices().length, 1, "one guard_notice says memory.recall unavailable");
});

test("R200 F3: the 'memory.recall unavailable' notice is written once per session", async (t) => {
  const h = await setup(t, { recallMs: 2000 });
  const words = "What is the Wi-Fi password for the Tokyo office?";
  await h.run({ text: words });
  await h.run({ text: words });
  assert.equal(h.recalls.length, 2);
  assert.equal(h.recallNotices().length, 1);
});

test("R200 F3: recall is requested while the user_msg ledger write is still running", async (t) => {
  let seen!: () => void;
  const recallSeen = new Promise<void>((r) => (seen = r));
  let userMsgWritten = false;
  let requestedBeforeWrite: boolean | undefined;
  const h = await setup(t, {
    onRecall: () => {
      requestedBeforeWrite ??= !userMsgWritten;
      seen();
    },
  });
  const append = h.core.ledgerAppend.bind(h.core);
  h.core.ledgerAppend = (async (events: Parameters<typeof append>[0]) => {
    if (events[0]?.kind !== "user_msg") return append(events);
    // held until recall is asked for, at most 1.5 s
    await Promise.race([recallSeen, sleep(1500)]);
    const r = await append(events);
    userMsgWritten = true;
    return r;
  }) as typeof h.core.ledgerAppend;
  const res = await h.run({ text: "What is the Wi-Fi password for the Tokyo office?" });
  assert.equal(res.stop_reason, "end");
  assert.equal(requestedBeforeWrite, true, "memory.recall was only asked after the user_msg write had finished");
});

test("R200 F3: with a slow ledger the recall notice still comes after the user_msg", async (t) => {
  const h = await setup(t, { recallMs: 2000 });
  const append = h.core.ledgerAppend.bind(h.core);
  h.core.ledgerAppend = (async (events: Parameters<typeof append>[0]) => {
    if (events[0]?.kind === "user_msg") await sleep(1100); // longer than the recall limit
    return append(events);
  }) as typeof h.core.ledgerAppend;
  const res = await h.run({ text: "What is the Wi-Fi password for the Tokyo office?" });
  assert.equal(res.stop_reason, "end");
  const notices = h.recallNotices();
  assert.equal(notices.length, 1);
  const user = h.fake.ledgerEvents.find((e) => e.kind === "user_msg");
  assert.ok(user && user.seq < notices[0]!.seq, "user_msg is in the ledger before the guard_notice");
});
