// session.warm runs getOrCreateSession
// (rebuilding from the ledger) without a turn so the first message skips the rebuild.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream, RPC_UNHANDLED } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";
import { createAgentFiles } from "@trellis/skills";
import { BuiltinProvider, ProviderRegistry, openNodeDb } from "../../memory/src/index.ts";
import { loadEvalCases, loadFixtureEvents, loadFloors, projectFixture } from "../../memory/src/eval.ts";
import type { BgJob, JobEnv } from "./background/jobs.ts";
import { BackgroundRuntime, type BgPeer } from "./background/runtime.ts";
import { resolveBackgroundProfile } from "./profile.ts";
import type { PaneToolHost, PaneView } from "../../tools/src/pane.ts";

const CATALOG: CatalogModel[] = [
  {
    id: "claude-warm-r200",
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
  model: "claude-warm-r200",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
  learning: { review: false, curator: false },
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref());

async function setup(t: TestContext, opts: { sessionReadDelayMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "trellis-session-warm-r200-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();

  let sessionReads = 0;
  const origLedgerRead = core.ledgerRead.bind(core);
  core.ledgerRead = (async (p) => {
    if (p?.filter?.session_id) {
      sessionReads += 1;
      if (opts.sessionReadDelayMs) await sleep(opts.sessionReadDelayMs);
    }
    return origLedgerRead(p);
  }) as typeof core.ledgerRead;

  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord-assist", "warm-launch"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord-assist", launch_id: "warm-launch", version: "0.0.0" });

  let recalls = 0;
  auxBus.onRequest(async (method) => {
    if (method === "memory.recall") {
      recalls += 1;
      return { hits: [] };
    }
    throw Object.assign(new Error(`unexpected ${method}`), { code: "E_NOT_FOUND" });
  });

  const workspace = join(dir, "ws");
  mkdirSync(workspace, { recursive: true });
  const runtime = new AgentRuntime({
    agentId: "overlord-assist",
    workspace,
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

  return {
    fake,
    core,
    workspace,
    auxBus,
    runtime,
    getSessionReads: () => sessionReads,
    getRecalls: () => recalls,
    enqueueDone: () =>
      fake.enqueueStep({
        type: "anthropic_text",
        chunks: ['{"say":"OK","patch":null}'],
        usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        delayMs: 0,
      }),
  };
}

test("R200 F4: session.warm rebuilds the session without running a turn, recall, or ledger write", async (t) => {
  const s = await setup(t);
  const ledgerBefore = s.fake.ledgerEvents.length;

  const res = (await s.auxBus.call("session.warm", { session_id: "s-warm-only" })) as { ok?: boolean };
  assert.equal(res.ok, true);
  assert.equal(s.getSessionReads(), 1, "getOrCreateSession read the ledger for the session");
  assert.equal(s.getRecalls(), 0, "session.warm does not run memory.recall");
  assert.equal(s.fake.ledgerEvents.length, ledgerBefore, "session.warm writes no ledger events");
  assert.equal(s.fake.upstreamRequests.length, 0, "session.warm makes no model call");

  // Calling session.warm again for the same session reuses the cached session.
  const res2 = (await s.auxBus.call("session.warm", { session_id: "s-warm-only" })) as { ok?: boolean };
  assert.equal(res2.ok, true);
  assert.equal(s.getSessionReads(), 1, "second session.warm skips ledger rebuild");
});

test("R200 F4: after session.warm, turn.run skips the ledger rebuild and reports ~0 ms session_ms", async (t) => {
  const s = await setup(t, { sessionReadDelayMs: 250 });

  // Cold session: first turn pays the 250 ms rebuild cost.
  s.enqueueDone();
  const cold = (await s.auxBus.call("turn.run", {
    session_id: "s-cold",
    turn_id: "t-cold-1",
    text: "OK",
  })) as { stop_reason?: string; timing?: { session_ms?: number; pre_ms?: number; total_ms?: number } };
  assert.equal(cold.stop_reason, "end");
  assert.ok((cold.timing?.session_ms ?? -1) >= 200, `cold session_ms=${cold.timing?.session_ms}, expected >= 200`);

  // Warmed session: warm first, then turn.run skips rebuild (~0 ms session_ms).
  const readsBeforeWarm = s.getSessionReads();
  const warmRes = (await s.auxBus.call("session.warm", { session_id: "s-warmed" })) as { ok?: boolean };
  assert.equal(warmRes.ok, true);
  assert.equal(s.getSessionReads(), readsBeforeWarm + 1);

  s.enqueueDone();
  const warmed = (await s.auxBus.call("turn.run", {
    session_id: "s-warmed",
    turn_id: "t-warmed-1",
    text: "OK",
  })) as { stop_reason?: string; timing?: { session_ms?: number; pre_ms?: number; total_ms?: number } };
  assert.equal(warmed.stop_reason, "end");
  assert.equal(s.getSessionReads(), readsBeforeWarm + 1, "turn.run did not re-read the ledger after warm");
  assert.ok((warmed.timing?.session_ms ?? 999) <= 20, `warmed session_ms=${warmed.timing?.session_ms}, expected <= 20`);
});

test("R200 F4: concurrent session.warm and turn.run share a single rebuild", async (t) => {
  const s = await setup(t, { sessionReadDelayMs: 150 });
  s.enqueueDone();

  const warmP = s.auxBus.call("session.warm", { session_id: "s-race" }) as Promise<{ ok?: boolean }>;
  const turnP = s.auxBus.call("turn.run", {
    session_id: "s-race",
    turn_id: "t-race-1",
    text: "OK",
  }) as Promise<{ stop_reason?: string }>;

  const [warmRes, turnRes] = await Promise.all([warmP, turnP]);
  assert.equal(warmRes.ok, true);
  assert.equal(turnRes.stop_reason, "end");
  assert.equal(s.getSessionReads(), 1, "concurrent warm + turn.run rebuilt the session only once");
});

test("R200 F4: session.warm requires a non-empty session_id", async (t) => {
  const s = await setup(t);
  await assert.rejects(
    s.auxBus.call("session.warm", {}),
    (err: { code?: string; message?: string }) => err.code === "E_BAD_REQUEST" || /session_id/i.test(String(err.message)),
  );
});

test("R205-E: 4-step mission run measurement before vs after warm + brief-once + rollover", async (t) => {
  const s = await setup(t, { sessionReadDelayMs: 200 });

  const seedSession = async (sessionId: string) => {
    const events: Array<{
      kind: string;
      agent_id: string;
      session_id: string;
      turn_id: string;
      sensitivity: string;
      payload: Record<string, unknown>;
    }> = [];
    for (let i = 1; i <= 10; i++) {
      const turnId = `${sessionId}-seed-${i}`;
      const uText = `Prior mission turn ${i} user request: `.padEnd(400, "u");
      const aText = `Prior mission turn ${i} assistant reply: `.padEnd(400, "a");
      events.push(
        {
          kind: "user_msg",
          agent_id: "overlord-assist",
          session_id: sessionId,
          turn_id: turnId,
          sensitivity: "internal",
          payload: { content: [{ type: "text", text: uText }], model: "claude-warm-r200" },
        },
        {
          kind: "assistant_msg",
          agent_id: "overlord-assist",
          session_id: sessionId,
          turn_id: turnId,
          sensitivity: "internal",
          payload: { content: [{ type: "text", text: aText }], model: "claude-warm-r200" },
        },
      );
    }
    await s.core.ledgerAppend(events);
  };

  await seedSession("mission:m-before");
  await seedSession("mission:m-after");

  const FULL_BRIEF = [
    "Mission brief: Inspect workspace files and summarize findings.",
    "Mode: Supervisor. App: Workspace Inspector (pane pane-m1).",
    "Steps:",
    "1. Inspect workspace root. Done when: directory entries observed.",
    "2. Verify config layout. Done when: directory entries observed.",
    "3. Check package structure. Done when: directory entries observed.",
    "4. Confirm final directory state. Done when: directory entries observed.",
    `Fixed mission rules: ${"Stay focused on the assigned step, use tools accurately, avoid side edits, and report clear status. ".repeat(16)}`,
  ].join("\n");

  const compactStep = (n: number) => `Plan (step ${n} of 4): Do ONLY this step now: Step ${n}. Done when: directory entries observed.`;

  const runStep = async (sessionId: string, turnId: string, stepNum: number, text: string) => {
    s.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: `tc-${turnId}`, name: "list_dir", input: { path: s.workspace } }],
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      delayMs: 0,
    });
    s.fake.enqueueStep({
      type: "anthropic_text",
      chunks: [`Step ${stepNum} done`],
      usage: { input_tokens: 120, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      delayMs: 0,
    });

    const t0 = performance.now();
    let firstToolMs = -1;
    const toolWait = s.auxBus
      .waitForNotification(
        (n) => n.method === "event" && n.params.type === "tool_execution_start" && n.params.turn_id === turnId,
        10_000,
      )
      .then(() => {
        firstToolMs = performance.now() - t0;
      });

    const res = (await s.auxBus.call("turn.run", {
      session_id: sessionId,
      turn_id: turnId,
      text,
    })) as { stop_reason?: string; timing?: { session_ms?: number; pre_ms?: number; total_ms?: number } };
    await toolWait;
    assert.equal(res.stop_reason, "end");

    const usageEv = s.auxBus.notifications.find(
      (n) => n.method === "event" && n.params.type === "context_usage" && n.params.turn_id === turnId,
    );
    assert.ok(usageEv, `missing context_usage event for ${turnId}`);
    const usedTokens = Number((usageEv.params.data as { used: number }).used);

    return {
      firstToolMs: Math.round(firstToolMs * 100) / 100,
      sessionMs: res.timing?.session_ms ?? -1,
      usedTokens,
    };
  };

  // BEFORE: no session.warm, full brief repeated on all 4 steps of mission:m-before.
  const beforeSteps: Array<{ firstToolMs: number; sessionMs: number; usedTokens: number }> = [];
  for (let n = 1; n <= 4; n++) {
    beforeSteps.push(await runStep("mission:m-before", `t-before-${n}`, n, `${FULL_BRIEF}\n\n${compactStep(n)}`));
  }

  // AFTER: warm on arrival, brief-once on step 1, compact steps 2-4, rollover to :2 after step 2.
  const warmRes = (await s.auxBus.call("session.warm", { session_id: "mission:m-after" })) as { ok?: boolean };
  assert.equal(warmRes.ok, true);

  const afterSteps: Array<{ firstToolMs: number; sessionMs: number; usedTokens: number }> = [];
  afterSteps.push(await runStep("mission:m-after", "t-after-1", 1, `${FULL_BRIEF}\n\n${compactStep(1)}`));
  afterSteps.push(await runStep("mission:m-after", "t-after-2", 2, compactStep(2)));

  // Simulated rollover after step 2 when ratio > 0.6 -> new segment mission:m-after:2 seeded with brief + 2-line digest.
  const rolloverDigest = "Previous results:\n- step 1 confirmed: workspace root listed\n- step 2 confirmed: config layout verified";
  afterSteps.push(
    await runStep("mission:m-after:2", "t-after-3", 3, `${FULL_BRIEF}\n\n${rolloverDigest}\n\n${compactStep(3)}`),
  );
  afterSteps.push(await runStep("mission:m-after:2", "t-after-4", 4, compactStep(4)));

  const beforeStep1FirstToolMs = beforeSteps[0]!.firstToolMs;
  const afterStep1FirstToolMs = afterSteps[0]!.firstToolMs;
  const beforeTotalTokens = beforeSteps.reduce((acc, x) => acc + x.usedTokens, 0);
  const afterTotalTokens = afterSteps.reduce((acc, x) => acc + x.usedTokens, 0);

  console.log(
    "R205E_MEASURE",
    JSON.stringify({
      beforeStep1FirstToolMs,
      afterStep1FirstToolMs,
      beforeStep1SessionMs: beforeSteps[0]!.sessionMs,
      afterStep1SessionMs: afterSteps[0]!.sessionMs,
      beforeStepTokens: beforeSteps.map((x) => x.usedTokens),
      afterStepTokens: afterSteps.map((x) => x.usedTokens),
      beforeTotalTokens,
      afterTotalTokens,
    }),
  );

  assert.ok(
    afterStep1FirstToolMs < beforeStep1FirstToolMs,
    `expected afterStep1FirstToolMs (${afterStep1FirstToolMs}) < beforeStep1FirstToolMs (${beforeStep1FirstToolMs})`,
  );
  assert.ok(afterSteps[0]!.sessionMs <= 20, `after step 1 session_ms=${afterSteps[0]!.sessionMs}, expected <= 20`);
  assert.ok(
    afterTotalTokens < beforeTotalTokens,
    `expected afterTotalTokens (${afterTotalTokens}) < beforeTotalTokens (${beforeTotalTokens})`,
  );
  assert.ok(
    afterSteps[2]!.usedTokens < beforeSteps[2]!.usedTokens,
    `expected step 3 after rollover (${afterSteps[2]!.usedTokens}) < step 3 before (${beforeSteps[2]!.usedTokens})`,
  );
});

