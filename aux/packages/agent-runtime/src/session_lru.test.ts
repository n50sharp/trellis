// v1.2.0 M7 (R206 "reduce the overall memory requirement"): an agent runtime keeps at most 8 sessions in memory.
// The oldest idle one is evicted by the same path as a clean stop (its ledger is already saved), and its next turn
// rebuilds it from the ledger the way a process restart does. Also the 'mem' line (proc, rss_mb, heap_mb, sys_mb,
// cpu_pct, agent, sessions_in_memory, evictions).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime, MAX_SESSIONS_IN_MEMORY } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
  {
    id: "claude-lru-m7",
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
  model: "claude-lru-m7",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
  learning: { review: false, curator: false },
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref());

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "trellis-session-lru-m7-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord-assist", "lru-launch"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord-assist", launch_id: "lru-launch", version: "0.0.0" });
  auxBus.onRequest(async (method) => {
    if (method === "memory.recall") return { hits: [] };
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
    idleCapsuleMs: 0,
  });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const inMemory = (): string[] => [...(runtime as unknown as { sessions: Map<string, unknown> }).sessions.keys()];
  const enqueueDone = (delayMs = 0): void =>
    fake.enqueueStep({
      type: "anthropic_text",
      chunks: ['{"say":"OK","patch":null}'],
      usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      delayMs,
    });
  const turn = async (session: string, n: number, text: string) => {
    enqueueDone();
    const res = (await auxBus.call("turn.run", { session_id: session, turn_id: `t-${session}-${n}`, text })) as { stop_reason?: string };
    assert.equal(res.stop_reason, "end");
  };
  const warm = (session: string) => auxBus.call("session.warm", { session_id: session });
  return { fake, runtime, auxBus, inMemory, enqueueDone, turn, warm };
}

test("M7: the default is 8 sessions in memory", () => {
  assert.equal(MAX_SESSIONS_IN_MEMORY, 8);
});

test("M7: 10 sessions leave 8 in memory, the 2 oldest are evicted", async (t) => {
  const s = await setup(t);
  for (let i = 1; i <= 10; i++) await s.turn(`s-${i}`, 1, `hello from session ${i}`);
  assert.equal(s.inMemory().length, 8);
  assert.deepEqual(s.inMemory(), ["s-3", "s-4", "s-5", "s-6", "s-7", "s-8", "s-9", "s-10"]);
  assert.equal(s.runtime.memStats().evictions, 2);
  assert.equal(s.runtime.memStats().sessions_in_memory, 8);
});

test("M7: a turn on an evicted session sees its earlier messages (reloaded like a restart)", async (t) => {
  const s = await setup(t);
  await s.turn("s-1", 1, "REMEMBER-THE-BLUE-HERON");
  for (let i = 2; i <= 10; i++) await s.turn(`s-${i}`, 1, `hello from session ${i}`);
  assert.ok(!s.inMemory().includes("s-1"), "session 1 was evicted");

  const before = s.fake.upstreamRequests.length;
  await s.turn("s-1", 2, "what did I say first?");
  const sent = JSON.stringify(s.fake.upstreamRequests[before]!.parsedBody);
  assert.match(sent, /REMEMBER-THE-BLUE-HERON/, "the reloaded session still has its first message");
  assert.match(sent, /what did I say first\?/);
  assert.ok(s.inMemory().includes("s-1"), "session 1 is back in memory");
  assert.equal(s.inMemory().length, 8);
});

test("M7: using a session makes it the newest, so the oldest unused one goes first", async (t) => {
  const s = await setup(t);
  for (let i = 1; i <= 8; i++) await s.warm(`s-${i}`);
  await s.warm("s-1"); // touch: s-2 is now the oldest
  await s.warm("s-9");
  assert.ok(s.inMemory().includes("s-1"));
  assert.ok(!s.inMemory().includes("s-2"));
  assert.equal(s.inMemory().length, 8);
});

test("M7: a session with a running turn is never evicted", async (t) => {
  const s = await setup(t);
  s.enqueueDone(600); // the model answers slowly: the turn stays running
  const running = s.auxBus.call("turn.run", { session_id: "s-busy", turn_id: "t-busy", text: "slow one" }) as Promise<{ stop_reason?: string }>;
  for (let i = 0; i < 50 && !s.inMemory().includes("s-busy"); i++) await sleep(20);
  await sleep(100);
  for (let i = 1; i <= 9; i++) await s.warm(`s-${i}`);
  assert.ok(s.inMemory().includes("s-busy"), "the oldest session has a running turn: it stays");
  assert.ok(s.inMemory().length >= 8);
  assert.equal((await running).stop_reason, "end");
  // the turn is over: the next new session can evict it again
  await s.warm("s-10");
  assert.equal(s.inMemory().length, 8);
  assert.ok(!s.inMemory().includes("s-busy"));
});

test("M7: a session holding an owner follow-up (kept only in memory) is not evicted", async (t) => {
  const s = await setup(t);
  await s.warm("s-keep");
  await s.auxBus.call("turn.steer", { session_id: "s-keep", text: "do this next", by: "owner" });
  for (let i = 1; i <= 9; i++) await s.warm(`s-${i}`);
  assert.ok(s.inMemory().includes("s-keep"));
});

test("M7: the 'mem' line has the shared fields and shows sessions_in_memory 8", async (t) => {
  const s = await setup(t);
  for (let i = 1; i <= 10; i++) await s.warm(`s-${i}`);
  const lines: string[] = [];
  t.mock.method(console, "error", (...a: unknown[]) => {
    lines.push(String(a[0]));
  });
  s.runtime.logMem();
  const rec = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((r) => r.msg === "mem");
  assert.ok(rec, "a 'mem' line was logged");
  assert.equal(rec.level, "info");
  assert.equal(rec.proc, "agent-runtime");
  assert.equal(rec.agent, "overlord-assist");
  assert.equal(rec.sessions_in_memory, 8);
  assert.equal(rec.evictions, 2);
  for (const k of ["rss_mb", "heap_mb", "sys_mb", "cpu_pct"]) {
    assert.equal(typeof rec[k], "number", k);
    assert.ok(Number.isFinite(rec[k] as number) && (rec[k] as number) >= 0, `${k} is a plain number`);
  }
});

test("M7: startMemLog logs once at start and stops with close()", async (t) => {
  const s = await setup(t);
  const lines: string[] = [];
  t.mock.method(console, "error", (...a: unknown[]) => {
    lines.push(String(a[0]));
  });
  s.runtime.startMemLog(20);
  assert.equal(lines.filter((l) => l.includes('"msg":"mem"')).length, 1, "one line at start");
  await sleep(90);
  assert.ok(lines.filter((l) => l.includes('"msg":"mem"')).length >= 3, "then one every interval");
  await s.runtime.close();
  const after = lines.length;
  await sleep(60);
  assert.equal(lines.length, after, "no line after close");
});
