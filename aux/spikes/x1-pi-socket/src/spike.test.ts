// Spike X1 acceptance (specs/003-m1-agent-thinks/tasks.md S4, docs/spikes/X1-pi-socket.md).
// pi-ai 1.5.2 `anthropic-messages` and `openai-completions` streaming over makeSocketFetch to a fake core egress
// endpoint on a Unix socket (Linux) or named pipe (Windows). No network: every byte goes over the local endpoint.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { normalizeContext, type AssistantMessageEvent, type Context, type Model } from "@earendil-works/pi-ai";
import { stream as anthropicStream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiStream } from "@earendil-works/pi-ai/api/openai-completions";
import { obj, str } from "@earendil-works/pi-schema";
import { makeSocketFetch, egressPath } from "./socket-fetch.ts";
import { startFakeUpstream, testEndpoint, TEXT_PARTS, ANTHROPIC_USAGE, OPENAI_USAGE, type FakeUpstream } from "./fake-upstream.ts";

let up: FakeUpstream;
let cleanupEndpoint: () => void;
const observed: Record<string, unknown> = { platform: process.platform, node: process.version };

before(async () => {
  const ep = testEndpoint();
  cleanupEndpoint = ep.cleanup;
  up = await startFakeUpstream(ep.endpoint);
  observed["endpoint"] = ep.endpoint;
});

after(async () => {
  await up.close();
  cleanupEndpoint();
  // Machine-readable record for docs/spikes/X1-pi-socket.md (error shapes, latency, event names).
  console.log(`X1-OBSERVED ${JSON.stringify(observed)}`);
});

const cost = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
// Real provider base URLs: pi-ai's compat auto-detection keys on baseUrl, so we keep it and rewrite in fetch.
const anthropicModel = (scenario: string): Model<"anthropic-messages"> => ({
  id: `claude-x1-${scenario}`, name: "fake", api: "anthropic-messages", provider: "anthropic", baseUrl: "https://api.anthropic.com",
  input: ["text"], cost, reasoning: false, contextWindow: 200_000, maxTokens: 4096,
});
const openaiModel = (scenario: string): Model<"openai-completions"> => ({
  id: `gpt-x1-${scenario}`, name: "fake", api: "openai-completions", provider: "openai", baseUrl: "https://api.openai.com/v1",
  input: ["text"], cost, reasoning: false, contextWindow: 128_000, maxTokens: 4096,
});
const context: Context = {
  systemPrompt: "You are a test.",
  messages: [{ role: "user", content: "Weather in Paris?", timestamp: Date.now() }],
  tools: [{ name: "get_weather", description: "Weather for a city", parameters: obj({ city: str(), units: str() }) }],
};
// The aux never holds a key; pi-ai's adapters refuse to run without one, so a placeholder is passed and stripped.
const PLACEHOLDER_KEY = "trellis-core-injects-the-key";

type Stamped = { t: number; ev: AssistantMessageEvent };
interface Api {
  name: "anthropic" | "openai";
  run(scenario: string, extra?: { signal?: AbortSignal; maxRetries?: number }): AsyncIterable<AssistantMessageEvent> & { result(): Promise<unknown> };
}
const apis: Api[] = [
  {
    name: "anthropic",
    run: (s, extra) => anthropicStream(anthropicModel(s), normalizeContext(context), {
      apiKey: PLACEHOLDER_KEY, fetch: makeSocketFetch(up.endpoint, "anthropic"), ...extra,
    }),
  },
  {
    name: "openai",
    run: (s, extra) => openaiStream(openaiModel(s), normalizeContext(context), {
      apiKey: PLACEHOLDER_KEY, fetch: makeSocketFetch(up.endpoint, "openai"), ...extra,
    }),
  },
];

async function collect(it: AsyncIterable<AssistantMessageEvent>, onEvent?: (e: AssistantMessageEvent) => void): Promise<Stamped[]> {
  const out: Stamped[] = [];
  for await (const ev of it) {
    out.push({ t: performance.now(), ev });
    onEvent?.(ev);
  }
  return out;
}

// --- socket-fetch on its own -------------------------------------------------------------------------------

test("egressPath rewrites any host to /egress/<profile>/<path>", () => {
  assert.equal(egressPath("https://api.anthropic.com/v1/messages?beta=true", "anthropic"), "/egress/anthropic/v1/messages?beta=true");
  assert.equal(egressPath("https://evil.example/v1/chat/completions", "openai"), "/egress/openai/v1/chat/completions");
  assert.throws(() => egressPath("file:///etc/passwd", "x"));
  assert.throws(() => egressPath("https://a/b", "../core"));
});