// Reply-time and CPU benchmark (docs/78-v110-design.md section 6.6).
// Runs 30 scripted turns through the real AgentRuntime with a stub model (fixed answer, 0 ms),
// real recall over the baseline fixture node.db, and a fake bus.
const CATALOG_bench: CatalogModel[] = [{ ...CATALOG[0]!, id: "claude-bench" }];

const { learning: _learning, ...PROFILE_NO_LEARNING } = PROFILE;
const PROFILE_bench: AgentProfile = { ...PROFILE_NO_LEARNING, model: "claude-bench" };

// Unit-test ceiling = UNIT_SLACK x the strict floors.json ceiling (see the gate at the end of the test).
const UNIT_SLACK = 3;

type Metrics = { reply_pre_p50: number; reply_pre_p95: number; reply_total_p95: number; turn_cpu_ms: number };

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx]!;
}

test("reply_bench: 30 scripted turns print MEMEVAL reply_pre/total/cpu and stay under ceilings", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-reply-bench-"));
  const workspace = join(dir, "ws");
  const dbPath = join(dir, "node.db");

  const db = openNodeDb(dbPath, { vectors: false });
  const events = await loadFixtureEvents();
  await projectFixture(db, events);

  const cases = (await loadEvalCases()).slice(0, 30);
  assert.equal(cases.length, 30);

  const registry = new ProviderRegistry();
  registry.register(
    new BuiltinProvider({
      db,
      append: async () => [],
      now: () => Date.parse("2026-11-22T12:00:00.000Z"),
    }),
  );

  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-ant-bench" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([
    fake.attachBus("overlord", "bench-launch"),
    connectBus(fake.coreEndpoint),
  ]);
  auxBus.onHello(() => ({ profile: PROFILE_bench, catalog: CATALOG_bench }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "bench-launch", version: "0.0.0" });

  fake.setRpcHandler(async (method, params) => {
    if (method === "memory.recall") {
      const p = (params ?? {}) as { query?: string; k?: number; max_tokens?: number; session_id?: string };
      const hits = await registry.recall(
        {
          text: String(p.query ?? ""),
          k: p.k ?? 5,
          max_tokens: p.max_tokens ?? 3000,
        },
        { agent_id: "overlord", ...(p.session_id ? { session_id: p.session_id } : {}) },
      );
      return {
        hits: hits.map((h) => ({
          ref: h.ref,
          text: h.text,
          provider: h.provider,
          score: h.score,
          scope: h.scope,
          sensitivity: h.sensitivity,
          valid_from: h.valid_from,
          source_event_ids: h.source_event_ids,
        })),
      };
    }
    return RPC_UNHANDLED;
  });

  const runtime = new AgentRuntime({
    agentId: "overlord",
    workspace,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: PROFILE_bench,
    catalog: CATALOG_bench,
    retryBackoffsMs: [10, 20],
  });

  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // One measured round of 30 turns. The round tag keeps session and turn ids unique across rounds.
  async function measure(round: number, onTurn?: { before: () => void; after: () => void }): Promise<Metrics> {
    const preMs: number[] = [];
    const totalMs: number[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
      if (line.includes('"msg":"turn timing"')) {
        try {
          const parsed = JSON.parse(line) as { pre_ms?: number; total_ms?: number };
          if (typeof parsed.pre_ms === "number") preMs.push(parsed.pre_ms);
          if (typeof parsed.total_ms === "number") totalMs.push(parsed.total_ms);
        } catch {
          // ignore non-json
        }
      } else {
        origError(...args);
      }
    };

    const cpuStart = process.cpuUsage();
    try {
      for (let i = 0; i < cases.length; i++) {
        const c = cases[i]!;
        fake.enqueueStep({
          type: "anthropic_text",
          chunks: ["Done."],
          usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          delayMs: 0,
        });
        onTurn?.before();
        try {
          await auxBus.call("turn.run", {
            session_id: `bench-r${round}-s-${Math.floor(i / 5)}`,
            turn_id: `bench-r${round}-t-${i + 1}`,
            text: c.ask,
          });
        } finally {
          onTurn?.after();
        }
      }
    } finally {
      console.error = origError;
    }
    const cpuDelta = process.cpuUsage(cpuStart);

    assert.equal(preMs.length, 30, "expected 30 turn timing records");
    assert.equal(totalMs.length, 30, "expected 30 total timing records");

    const sortedPre = [...preMs].sort((a, b) => a - b);
    const sortedTotal = [...totalMs].sort((a, b) => a - b);
    return {
      reply_pre_p50: percentile(sortedPre, 0.5),
      reply_pre_p95: percentile(sortedPre, 0.95),
      reply_total_p95: percentile(sortedTotal, 0.95),
      turn_cpu_ms: (cpuDelta.user + cpuDelta.system) / 1000 / cases.length,
    };
  }

  const first = await measure(1);
  // The report reads this line; it is always the first round's honest measurement.
  console.log(
    `MEMEVAL reply_pre_p50=${first.reply_pre_p50.toFixed(1)} reply_pre_p95=${first.reply_pre_p95.toFixed(1)} reply_total_p95=${first.reply_total_p95.toFixed(1)} turn_cpu_ms=${first.turn_cpu_ms.toFixed(2)}`,
  );

  // floors.json holds the strict ceilings (baseline + max(5%, 20 ms)); they are judged by the report,
  // not here. On a shared test machine a p95 over 30 turns is the second-slowest turn, so one scheduler
  // stall moves it past the strict ceiling (seen: reply_pre_p95 41 and 46 > 31 with an 11 ms
  // baseline). The unit test only catches a clear regression: UNIT_SLACK x the strict ceiling, and a
  // breach must show in a second round too (load spikes rarely hit both; a real regression does).
  const floors = await loadFloors();
  const strict = floors?.reply_bench;
  const limits: Array<readonly [keyof Metrics, number]> = [];
  for (const [k, v] of [
    ["reply_pre_p50", strict?.reply_pre_p50_ms_max],
    ["reply_pre_p95", strict?.reply_pre_p95_ms_max],
    ["reply_total_p95", strict?.reply_total_p95_ms_max],
    ["turn_cpu_ms", strict?.turn_cpu_ms_max],
  ] as const) {
    if (typeof v === "number") limits.push([k, v * UNIT_SLACK]);
  }
  const over = (m: Metrics) => limits.filter(([k, lim]) => m[k] > lim);
  let best = first;
  if (over(first).length > 0) {
    const second = await measure(2);
    console.log(
      `reply_bench: round 1 over the unit ceiling (${over(first).map(([k, lim]) => `${k}=${first[k]} > ${lim}`).join(", ")}); round 2 ` +
        `reply_pre_p50=${second.reply_pre_p50.toFixed(1)} reply_pre_p95=${second.reply_pre_p95.toFixed(1)} reply_total_p95=${second.reply_total_p95.toFixed(1)} turn_cpu_ms=${second.turn_cpu_ms.toFixed(2)}`,
    );
    best = {
      reply_pre_p50: Math.min(first.reply_pre_p50, second.reply_pre_p50),
      reply_pre_p95: Math.min(first.reply_pre_p95, second.reply_pre_p95),
      reply_total_p95: Math.min(first.reply_total_p95, second.reply_total_p95),
      turn_cpu_ms: Math.min(first.turn_cpu_ms, second.turn_cpu_ms),
    };
  }
  for (const [k, lim] of limits) {
    assert.ok(best[k] <= lim, `${k} ${best[k]} > unit ceiling ${lim} (${UNIT_SLACK}x floors.json) in two rounds: a clear regression`);
  }

  // Busy run (design 6.6): same 30 turns with 10 background jobs waiting and BackgroundRuntime running.
  // bg.stop fires at each turn_start and jobs drain to done once the turns finish.
  async function measureBusy(round: number): Promise<{ total_p95: number; doneCount: number }> {
    const bgHome = join(dir, `bg-home-${round}`);
    const bgProfile = resolveBackgroundProfile({ persona: "", role: "background", model: "claude-bench" } as AgentProfile);
    const bgFiles = createAgentFiles({ home: bgHome, append: async () => undefined, enabled: bgProfile.skills });
    const waiting: BgJob[] = Array.from({ length: 10 }, (_, i) => ({
      job_id: `busy-${round}:${i + 1}`,
      kind: "slow_curation",
      ref: `t-${i + 1}`,
      attempt: 1,
    }));
    const doneIds = new Set<string>();
    let turnActive = false;
    let notifyBg: ((method: string, params: unknown) => void) | null = null;
    let firstJobStarted!: () => void;
    const firstJobStartedP = new Promise<void>((r) => (firstJobStarted = r));
    let signaledFirst = false;

    const bgPeer: BgPeer = {
      async request<R>(method: string, params: unknown): Promise<R> {
        if (method === "bg.next") {
          if (turnActive || waiting.length === 0) {
            await new Promise((r) => setTimeout(r, 5));
            return { job: null } as R;
          }
          return { job: waiting.shift() ?? null } as R;
        }
        if (method === "bg.done") {
          const p = (params ?? {}) as { job_id?: string; status?: string };
          if (p.status === "done" && p.job_id) doneIds.add(p.job_id);
          else if (p.status === "stopped" && p.job_id) {
            // Requeue stopped job so all 10 finish after turns end.
            waiting.unshift({ job_id: p.job_id, kind: "slow_curation", ref: p.job_id, attempt: 1 });
          }
          return { ok: true } as R;
        }
        throw Object.assign(new Error(`unknown ${method}`), { code: "E_NOT_FOUND" });
      },
      onNotification(h) {
        notifyBg = h;
      },
    };

    const env: JobEnv = { bus: bgPeer, coreEndpoint: fake.coreEndpoint, catalog: CATALOG_bench, profile: bgProfile, skills: bgFiles.skills, home: bgHome, workspace: bgHome };
    const bgRt = new BackgroundRuntime({
      bus: bgPeer,
      env,
      appendUsage: async () => undefined,
      waitMs: 5,
      runners: {
        slow_curation: async (_env, ctx) => {
          if (!signaledFirst) {
            signaledFirst = true;
            firstJobStarted();
          }
          await new Promise<void>((res) => {
            if (ctx.signal.aborted) return res();
            const timer = setTimeout(res, 5);
            ctx.signal.addEventListener("abort", () => {
              clearTimeout(timer);
              res();
            }, { once: true });
          });
          return { status: "done", changes: [] };
        },
      },
    });
    const loopP = bgRt.start();
    try {
      await firstJobStartedP;
      const busyMetrics = await measure(round, {
        before: () => {
          turnActive = true;
          notifyBg?.("bg.stop", { reason: "turn_start" });
        },
        after: () => {
          turnActive = false;
        },
      });
      const deadline = Date.now() + 3000;
      while (doneIds.size < 10 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      return { total_p95: busyMetrics.reply_total_p95, doneCount: doneIds.size };
    } finally {
      await bgRt.close();
      await loopP;
    }
  }

  const busy1 = await measureBusy(3);
  console.log(`MEMEVAL reply_busy_total_p95=${busy1.total_p95.toFixed(1)} busy_jobs_done=${busy1.doneCount}`);
  assert.equal(busy1.doneCount, 10, "all 10 waiting background jobs must finish after turns end");
  const busyLimit = Math.max(first.reply_total_p95 * 1.05, first.reply_total_p95 + 20);
  let bestBusy = busy1.total_p95;
  if (bestBusy > busyLimit) {
    const busy2 = await measureBusy(4);
    bestBusy = Math.min(busy1.total_p95, busy2.total_p95);
  }
  assert.ok(
    bestBusy <= busyLimit,
    `reply_busy_total_p95 ${bestBusy.toFixed(1)} > limit ${busyLimit.toFixed(1)} (within 5% or +20 ms of quiet ${first.reply_total_p95.toFixed(1)})`,
  );
});

