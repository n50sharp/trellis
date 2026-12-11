// R200 F3 (docs/ux/v112/r200-chat-speed.md section 3, card F3): recall runs on the owner's own words (turn.run recall_text),
// never on the wrapped chat prompt; it starts beside the user_msg ledger write and is limited to 800 ms.
// Harness copied from turn_timing_r200.test.ts / recall_abstain.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import * as recallQuery from "./recall_query.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

// read through the namespace so each test fails on its own while the exports do not exist
const rq = recallQuery as unknown as {
  RECALL_LIMIT_MS?: number;
  recallTextOf?: (p: { text: string; recall_text?: unknown }) => string;
};

const CATALOG: CatalogModel[] = [
  {
    id: "claude-recall-r200",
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
  model: "claude-recall-r200",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
  learning: { review: false, curator: false },
};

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
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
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