test("socket fetch: method, headers, string/bytes/stream bodies; credentials dropped; purpose added", async () => {
  const f = makeSocketFetch(up.endpoint, "web");
  const bodies: [string, BodyInit][] = [
    ["string", "hello"],
    ["bytes", new TextEncoder().encode("hello")],
    ["stream", new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("hel")); c.enqueue(new TextEncoder().encode("lo")); c.close(); } })],
  ];
  for (const [kind, body] of bodies) {
    const res = await f("https://api.example.com/raw/echo?k=1", {
      method: "PUT", body, duplex: "half",
      headers: { Authorization: "Bearer sk-live", "x-api-key": "sk-ant", "api-key": "az", "x-keep": "1" },
    } as RequestInit);
    assert.equal(res.status, 201, kind);
    assert.equal(res.headers.get("x-fake"), "yes");
    const rec = (await res.json()) as { method: string; url: string; headers: Record<string, string>; body: string };
    assert.equal(rec.method, "PUT");
    assert.equal(rec.url, "/egress/web/raw/echo?k=1");
    assert.equal(rec.body, "hello", kind);
    assert.equal(rec.headers["x-keep"], "1");
    assert.equal(rec.headers["x-trellis-purpose"], "model");
    assert.equal(rec.headers["host"], "trellis");
    for (const h of ["authorization", "x-api-key", "api-key"]) assert.equal(rec.headers[h], undefined, `${kind}: ${h} leaked`);
  }
});

test("socket fetch: body is not buffered (first chunk readable while the server holds the rest)", async () => {
  const res = await makeSocketFetch(up.endpoint, "web")("https://x/raw/gate");
  const reader = res.body!.getReader();
  const first = await reader.read(); // would hang if the response were buffered until end
  assert.equal(new TextDecoder().decode(first.value), "one");
  up.openGate();
  let rest = "";
  for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
  assert.equal(rest, "two");
});

test("socket fetch: pre-aborted signal rejects with AbortError", async () => {
  await assert.rejects(makeSocketFetch(up.endpoint, "web")("https://x/raw/echo", { signal: AbortSignal.abort() }), { name: "AbortError" });
});

// --- pi-ai adapters over the socket ------------------------------------------------------------------------