// AgentRuntime turn.run result and turn_end event timing tests.
const CATALOG_r200: CatalogModel[] = [{ ...CATALOG[0]!, id: "claude-timing-test" }];

const PROFILE_r200: AgentProfile = { ...PROFILE_NO_LEARNING, model: "claude-timing-test" };

interface TimingPayload {
  pre_ms?: number;
  recall_ms?: number;
  model_ms?: number[];
  tools_ms?: number;
  ledger_ms?: number;
  total_ms?: number;
}

function assertValidTiming(timing: TimingPayload | undefined, label: string): void {
  assert.ok(timing, `expected ${label} timing object`);
  assert.equal(typeof timing.pre_ms, "number", `${label}.pre_ms`);
  assert.ok((timing.pre_ms ?? -1) >= 0, `${label}.pre_ms >= 0`);
  assert.equal(typeof timing.recall_ms, "number", `${label}.recall_ms`);
  assert.ok((timing.recall_ms ?? -1) >= 0, `${label}.recall_ms >= 0`);
  assert.ok(Array.isArray(timing.model_ms), `${label}.model_ms is array`);
  assert.equal(typeof timing.model_ms[0], "number", `${label}.model_ms[0]`);
  assert.ok((timing.model_ms[0] ?? -1) >= 0, `${label}.model_ms[0] >= 0`);
  assert.equal(typeof timing.total_ms, "number", `${label}.total_ms`);
  assert.ok((timing.total_ms ?? -1) >= 0, `${label}.total_ms >= 0`);
}

