// R200 F4 (docs/ux/v112/r200-chat-speed.md section 3, card F4): session.warm runs getOrCreateSession
// (rebuilding from the ledger) without a turn so the first message skips the rebuild.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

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
