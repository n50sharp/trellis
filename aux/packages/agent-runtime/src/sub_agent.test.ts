// v1.1.0 C18: sub_agent.ts makeSubAgent (the child Agent build shared by delegate_task and the background agent): every
// model call goes through the core egress with maxRetries 0, usage per call carries the lane and the caller's fields, and
// the abort chain stops the model fetch at once with no usage after the stop.
// @trellis/agent-runtime runs only src/*.test.ts (flat): this file also brings in the background runtime tests.
import "./background/watch.test.ts";
import "./background/runtime.test.ts";

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { chainAbort, makeSubAgent, type LaneUsage } from "./sub_agent.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { CatalogModel } from "./types.ts";

const MODEL: CatalogModel = { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe("sub_agent.ts makeSubAgent", () => {
  test("a call through the core egress: usage carries the lane and the caller's fields; the answer is read back", async () => {
    const fake = await startFakeCoreAndUpstream();
    cleanups.push(() => fake.close());
    fake.enqueueStep({ type: "anthropic_text", chunks: ["Done."], usage: { input_tokens: 1234, output_tokens: 5 } });
    const usage: LaneUsage[] = [];
    const sub = makeSubAgent({ coreEndpoint: fake.coreEndpoint, model: MODEL, systemPrompt: "helper", tools: [], signals: [], lane: "curation", usageExtra: { job_id: "review:t1" }, onUsage: async (u) => void usage.push(u) });
    await sub.run("do it");
    sub.dispose();
    assert.equal(sub.turnsUsed(), 1);
    assert.equal(sub.usage.input, 1234);
    assert.equal(usage.length, 1);
    assert.equal(usage[0]!.lane, "curation");
    assert.equal(usage[0]!.job_id, "review:t1");
    assert.equal(fake.upstreamRequests.length, 1, "one call, no retry (maxRetries 0)");
    assert.ok(fake.egressRequests.length >= 1, "through the core egress");
  });

  test("a parent abort stops the model fetch at once and no usage arrives after it", async () => {
    const fake = await startFakeCoreAndUpstream();
    cleanups.push(() => fake.close());
    fake.enqueueStep({ type: "anthropic_text", chunks: ["late"], delayMs: 1500, usage: { input_tokens: 10, output_tokens: 1 } });
    const parent = new AbortController();
    const usage: LaneUsage[] = [];
    const sub = makeSubAgent({ coreEndpoint: fake.coreEndpoint, model: MODEL, systemPrompt: "helper", tools: [], signals: [parent.signal], lane: "delegate", onUsage: async (u) => void usage.push(u) });
    const t0 = Date.now();
    const run = sub.run("slow");
    while (fake.upstreamRequests.length === 0 && Date.now() - t0 < 1000) await new Promise((r) => setTimeout(r, 5));
    parent.abort();
    await run;
    sub.dispose();
    assert.ok(Date.now() - t0 < 1400, "the run ended before the slow answer");
    assert.ok(sub.signal.aborted);
    assert.equal(sub.lastAssistant()?.stopReason, "aborted");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(usage.length, 0, "no usage event after the stop");
  });

  test("chainAbort: any parent aborts the child; dispose detaches; an already aborted parent aborts at once", () => {
    const a = new AbortController();
    const b = new AbortController();
    const c = chainAbort(a.signal, undefined, b.signal);
    b.abort();
    assert.equal(c.controller.signal.aborted, true);
    const d = chainAbort(a.signal);
    d.dispose();
    a.abort();
    assert.equal(d.controller.signal.aborted, false, "disposed: the parent no longer reaches it");
    assert.equal(chainAbort(a.signal).controller.signal.aborted, true);
  });
});