test("R200 F1: turn.run returns timing and turn_end bus event includes data.timing", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-turn-timing-r200-"));
  const workspace = join(dir, "ws");

  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-ant-timing" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([
    fake.attachBus("overlord", "timing-launch"),
    connectBus(fake.coreEndpoint),
  ]);
  auxBus.onHello(() => ({ profile: PROFILE_r200, catalog: CATALOG_r200 }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "timing-launch", version: "0.0.0" });

  fake.setRpcHandler(async (method) => {
    if (method === "memory.recall") {
      return { hits: [] };
    }
    return RPC_UNHANDLED;
  });

  const runtime = new AgentRuntime({
    agentId: "overlord",
    workspace,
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

  fake.enqueueStep({
    type: "anthropic_text",
    chunks: ["Done."],
    usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    delayMs: 0,
  });

  const result = (await auxBus.call("turn.run", {
    session_id: "s-timing-r200",
    turn_id: "t-timing-r200",
    text: "Please summarize the current status of the workspace and report back.",
  })) as { timing?: TimingPayload };

  assertValidTiming(result?.timing, "turn.run result");

  const turnEnd = auxBus.notifications.find(
    (n) => n.method === "event" && n.params.turn_id === "t-timing-r200" && n.params.type === "turn_end",
  );
  assert.ok(turnEnd, "expected turn_end notification on auxBus");
  const eventData = turnEnd.params.data as { timing?: TimingPayload } | undefined;
  assertValidTiming(eventData?.timing, "turn_end event data");
});

