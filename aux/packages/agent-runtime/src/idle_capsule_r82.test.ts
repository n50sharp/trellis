// After a pause of 30 min the
// Agent Chat starts on a light context. The summary call runs from an idle timer, never inside the next turn.
// A fake model counts the input size of every call. The 30 min timer is shortened (idleCapsuleMs) so the real
// timer path runs; "under 30 min nothing changes" uses the default.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { SESSION_IDLE_MS } from "@trellis/context";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { TOOL_CALL_FORMAT_MARK } from "./default_rules.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const model = (id: string, context_window: number, max_output: number): CatalogModel => ({
  id,
  provider: "anthropic",
  api: "anthropic-messages",
  egress_profile: "anthropic",
  context_window,
  max_output,
  cost: { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 },
  capabilities: ["tools"],
});
const CATALOG: CatalogModel[] = [model("big", 1_000_000, 64_000), model("claude-compaction", 200_000, 4096)];
const SUMMARY = "## Goal\nKeep talking.\n## Decisions\nNone.\n## Open items\nNone.\n## Next actions\n- Wait";
const OLD = "OLD-CHAT-MARKER";

async function harness(idleCapsuleMs?: number, historyDegradeChars?: number) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r82-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-r82-home-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-r82" });
  const full: AgentProfile = {
    persona: "You are a test agent.",
    role: "worker",
    model: "big",
    fallback: [],
    toolsets: ["files"],
    caps: { turns: 10, tool_calls: 40, wall_s: 60 },
    lanes: { compaction: { model: "claude-compaction", fallback: [] } },
  };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: full, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    retryBackoffsMs: [5, 5, 5],
    ...(idleCapsuleMs !== undefined ? { idleCapsuleMs } : {}),
    ...(historyDegradeChars !== undefined ? { historyDegradeChars } : {}),
  });
  const cleanup = async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  };
  const run = (turn: string, text: string, session = "s1") => auxBus.call<{ stop_reason: string }>("turn.run", { session_id: session, turn_id: turn, text });
  // The fake model: answers "ok", counts the input size (chars / 4) of each call, sorts calls by model.
  const mainInputs: number[] = [];
  const mainBodies: string[] = [];
  let summaryCalls = 0;
  let summaryDelayMs = 0;
  for (let i = 0; i < 40; i++) {
    fake.enqueueStep((req) => {
      if (req.parsedBody?.model === "claude-compaction") {
        summaryCalls++;
        return { type: "anthropic_text", chunks: [SUMMARY], delayMs: summaryDelayMs, usage: { input_tokens: 50, output_tokens: 20 } };
      }
      mainInputs.push(Math.ceil(req.body.length / 4));
      mainBodies.push(req.body);
      return { type: "anthropic_text", chunks: ["ok"], usage: { input_tokens: 100, output_tokens: 5 } };
    });
  }
  return {
    fake,
    runtime,
    run,
    cleanup,
    mainInputs,
    mainBodies,
    summaryCalls: () => summaryCalls,
    setSummaryDelay: (ms: number) => {
      summaryDelayMs = ms;
    },
    capsuleEvents: () => fake.ledgerEvents.filter((e) => e.kind === "capsule_created"),
  };
}

