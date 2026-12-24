// v1.4.0 cu17a: a lane (summary, review) has one model. It never moves to another one, even when a profile names a fallback.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { makeLaneChat, makeLaneSummarize, type LaneOptions } from "./lane.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { CatalogModel } from "./types.ts";
import type { UsageEventPayload } from "./usage.ts";

const model = (id: string, api = "anthropic-messages"): CatalogModel => ({
  id, provider: "p", api: api as CatalogModel["api"], egress_profile: "p", context_window: 200_000, max_output: 4096,
  cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, capabilities: ["text", "tools"],
});
const OTHER = model("other");

async function lane(t: TestContext, catalog: CatalogModel[]) {
  const fake = await startFakeCoreAndUpstream();
  t.after(() => fake.close());
  const usage: UsageEventPayload[] = [];
  const o: LaneOptions = { lane: "compaction", config: { model: "picked", fallback: ["other"] }, catalog, coreEndpoint: fake.coreEndpoint, onUsage: async (u) => void usage.push(u) };
  const signal = new AbortController().signal;
  const calls: Array<[string, () => Promise<{ model: string }>]> = [
    ["summary", () => makeLaneSummarize(o)("sum up", { signal })],
    ["chat", () => makeLaneChat(o)({ system: "s", messages: [{ role: "user", content: "hi", timestamp: 0 }], tools: [], signal })],
  ];
  return { fake, usage, calls };
}

test("cu17a: a lane whose model is not in models.toml fails and names it; the fallback is not asked", async (t) => {
  const { fake, calls } = await lane(t, [OTHER]);
  for (const [name, call] of calls) {
    fake.enqueueStep({ type: "anthropic_text", chunks: ["from the other model"] });
    await assert.rejects(call, (e: Error) => /compaction lane failed/.test(e.message) && /picked/.test(e.message) && !/other/.test(e.message), name);
  }
  assert.equal(fake.upstreamRequests.length, 0);
});

test("cu17a: a lane whose model fails, fails: one request, no second model", async (t) => {
  const { fake, calls, usage } = await lane(t, [model("picked"), OTHER]);
  for (const [name, call] of calls) {
    fake.enqueueStep({ type: "http_error", status: 500, body: JSON.stringify({ error: { message: "down" } }) });
    await assert.rejects(call, (e: Error) => /picked/.test(e.message) && /down/.test(e.message), name);
  }
  assert.deepEqual(fake.upstreamRequests.map((r) => (r.parsedBody as { model?: string }).model), ["picked", "picked"]);
  assert.deepEqual(usage, []);
});

test("cu17a: a lane whose model speaks an api Kheira cannot call says so", async (t) => {
  const { fake, calls } = await lane(t, [model("picked", "google-genai"), OTHER]);
  for (const [name, call] of calls) await assert.rejects(call, (e: Error) => /picked/.test(e.message) && /google-genai/.test(e.message) && !/other/.test(e.message), name);
  assert.equal(fake.upstreamRequests.length, 0);
});

test("cu17a: a lane answers with its own model and writes one usage row for it", async (t) => {
  const { fake, calls, usage } = await lane(t, [OTHER, model("picked")]);
  for (const [name, call] of calls) {
    fake.enqueueStep({ type: "anthropic_text", chunks: ["fine"] });
    assert.equal((await call()).model, "picked", name);
  }
  assert.deepEqual(usage.map((u) => [u.model, u.lane]), [["picked", "compaction"], ["picked", "compaction"]]);
});
