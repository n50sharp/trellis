// C6 (M3a) better recall, rules only in the turn: docs/78-v110-design.md section 1 M3 points 1-3, 6.1 and 6.9 "C6".
// Unit tests for recall_query.ts and the M3 MEMEVAL run over the C2 fixture (before = raw query, items only, the
// C2 baseline path; after = the C6 plan: [raw, expanded] queries, items + capsules, capsule cap, date boost).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { BuiltinProvider, ProviderRegistry, openNodeDb } from "../../memory/src/index.ts";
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
} from "./recall_query.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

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

// ---- M3 MEMEVAL over the C2 fixture ------------------------------------------------------------------------------

/** Extra M3 rule cases (kept here: a cases-*.json file in evalset/ would change the 50-case set eval.test.ts pins). */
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
      // before: the C2 baseline path (eval.ts runEval): the raw prompt, items only
      b.push(await registry.recall({ text: c.ask, k: 5, max_tokens: 3000, now: NOW }, { agent_id: agent }));
      // after: the C6 plan, sent the way loop.ts sends it and aux-node memory.ts passes it on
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
