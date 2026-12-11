// R200 F4 (docs/ux/v112/r200-chat-speed.md section 3, card F4): session.warm runs getOrCreateSession
// (rebuilding from the ledger) without a turn so the first message skips the rebuild.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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

  const runtime = new AgentRuntime({
    agentId: "overlord-assist",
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

  return {
    fake,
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