// The learned-skills note of the owner's pane has a 300 ms limit; a pane
// list that hangs leaves the note out and the turn goes on.
test("R200 F2: a slow pane list does not hold the turn: ownerAppSkillsNote gives up after 300 ms", async (t) => {
  delete process.env.TRELLIS_SHARED_SKILLS_DIR;
  const dir = mkdtempSync(join(tmpdir(), "trellis-turn-skillsnote-r200-"));
  const workspace = join(dir, "ws");
  const home = join(dir, "home");
  const skillDir = join(home, "skills", "fly-there");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, "SKILL.md"),
    ["---", "name: fly-there", 'description: "Learned by watching the owner."', "version: 0.1.0", "learned: true", 'app_name: "app.example"', 'spoken_name: "Fly there"', "app_origins:", '  - "https://app.example"', "---", "", "# app.example: Fly there", "", "Test run: working. Checked on 2026-12-01.", "", "## Steps", "", "1. Click button \"Go\"", ""].join("\n"),
  );
  const pane: PaneView = { pane_id: "p1", app: "app.example", url: "https://app.example/map", in_canvas: "main", source: "owner_open_app", lease: { state: "agent", holder: "a" } };
  let listed = 0;
  const paneHost: PaneToolHost = {
    open: async () => {
      throw new Error("not used");
    },
    snapshot: async () => ({ text: "page", url: "https://app.example/map" }),
    act: async () => ({ ok: true, step: 1, kind: "click", summary: "did" }),
    yieldLease: async () => ({ state: "paused", holder: "a" }),
    canvasShow: async (paneId, _agentId, canvas) => ({ pane_id: paneId, canvas }),
    list: () => {
      listed += 1;
      return new Promise<PaneView[]>((r) => setTimeout(() => r([pane]), 2000));
    },
  };

  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-ant-timing" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord", "skillsnote-launch"), connectBus(fake.coreEndpoint)]);
  const profile: AgentProfile = { ...PROFILE_r200, toolsets: ["files", "pane"], learning: { review: false, curator: false } };
  auxBus.onHello(() => ({ profile, catalog: CATALOG_r200 }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "skillsnote-launch", version: "0.0.0" });
  fake.setRpcHandler(async (method) => (method === "memory.recall" ? { hits: [] } : RPC_UNHANDLED));
  const runtime = new AgentRuntime({ agentId: "overlord", workspace, home, stateDir: home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG_r200, paneHost, retryBackoffsMs: [10, 20] });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  fake.enqueueStep({ type: "anthropic_text", chunks: ["Done."], usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, delayMs: 0 });

  const result = (await auxBus.call("turn.run", { session_id: "s-skillsnote-r200", turn_id: "t-skillsnote-r200", text: "fly to Paris" })) as { stop_reason?: string; timing?: TimingPayload };
  assert.equal(result.stop_reason, "end");
  assert.ok(listed >= 1, "the pane list was asked (a learned skill exists)");
  const pre = result.timing?.pre_ms ?? -1;
  t.diagnostic(`pre_ms with a 2 s pane list: ${pre} ms`);
  assert.ok(pre >= 0 && pre < 1500, `the turn waited ${pre} ms before the model call (limit 300 ms for the learned-skills note)`);
});