for (const api of apis) {
  test(`${api.name}: streamed text, tool call and usage over the socket`, async () => {
    const before = up.requests.length;
    const t0 = performance.now();
    const events = await collect(api.run("ok"));
    const types = events.map((e) => e.ev.type);
    observed[`${api.name}.eventTypes`] = [...new Set(types)];
    const deltas = events.filter((e) => e.ev.type === "text_delta");
    const done = events.at(-1)!;
    assert.equal(done.ev.type, "done", JSON.stringify(done.ev.type === "error" ? done.ev.error.errorMessage : done.ev));
    assert.ok(deltas.length >= 2, `text arrived in ${deltas.length} deltas`);
    // Chunk by chunk: the first delta arrives well before the end (server spaces chunks by 15 ms).
    assert.ok(done.t - deltas[0]!.t > 50, `first delta ${Math.round(done.t - deltas[0]!.t)} ms before done`);
    observed[`${api.name}.firstTokenMs`] = Math.round((deltas[0]!.t - t0) * 10) / 10;
    observed[`${api.name}.totalMs`] = Math.round((done.t - t0) * 10) / 10;
    assert.equal(deltas.map((d) => (d.ev as { delta: string }).delta).join(""), TEXT_PARTS.join(""));

    if (done.ev.type !== "done") throw new Error("unreachable");
    const msg = done.ev.message;
    assert.equal(done.ev.reason, "toolUse");
    const call = msg.content.find((c) => c.type === "toolCall");
    assert.ok(call && call.type === "toolCall");
    assert.equal(call.name, "get_weather");
    assert.deepEqual(call.arguments, { city: "Paris", units: "c" });
    assert.ok(types.includes("toolcall_delta"));

    const u = msg.usage;
    observed[`${api.name}.usage`] = u;
    if (api.name === "anthropic") {
      assert.equal(u.input, ANTHROPIC_USAGE.input_tokens);
      assert.equal(u.output, ANTHROPIC_USAGE.output_tokens);
      assert.equal(u.cacheRead, ANTHROPIC_USAGE.cache_read_input_tokens);
      assert.equal(u.cacheWrite, ANTHROPIC_USAGE.cache_creation_input_tokens);
    } else {
      assert.equal(u.cacheRead, OPENAI_USAGE.prompt_tokens_details.cached_tokens);
      assert.equal(u.input, OPENAI_USAGE.prompt_tokens - OPENAI_USAGE.prompt_tokens_details.cached_tokens);
      assert.equal(u.output, OPENAI_USAGE.completion_tokens);
      assert.equal(u.cacheWrite, 0);
    }
    assert.equal(u.totalTokens, u.input + u.output + u.cacheRead + u.cacheWrite);
    assert.ok(u.cost.total > 0);

    const reqs = up.requests.slice(before);
    assert.equal(reqs.length, 1);
    const rec = reqs[0]!;
    assert.equal(rec.url.split("?")[0], api.name === "anthropic" ? "/egress/anthropic/v1/messages" : "/egress/openai/v1/chat/completions");
    assert.equal(rec.headers["x-trellis-purpose"], "model");
    for (const h of ["authorization", "x-api-key", "api-key"]) assert.equal(rec.headers[h], undefined, `${h} reached upstream`);
    assert.ok(!JSON.stringify(rec.headers).includes(PLACEHOLDER_KEY), "key placeholder leaked in a header");
    assert.ok(!rec.body.includes(PLACEHOLDER_KEY));
    observed[`${api.name}.requestHeaders`] = Object.keys(rec.headers).sort();
    assert.equal(JSON.parse(rec.body).stream, true);
  });

  test(`${api.name}: abort mid-stream ends the stream within 200 ms`, async () => {
    const before = up.requests.length;
    const ac = new AbortController();
    let abortedAt = 0;
    const events = await collect(api.run("slow", { signal: ac.signal }), (ev) => {
      if (ev.type === "text_delta" && abortedAt === 0) {
        abortedAt = performance.now();
        ac.abort();
      }
    });
    const end = events.at(-1)!;
    const ms = end.t - abortedAt;
    observed[`${api.name}.abortMs`] = Math.round(ms * 10) / 10;
    assert.equal(end.ev.type, "error");
    if (end.ev.type !== "error") throw new Error("unreachable");
    assert.equal(end.ev.reason, "aborted");
    observed[`${api.name}.abortError`] = end.ev.error.errorMessage;
    assert.ok(ms < 200, `stream ended ${ms} ms after abort`);
    // The upstream sees the connection go away (the core proxy then cancels its upstream request).
    const rec = up.requests[before]!;
    for (let i = 0; i < 40 && !rec.closedEarly; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(rec.closedEarly, true);
  });

  for (const scenario of ["429", "401", "cut"] as const) {
    test(`${api.name}: ${scenario} surfaces as a pi-ai error event`, async () => {
      const events = await collect(api.run(scenario));
      const end = events.at(-1)!;
      assert.equal(end.ev.type, "error");
      if (end.ev.type !== "error") throw new Error("unreachable");
      assert.equal(end.ev.reason, "error");
      const msg = end.ev.error;
      assert.equal(msg.stopReason, "error");
      observed[`${api.name}.${scenario}`] = { errorMessage: msg.errorMessage, sawStart: events.some((e) => e.ev.type === "start"), partialText: msg.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("") };
      if (scenario === "cut") {
        assert.ok(events.some((e) => e.ev.type === "text_delta"), "partial text before the cut");
        assert.match(msg.errorMessage ?? "", /terminated|ended|closed|aborted/i);
      } else {
        assert.match(msg.errorMessage ?? "", new RegExp(`^${scenario}\\b`));
      }
    });
  }

  test(`${api.name}: 429 with retry-after: 1 is retried after ~1 s when maxRetries > 0`, async () => {
    const t0 = performance.now();
    const events = await collect(api.run("429-once", { maxRetries: 1 }));
    const ms = performance.now() - t0;
    observed[`${api.name}.retryAfterMs`] = Math.round(ms);
    assert.equal(events.at(-1)!.ev.type, "done");
    assert.ok(ms >= 950, `retried after ${ms} ms`);
  });
}

for (const api of apis) {
  test(`${api.name}: warm first-token latency over the socket (10 runs)`, async () => {
    const samples: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      let first = 0;
      const events = await collect(api.run("fast"), (ev) => {
        if (ev.type === "text_delta" && first === 0) first = performance.now();
      });
      assert.equal(events.at(-1)!.ev.type, "done");
      samples.push(first - t0);
    }
    samples.sort((a, b) => a - b);
    const r = (x: number) => Math.round(x * 100) / 100;
    observed[`${api.name}.warmFirstTokenMs`] = { min: r(samples[0]!), median: r(samples[5]!), max: r(samples[9]!) };
    assert.ok(samples[5]! < 50, `median first token ${samples[5]} ms`);
  });
}
