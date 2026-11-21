// T036 (E08-S06): Needle-after-compaction test in CI.
// Plants 20 unique facts across a ~300k-token synthetic session, triggers three compactions
// (T031/T034 prune + compaction lane + deterministic fallback), exercises T034 automatic
// retrieval and T033 history search/expand/grep over the agent bus, and asserts >= 18 of 20
// needles are recovered.
// Specification references:
// - docs/spec/01-prd.md E08-S06
// - specs/004-m1-agent-remembers/spec.md (E08-S06, line 27 & line 67)
// - docs/spec/research/13-memory-context-selfmod.md 2.3

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient, CoreError } from "../packages/aux-sdk/src/index.ts";
import { connectBus, AgentRuntime, type AgentProfile, type CatalogModel } from "../packages/agent-runtime/src/index.ts";
import { startFakeCoreAndUpstream } from "../packages/agent-runtime/src/test-harness.ts";
import { MemoryService, coreAppendFn, coreReadFn } from "../packages/aux-node/src/memory.ts";
import { estimateTokens } from "../packages/context/src/index.ts";

const SEED = 0x7472656c; // "trel"

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Vocabulary intentionally free of constraint keywords (must/never/always/forbidden/etc.),
// identifier regexes (paths/UUIDs/ticket-ids/2+-digit numbers), and secret KV patterns.
const SUBJECTS = [
  "scheduler", "dispatcher", "worker", "ledger", "replica", "gateway", "router",
  "compiler", "projector", "indexer", "monitor", "collector", "broker", "adapter",
  "verifier", "planner", "scanner", "balancer", "registry", "handler",
];
const VERBS = [
  "processes", "validates", "buffers", "forwards", "streams", "aggregates", "inspects",
  "normalises", "batches", "evaluates", "routes", "records", "aligns", "tracks",
  "filters", "publishes", "rotates", "stages", "drains", "replays",
];
const OBJECTS = [
  "inbound frames", "pending queues", "status updates", "checkpoint metadata",
  "metric samples", "session transcripts", "compact payloads", "event batches",
  "schema envelopes", "read requests", "write journals", "dispatch records",
  "health probes", "storage segments", "cache entries", "control messages",
];
const ADVERBS = [
  "quietly", "steadily", "sequentially", "cleanly", "locally", "deterministically",
  "reliably", "evenly", "carefully", "promptly", "smoothly", "safely",
];

function makeFillerText(rng: () => number, targetTokens: number): string {
  const targetChars = targetTokens * 4;
  const sentences: string[] = [];
  let len = 0;
  while (len < targetChars) {
    const s = SUBJECTS[Math.floor(rng() * SUBJECTS.length)]!;
    const v = VERBS[Math.floor(rng() * VERBS.length)]!;
    const o = OBJECTS[Math.floor(rng() * OBJECTS.length)]!;
    const a = ADVERBS[Math.floor(rng() * ADVERBS.length)]!;
    const s2 = SUBJECTS[Math.floor(rng() * SUBJECTS.length)]!;
    const o2 = OBJECTS[Math.floor(rng() * OBJECTS.length)]!;
    const line = `The ${s} ${v} ${o} ${a} while the ${s2} observes ${o2}.`;
    sentences.push(line);
    len += line.length + 1;
  }
  return sentences.join(" ");
}

interface NeedleSpec {
  id: string;
  epoch: 0 | 1 | 2 | 3;
  channel: "view_constraint" | "view_identifier" | "view_tail" | "auto_recall" | "history_search";
  fact: string;
  query: string;
  expectedFragment: string;
  viaTool?: "remember" | "read_file";
  fileRelPath?: string;
}

