// M6 reply-time and CPU benchmark (docs/78-v110-design.md section 6.6).
// Runs 30 scripted turns through the real AgentRuntime with a stub model (fixed answer, 0 ms),
// real recall over the C2 fixture node.db, and a fake bus.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import {
  BuiltinProvider,
  ProviderRegistry,
  openNodeDb,
} from "../../memory/src/index.ts";
import {
  loadEvalCases,
  loadFixtureEvents,
  loadFloors,
  projectFixture,
} from "../../memory/src/eval.ts";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
  {
    id: "claude-bench",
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
  model: "claude-bench",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
};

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
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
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
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // One measured round of 30 turns. The round tag keeps session and turn ids unique across rounds.
  async function measure(round: number): Promise<Metrics> {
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
        await auxBus.call("turn.run", {
          session_id: `bench-r${round}-s-${Math.floor(i / 5)}`,
          turn_id: `bench-r${round}-t-${i + 1}`,
          text: c.ask,
        });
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
  // The C11 report reads this line; it is always the first round's honest measurement.
  console.log(
    `MEMEVAL reply_pre_p50=${first.reply_pre_p50.toFixed(1)} reply_pre_p95=${first.reply_pre_p95.toFixed(1)} reply_total_p95=${first.reply_total_p95.toFixed(1)} turn_cpu_ms=${first.turn_cpu_ms.toFixed(2)}`,
  );

  // floors.json holds the strict ceilings (baseline + max(5%, 20 ms)); they are judged by the C11 report,
  // not here. On a shared test machine a p95 over 30 turns is the second-slowest turn, so one scheduler
  // stall moves it past the strict ceiling (Ryzen, 9 Dec: reply_pre_p95 41 and 46 > 31 with an 11 ms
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
});