const bigText = (n: number) => `${OLD} ${n}: ${"alpha beta gamma delta ".repeat(500)}`;
async function waitFor(cond: () => boolean, ms = 4000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const quiet = () => new Promise((r) => setTimeout(r, 150));

describe("R82-C1: Agent Chat starts light after a pause", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  test("after the idle timer the next turn sends at most prefix + capsule + the new message, and makes no summary call", async () => {
    const h = await harness(150);
    cleanups.push(h.cleanup);
    // The floor: what a brand-new chat sends for "Reply OK" (prefix + tool list + the message).
    await h.run("base", "Reply OK", "fresh");
    const floor = h.mainInputs.at(-1)!;
    for (let i = 1; i <= 3; i++) assert.equal((await h.run(`t${i}`, bigText(i))).stop_reason, "end");
    const heavy = h.mainInputs.at(-1)!;
    assert.ok(heavy > 3_000, `the old chat is big (${heavy} tokens)`);
    assert.equal(h.summaryCalls(), 0, "no summary during the owner's turns");

    await waitFor(() => h.capsuleEvents().length === 1); // the idle timer made the capsule
    const summariesBefore = h.summaryCalls();
    assert.equal(summariesBefore, 1);
    const ev = h.fake.ledgerEvents.find((e) => e.kind === "compaction")!;
    assert.equal((ev.payload as { trigger: string }).trigger, "T4");

    assert.equal((await h.run("t4", "Reply OK")).stop_reason, "end");
    const light = h.mainInputs.at(-1)!;
    assert.equal(h.summaryCalls(), summariesBefore, "no summary call inside the turn");
    assert.ok(!h.mainBodies.at(-1)!.includes(OLD), "the old chat text is not resent");
    assert.ok(h.mainBodies.at(-1)!.includes("Keep talking."), "the capsule is there");
    assert.ok(light < heavy / 2, `light ${light} vs heavy ${heavy}`);
    const capsuleBudget = 3_000; // segment_tokens: the most a capsule may hold
    assert.ok(light <= floor + capsuleBudget, `prefix + capsule + message (${light}) <= fresh chat (${floor}) + capsule (${capsuleBudget})`);
    assert.ok(light < floor + 300, `the real capsule here is small (${light} vs fresh ${floor})`);
  });

  test("under 30 min nothing changes: no timer fires, the old chat is resent as today", async () => {
    const h = await harness(); // default: SESSION_IDLE_MS
    cleanups.push(h.cleanup);
    assert.equal(SESSION_IDLE_MS, 30 * 60_000);
    for (let i = 1; i <= 3; i++) await h.run(`t${i}`, bigText(i));
    await quiet();
    assert.equal(h.capsuleEvents().length, 0);
    assert.equal(h.summaryCalls(), 0);
    await h.run("t4", "Reply OK");
    assert.ok(h.mainBodies.at(-1)!.includes(OLD), "old context still there");
    assert.ok(h.mainInputs.at(-1)! >= h.mainInputs[2]!, "input did not shrink");
    assert.equal(h.summaryCalls(), 0);
  });

  test("a small chat gets no capsule (it would cost more than it saves)", async () => {
    const h = await harness(40);
    cleanups.push(h.cleanup);
    await h.run("t1", "hello");
    await quiet();
    assert.equal(h.summaryCalls(), 0);
    assert.equal(h.capsuleEvents().length, 0);
  });

  test("the owner writes while the idle summary is still running: the turn goes on as today, nothing is lost, no capsule is written", async () => {
    const h = await harness(40);
    cleanups.push(h.cleanup);
    for (let i = 1; i <= 3; i++) await h.run(`t${i}`, bigText(i));
    h.setSummaryDelay(600);
    await waitFor(() => h.summaryCalls() === 1); // the timer fired and the summary is in flight
    assert.equal((await h.run("t4", "Reply OK")).stop_reason, "end");
    assert.ok(h.mainBodies.at(-1)!.includes(OLD), "old context still sent, as today");
    assert.ok(h.mainBodies.at(-1)!.includes("Reply OK"));
    // The stale summary comes back and is dropped. The idle clock restarted when t4 ended, so a second, fresh
    // capsule is made later; it is the only one, and it covers t4 (nothing of the owner's message was lost).
    await waitFor(() => h.capsuleEvents().length >= 1, 6000);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(h.summaryCalls(), 2, "the stale summary and the fresh one");
    assert.equal(h.capsuleEvents().length, 1, "only the fresh capsule is written");
    const lastT4 = h.fake.ledgerEvents.filter((e) => e.turn_id === "t4" && e.kind === "assistant_msg").at(-1)!;
    const covers = (h.capsuleEvents()[0].payload as { covers: string[] }).covers;
    assert.equal(covers[1], lastT4.event_id, "the capsule covers the owner's t4 message and its answer");
  });

  test("a new turn cancels the pending timer; the next pause starts a fresh one", async () => {
    const h = await harness(800);
    cleanups.push(h.cleanup);
    for (let i = 1; i <= 3; i++) await h.run(`t${i}`, bigText(i));
    await new Promise((r) => setTimeout(r, 450));
    await h.run("t4", "still here"); // resets the 800 ms idle clock
    await new Promise((r) => setTimeout(r, 450)); // about 900 ms after t3, only about 450 ms after t4
    assert.equal(h.summaryCalls(), 0, "the first timer was cancelled");
    await waitFor(() => h.capsuleEvents().length === 1);
  });

  test("one aux log line per turn: pre_ms, model_ms per call, tools_ms, ledger_ms", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    const lines: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    };
    try {
      await h.run("t1", "hello there");
    } finally {
      console.error = orig;
    }
    const rows = lines.map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return undefined; } }).filter((r) => r?.msg === "turn timing");
    assert.equal(rows.length, 1);
    const r = rows[0]!;
    assert.equal(r.turn, "t1");
    for (const k of ["pre_ms", "tools_ms", "ledger_ms", "total_ms"]) assert.equal(typeof r[k], "number", k);
    assert.ok(Array.isArray(r.model_ms) && (r.model_ms as number[]).length === 1, "one model call, one number");
    assert.ok((r.ledger_ms as number) > 0 || (r.ledger_ms as number) === 0);
  });

  // v131d: the request itself must change once the history is big: from the measured size up the system prompt
  // re-adds the tool-call format reminder, so the model need not be sent to a fresh /new chat to emit real toolCalls.
  test("v131d: history over the guard size re-adds the tool-call format reminder; below it the request is unchanged", async () => {
    // control: the shipped threshold (885,477 chars) is far above this chat, so no reminder is sent
    const below = await harness();
    cleanups.push(below.cleanup);
    for (let i = 1; i <= 3; i++) await below.run(`c${i}`, bigText(i));
    assert.ok(!below.mainBodies.at(-1)!.includes(TOOL_CALL_FORMAT_MARK), "below the threshold nothing is added");

    // at/above: a short threshold stands in for the measured one, so the same code path runs on a small chat
    const above = await harness(undefined, 20_000);
    cleanups.push(above.cleanup);
    assert.equal((await above.run("g1", "hello")).stop_reason, "end");
    assert.ok(!above.mainBodies[0]!.includes(TOOL_CALL_FORMAT_MARK), "a small history is untouched");
    await above.run("g2", bigText(2));
    await above.run("g3", bigText(3));
    const big = above.mainBodies.at(-1)!;
    assert.ok(big.includes(TOOL_CALL_FORMAT_MARK), "the format reminder rides the system prompt once the history is big");
    assert.equal(big.split(TOOL_CALL_FORMAT_MARK).length - 1, 1, "one copy, never stacked");
  });
});