const NEEDLES: NeedleSpec[] = [
  // --- Epoch 0 (6 needles) ---
  {
    id: "N01",
    epoch: 0,
    channel: "view_constraint",
    fact: "You must always route billing webhooks through queue-bravo-731.",
    query: "Where should billing webhooks be routed?",
    expectedFragment: "queue-bravo-731",
  },
  {
    id: "N02",
    epoch: 0,
    channel: "view_identifier",
    fact: "Error code E_QUORUM_DRIFT indicates follower clock skew beyond threshold.",
    query: "Which error code indicates follower clock skew?",
    expectedFragment: "E_QUORUM_DRIFT",
  },
  {
    id: "N03",
    epoch: 0,
    channel: "auto_recall",
    viaTool: "remember",
    fact: "Canary rollouts for service kestrel-proxy halt automatically if latency exceeds 420ms.",
    query: "When do kestrel-proxy canary rollouts stop automatically due to latency?",
    expectedFragment: "420ms",
  },
  {
    id: "N04",
    epoch: 0,
    channel: "auto_recall",
    viaTool: "remember",
    fact: "Customer telemetry archives use zstd compression level 11 before uploading to cold storage.",
    query: "Which compression algorithm and level archive customer telemetry before cold storage upload?",
    expectedFragment: "zstd compression level 11",
  },
  {
    id: "N05",
    epoch: 0,
    channel: "history_search",
    fact: "The legacy billing daemon was nicknamed albatross because of its heavy memory footprint.",
    query: "nickname legacy billing daemon memory footprint",
    expectedFragment: "albatross",
  },
  {
    id: "N06",
    epoch: 0,
    channel: "history_search",
    viaTool: "read_file",
    fileRelPath: "reports/failover-drill.log",
    fact: "Diagnostic counter orphan_leases_reclaimed_total reached forty seven during failover drill.",
    query: "orphan_leases_reclaimed_total failover drill",
    expectedFragment: "forty seven",
  },

  // --- Epoch 1 (5 needles) ---
  {
    id: "N07",
    epoch: 1,
    channel: "view_constraint",
    fact: "Never run schema migrations on shard-november-902 during peak traffic.",
    query: "Which shard forbids schema migrations during peak traffic?",
    expectedFragment: "shard-november-902",
  },
  {
    id: "N08",
    epoch: 1,
    channel: "view_identifier",
    fact: "The backup verification script lives at ops/scripts/verify-wal-checksum.sh.",
    query: "Where is the backup verification script located?",
    expectedFragment: "ops/scripts/verify-wal-checksum.sh",
  },
  {
    id: "N09",
    epoch: 1,
    channel: "auto_recall",
    viaTool: "remember",
    fact: "The watchdog daemon restarts worker processes after three consecutive heartbeat misses.",
    query: "How many missed heartbeats cause the watchdog daemon to restart workers?",
    expectedFragment: "three consecutive heartbeat misses",
  },
  {
    id: "N10",
    epoch: 1,
    channel: "history_search",
    fact: "Our synthetic load generator simulates bursty traffic using a Pareto distribution shape parameter.",
    query: "Pareto distribution synthetic load generator bursty traffic",
    expectedFragment: "Pareto distribution",
  },
  {
    id: "N11",
    epoch: 1,
    channel: "history_search",
    viaTool: "read_file",
    fileRelPath: "configs/thermal-cal.txt",
    fact: "Calibration offset for thermal sensor array north equals minus three point five millivolts.",
    query: "thermal sensor array north calibration offset",
    expectedFragment: "minus three point five millivolts",
  },

  // --- Epoch 2 (6 needles) ---
  {
    id: "N12",
    epoch: 2,
    channel: "view_constraint",
    fact: "Staging deployments to region ap-south-8 are forbidden after midnight UTC.",
    query: "When are staging deployments to ap-south-8 forbidden?",
    expectedFragment: "ap-south-8",
  },
  {
    id: "N13",
    epoch: 2,
    channel: "view_identifier",
    fact: "Incident ticket PLAT-4819 tracks the TLS session ticket rotation bug.",
    query: "Which incident ticket tracks the TLS session ticket rotation bug?",
    expectedFragment: "PLAT-4819",
  },
  {
    id: "N14",
    epoch: 2,
    channel: "auto_recall",
    viaTool: "remember",
    fact: "Audit snapshots rotate every Thursday at 03:30 UTC under retention policy pol-882.",
    query: "What rotation schedule and retention policy pol-882 apply to audit snapshots?",
    expectedFragment: "Thursday at 03:30 UTC",
  },
  {
    id: "N15",
    epoch: 2,
    channel: "auto_recall",
    viaTool: "remember",
    fact: "Default connection pool capacity for read replicas is capped at 64 concurrent sockets.",
    query: "What maximum concurrent socket capacity caps the read replica connection pool?",
    expectedFragment: "64 concurrent sockets",
  },
  {
    id: "N16",
    epoch: 2,
    channel: "history_search",
    fact: "Dark launch feature flags expire automatically after fourteen calendar days without renewal.",
    query: "dark launch feature flags expire calendar days",
    expectedFragment: "fourteen calendar days",
  },
  {
    id: "N17",
    epoch: 2,
    channel: "history_search",
    viaTool: "read_file",
    fileRelPath: "docs/rebalance-policy.txt",
    fact: "Shard rebalancing throttles disk bandwidth to forty megabytes per second during business hours.",
    query: "shard rebalancing disk bandwidth business hours",
    expectedFragment: "forty megabytes per second",
  },

  // --- Epoch 3 verbatim tail (3 needles) ---
  {
    id: "N18",
    epoch: 3,
    channel: "view_tail",
    fact: "The release manager for November is Elena Rostova based in the Zurich office.",
    query: "Who is the November release manager?",
    expectedFragment: "Elena Rostova",
  },
  {
    id: "N19",
    epoch: 3,
    channel: "view_tail",
    fact: "Smoke tests verify graceful shutdown using SIGTERM with a twelve second drain window.",
    query: "How long is the SIGTERM graceful shutdown drain window?",
    expectedFragment: "twelve second drain window",
  },
  {
    id: "N20",
    epoch: 3,
    channel: "view_tail",
    fact: "You must never skip checksum verification when importing snapshot bundles.",
    query: "What check is mandatory when importing snapshot bundles?",
    expectedFragment: "checksum verification",
  },
];

const CATALOG: CatalogModel[] = [
  {
    id: "claude-test",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools", "reasoning"],
  },
  {
    id: "claude-compaction",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 0.5, output: 2.5, cache_read: 0.05, cache_write: 0.6 },
    capabilities: [],
  },
];

function needleProfile(): AgentProfile {
  return {
    persona: "You are a precise engineering assistant.",
    role: "worker",
    model: "claude-test",
    fallback: [],
    toolsets: ["files", "memory", "history"],
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 120 },
    context: {
      budget_cap: 70_000,
      tail_floor: 15_000,
      tool_result_blob_tokens: 4_000,
      retrieval: { k: 5, max_tokens: 3_000 },
    },
    lanes: {
      compaction: { model: "claude-compaction", fallback: [] },
    },
  };
}

describe("T036 needle-after-compaction CI gate (E08-S06)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  test("seeded filler generator and needle set are deterministic", () => {
    assert.equal(NEEDLES.length, 20);
    assert.equal(new Set(NEEDLES.map((n) => n.id)).size, 20);
    assert.equal(new Set(NEEDLES.map((n) => n.expectedFragment)).size, 20);

    const hashRun = () => {
      const rng = mulberry32(SEED);
      const h = createHash("sha256");
      for (let i = 0; i < 10; i++) h.update(makeFillerText(rng, 2500));
      return h.digest("hex");
    };
    assert.equal(hashRun(), hashRun());
  });

  test("20 facts across ~300k tokens and 3 compactions: >= 18 recovered via view or search", async () => {
    const rng = mulberry32(SEED);
    const workspace = mkdtempSync(join(tmpdir(), "trellis-needle-ws-"));
    const home = mkdtempSync(join(tmpdir(), "trellis-needle-home-"));
    const stateDir = mkdtempSync(join(tmpdir(), "trellis-needle-state-"));

    const fake = await startFakeCoreAndUpstream();
    const core = new CoreClient({ endpoint: fake.coreEndpoint });
    await core.hello();

    const mem = await MemoryService.open({
      stateDir,
      embedder: "hash",
      read: coreReadFn(core),
      append: coreAppendFn(core),
    });

    const [auxBus, bus] = await Promise.all([
      fake.attachBus("test-agent", "launch-needle"),
      connectBus(fake.coreEndpoint),
    ]);

    const profile = needleProfile();
    auxBus.onHello(() => ({ profile, catalog: CATALOG }));
    auxBus.onRequest(async (method, params) => {
      switch (method) {
        case "memory.recall":
          return mem.recall("test-agent", params);
        case "memory.remember":
          return mem.remember("test-agent", params);
        case "history.search":
          return mem.historySearch("test-agent", params);
        case "history.grep":
          return mem.historyGrep("test-agent", params);
        case "history.expand":
          return mem.historyExpand("test-agent", params);
        default:
          throw new CoreError({ code: "E_NOT_FOUND", message: `unknown bus method ${method}` });
      }
    });

    const helloRes = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
      agent: "test-agent",
      launch_id: "launch-needle",
      version: "0.0.0",
    });

    const runtime = new AgentRuntime({
      agentId: "test-agent",
      workspace,
      home,
      coreEndpoint: fake.coreEndpoint,
      core,
      bus,
      profile: helloRes.profile,
      catalog: helloRes.catalog,
      retryBackoffsMs: [5, 10],
    });

    cleanups.push(async () => {
      await runtime.close();
      bus.close();
      auxBus.close();
      await mem.close();
      await core.close();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    });

    // Write workspace files for the read_file needles (including N06 > 4,000 tokens to exercise T0 prune).
    for (const n of NEEDLES) {
      if (n.viaTool !== "read_file" || !n.fileRelPath) continue;
      const abs = join(workspace, n.fileRelPath);
      mkdirSync(dirname(abs), { recursive: true });
      if (n.id === "N06") {
        // ~6,000 tokens (~24,000 chars): head (600 tok) + needle in middle + tail (300 tok), under 32KB read_file cap.
        const content = [makeFillerText(rng, 2500), n.fact, makeFillerText(rng, 2500)].join("\n");
        writeFileSync(abs, content, "utf8");
      } else {
        const content = [makeFillerText(rng, 900), n.fact, makeFillerText(rng, 900)].join("\n");
        writeFileSync(abs, content, "utf8");
      }
    }

    const sessionId = "sess-needle-300k";
    let totalSessionTokens = 0;
    let turnCounter = 0;
    let compactionLaneCalls = 0;

    const compactionResponder = (req: { parsedBody?: Record<string, unknown> }) => {
      if (req.parsedBody?.model === "claude-compaction") {
        compactionLaneCalls++;
        if (compactionLaneCalls === 3) {
          // Exercise deterministic fallback capsule on the 3rd compaction.
          return {
            type: "http_error" as const,
            status: 500,
            body: { error: { message: "simulated compaction lane failure" } },
          };
        }
        return {
          type: "anthropic_text" as const,
          chunks: [
            `## Goal\nContinue synthetic engineering session (epoch ${compactionLaneCalls}).\n` +
              `## Decisions\nRetain verbatim constraints and identifier index.\n` +
              `## Open items\nCheck earlier details via history_search when needed.\n` +
              `## Next actions\n- Proceed with remaining turns`,
          ],
          usage: { input_tokens: 300, output_tokens: 50 },
          delayMs: 0,
        };
      }
      return null;
    };

    const runSyntheticTurn = async (opts: {
      userText: string;
      assistantText: string;
      toolCall?: { name: string; input: Record<string, unknown> };
    }) => {
      turnCounter++;
      const turnId = `t-${String(turnCounter).padStart(3, "0")}`;

      if (opts.toolCall) {
        fake.enqueueStep((req) => {
          const comp = compactionResponder(req);
          if (comp) return comp;
          return {
            type: "anthropic_tool_calls",
            calls: [{ id: `tc-${turnCounter}`, name: opts.toolCall!.name, input: opts.toolCall!.input }],
            delayMs: 0,
          };
        });
      }

      fake.enqueueStep((req) => {
        const comp = compactionResponder(req);
        if (comp) return comp;
        return {
          type: "anthropic_text",
          chunks: [opts.assistantText],
          delayMs: 0,
        };
      });

      // Reserve an extra step in case finalizeTurn triggers compaction on the compaction lane.
      fake.enqueueStep((req) => {
        const comp = compactionResponder(req);
        if (comp) return comp;
        return { type: "anthropic_text", chunks: ["ok"], delayMs: 0 };
      });

      const beforeEvents = fake.ledgerEvents.length;
      const res = await auxBus.call<{ stop_reason: string }>("turn.run", {
        session_id: sessionId,
        turn_id: turnId,
        text: opts.userText,
      });
      fake.clearSteps();
      assert.equal(res.stop_reason, "end", `turn ${turnId} failed`);

      for (let i = beforeEvents; i < fake.ledgerEvents.length; i++) {
        const ev = fake.ledgerEvents[i]!;
        if (ev.kind === "user_msg" || ev.kind === "assistant_msg" || ev.kind === "tool_result") {
          const p = ev.payload as { content?: Array<{ text?: string }> };
          const txt = (p.content ?? []).map((b) => b.text ?? "").join("\n");
          totalSessionTokens += estimateTokens(txt);
        }
      }
    };

    const compactionCount = () => fake.ledgerEvents.filter((e) => e.kind === "compaction").length;

    const runEpoch = async (epoch: 0 | 1 | 2 | 3, minTurns: number, targetCompactionsAfter: number) => {
      const epochNeedles = NEEDLES.filter((n) => n.epoch === epoch);
      for (let step = 0; step < minTurns; step++) {
        const needle = epochNeedles[step];
        let userText = makeFillerText(rng, 2500);
        let assistantText = makeFillerText(rng, 2500);
        let toolCall: { name: string; input: Record<string, unknown> } | undefined;

        if (needle) {
          if (needle.viaTool === "remember") {
            userText = `${makeFillerText(rng, 2400)}\nPlease remember this operational rule.`;
            toolCall = {
              name: "remember",
              input: { text: needle.fact, scope: "node", importance: 0.9 },
            };
            assistantText = `Recorded that operational rule.\n${makeFillerText(rng, 2400)}`;
          } else if (needle.viaTool === "read_file" && needle.fileRelPath) {
            userText = `${makeFillerText(rng, 1800)}\nInspect workspace file ${needle.fileRelPath} for diagnostics.`;
            toolCall = {
              name: "read_file",
              input: { path: needle.fileRelPath },
            };
            assistantText = `Reviewed ${needle.fileRelPath}.\n${makeFillerText(rng, 1800)}`;
          } else if (
            needle.channel === "view_constraint" ||
            needle.channel === "view_identifier" ||
            needle.id === "N18" ||
            needle.id === "N20"
          ) {
            userText = `${makeFillerText(rng, 1200)}\n${needle.fact}\n${makeFillerText(rng, 1200)}`;
          } else {
            assistantText = `${makeFillerText(rng, 1200)}\n${needle.fact}\n${makeFillerText(rng, 1200)}`;
          }
        }

        await runSyntheticTurn({ userText, assistantText, toolCall });
        if (epoch < 3 && compactionCount() >= targetCompactionsAfter && step + 1 >= epochNeedles.length) {
          break;
        }
      }

      // Top up with deterministic filler turns until target compaction count (or 300k token floor for epoch 3) is met.
      while (
        (epoch < 3 && compactionCount() < targetCompactionsAfter) ||
        (epoch === 3 && totalSessionTokens < 300_000)
      ) {
        await runSyntheticTurn({
          userText: makeFillerText(rng, 2600),
          assistantText: makeFillerText(rng, 2600),
        });
      }
    };

    // Run 4 epochs -> 3 compactions, >= 300,000 total tokens ingested.
    await runEpoch(0, 19, 1);
    await runEpoch(1, 16, 2);
    await runEpoch(2, 16, 3);
    await runEpoch(3, 8, 3);

    const compactions = fake.ledgerEvents.filter((e) => e.kind === "compaction");
    assert.equal(compactions.length, 3, `expected exactly 3 compactions, got ${compactions.length}`);
    for (const c of compactions) {
      const p = c.payload as { tokens_before: number; tokens_after: number; coverage_ok: boolean };
      assert.ok(p.tokens_after < p.tokens_before, "compaction must reduce live tokens");
      assert.equal(p.coverage_ok, true, "compaction coverage_ok must be true");
    }
    assert.ok(totalSessionTokens >= 300_000, `expected >= 300,000 session tokens, got ${totalSessionTokens}`);

    const capsulesCreated = fake.ledgerEvents.filter((e) => e.kind === "capsule_created");
    assert.equal(capsulesCreated.length, 3);
    assert.equal(
      (capsulesCreated[2]!.payload as { model: string }).model,
      "fallback",
      "3rd compaction should exercise deterministic fallback capsule",
    );

    // Ensure all ledger events (including N05..N17) are projected and embedded in node.db.
    await mem.sync();
    await mem.db.embeddings.whenIdle();

    // Probe 1: Run a trivial turn ("ok", skips automatic retrieval) so we can inspect the exact
    // post-compaction live view (capsules + frame + verbatim tail) sent to the upstream model.
    const probeReqIdx = fake.upstreamRequests.length;
    fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"], delayMs: 0 });
    const viewProbeRes = await auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: sessionId,
      turn_id: "probe-view",
      text: "ok",
    });
    assert.equal(viewProbeRes.stop_reason, "end");
    const viewMessages = (fake.upstreamRequests[probeReqIdx]!.parsedBody!.messages ?? []) as Array<{
      role: string;
      content: unknown;
    }>;

    // Separate capsule messages from verbatim tail messages (excluding the trivial probe itself).
    const capsuleTexts: string[] = [];
    const tailTexts: string[] = [];
    for (const m of viewMessages.slice(0, -1)) {
      const serialized = JSON.stringify(m);
      if (serialized.includes("<capsule id=") || serialized.includes("[context frame]")) {
        capsuleTexts.push(serialized);
      } else {
        tailTexts.push(serialized);
      }
    }
    const capsuleView = capsuleTexts.join("\n");
    const tailView = tailTexts.join("\n");

    let viewFound = 0;
    let recallFound = 0;
    let searchFound = 0;
    const missed: string[] = [];

    for (const needle of NEEDLES) {
      if (needle.channel === "view_constraint" || needle.channel === "view_identifier") {
        // Must have been evicted from verbatim tail and preserved in compaction capsules.
        const inTail = tailView.includes(needle.expectedFragment);
        const inCapsules = capsuleView.includes(needle.expectedFragment);
        if (!inTail && inCapsules) {
          viewFound++;
        } else {
          missed.push(`${needle.id} (inTail=${inTail}, inCapsules=${inCapsules})`);
        }
      } else if (needle.channel === "view_tail") {
        if (tailView.includes(needle.expectedFragment)) {
          viewFound++;
        } else {
          missed.push(`${needle.id} (missing from tail view)`);
        }
      } else if (needle.channel === "auto_recall") {
        // Verify automatic retrieval wired in AgentRuntime.runTurn() (<recalled-context untrusted="true">).
        const reqIdx = fake.upstreamRequests.length;
        fake.enqueueStep({ type: "anthropic_text", chunks: ["Recalled."], delayMs: 0 });
        const probeRes = await auxBus.call<{ stop_reason: string }>("turn.run", {
          session_id: sessionId,
          turn_id: `probe-${needle.id}`,
          text: needle.query,
        });
        assert.equal(probeRes.stop_reason, "end");
        const reqBody = fake.upstreamRequests[reqIdx]!.parsedBody!;
        const lastMsg = (reqBody.messages as Array<{ role: string; content: unknown }>).at(-1)!;
        const lastMsgText = JSON.stringify(lastMsg);
        const sysText = JSON.stringify(reqBody.system);
        assert.ok(!sysText.includes(needle.expectedFragment), `${needle.id} leaked into system prefix`);
        if (
          lastMsgText.includes('<recalled-context untrusted=\\"true\\">') &&
          lastMsgText.includes(needle.expectedFragment)
        ) {
          recallFound++;
        } else {
          missed.push(`${needle.id} (not in automatic retrieval block)`);
        }
      } else if (needle.channel === "history_search") {
        // Confirm it is NOT in the live view (only recoverable via search).
        assert.ok(!capsuleView.includes(needle.expectedFragment), `${needle.id} should not be in capsule view`);
        assert.ok(!tailView.includes(needle.expectedFragment), `${needle.id} should not be in tail view`);

        // Call over the real agent->aux bus path (history.search / history.expand).
        const searchRes = await bus.request<{
          groups: Array<{ capsule_id?: string; hits: Array<{ event_id: string; snippet: string }> }>;
        }>("history.search", { query: needle.query, limit: 10 });
        let recovered = searchRes.groups.some((g) => g.hits.some((h) => h.snippet.includes(needle.expectedFragment)));
        if (!recovered && needle.viaTool === "read_file") {
          // For large T0-pruned tool_result (N06), history.search finds the capsule/event and history.expand recovers raw text.
          const capIds = searchRes.groups.map((g) => g.capsule_id).filter((id): id is string => Boolean(id));
          for (const cid of capIds) {
            const expanded = await bus.request<{ events: Array<{ payload: unknown }> }>("history.expand", {
              capsule_id: cid,
              limit: 500,
            });
            if (expanded.events.some((ev) => JSON.stringify(ev.payload).includes(needle.expectedFragment))) {
              recovered = true;
              break;
            }
          }
        }
        if (recovered) {
          searchFound++;
        } else {
          missed.push(`${needle.id} (not recovered via history.search/expand)`);
        }
      }
    }

    // Also verify history.grep over bus finds the T0-pruned diagnostic counter.
    const grepRes = await bus.request<{ matches: Array<{ event_id: string }> }>("history.grep", {
      pattern: "orphan_leases_reclaimed_total",
    });
    assert.ok(grepRes.matches.length >= 1, "history.grep must match T0-pruned tool output");

    const found = viewFound + recallFound + searchFound;
    console.log(
      `NEEDLE_TEST tokens=${totalSessionTokens} compactions=${compactionCount()} found=${found}/${NEEDLES.length} ` +
        `(view=${viewFound}, auto_recall=${recallFound}, search=${searchFound})`,
    );

    assert.equal(compactionCount(), 3, "probe turns must not trigger an extra compaction");
    assert.ok(
      found >= 18,
      `expected at least 18/${NEEDLES.length} needles recovered, got ${found}; missed: ${missed.join(", ")}`,
    );
  });
});
