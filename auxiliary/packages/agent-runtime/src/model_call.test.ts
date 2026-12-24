// K35 (K34): a model reply cut at 120 s gets its own retries. The retry budget (MAX_PROVIDER_RETRIES) is per model request,
// not per turn: once the model answered in between, a later cut starts counting again. Real executeWithRetryAndFallback and
// classifyProviderError; only the agent (the model stream) is a fake that fails or answers on a script.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import os from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { MAX_PROVIDER_RETRIES } from "./errors.ts";
import { AgentRuntime } from "./loop.ts";
import { executeWithRetryAndFallback, modelStream, sanitizeFusedMessage, ZERO_USAGE } from "./model_call.ts";
import type { ActiveTurnState, SessionEntry } from "./session_store.ts";
import { PERMIT_ALL, RPC_UNHANDLED, startFakeCoreAndUpstream, testEndpoint, type RecordedUpstreamRequest, type StoredLedgerEvent } from "./test-harness.ts";
import { toPiModel, type AgentProfile, type CatalogModel } from "./types.ts";

const assistant = (stopReason: string, errorMessage?: string) =>
  ({ role: "assistant", content: [], api: "anthropic-messages", provider: "p", model: "m1", stopReason, ...(errorMessage ? { errorMessage } : {}), timestamp: 0 }) as unknown as AssistantMessage;

/** One model call of the fake agent: what the transcript gains, and the last assistant message the turn sees. */
type Step = "cut" | "answer" | "answer-then-cut";

function rig(steps: Step[]) {
  const messages: AssistantMessage[] = [assistant("stop")]; // an answer from an earlier turn
  const calls: string[] = [];
  const turn = {
    turnId: "t1",
    sessionId: "s1",
    effectiveModel: { id: "m1", provider: "p", context_window: 100_000 },
    abortController: new AbortController(),
    lastResponseMeta: { status: 503, headers: new Headers() },
  } as unknown as ActiveTurnState;
  const run = (kind: string) => {
    calls.push(kind);
    const step = steps.shift();
    assert.ok(step, "the turn made a model call the script did not plan");
    if (step !== "cut") messages.push(assistant(step === "answer" ? "stop" : "toolUse"));
    if (step !== "answer") messages.push(assistant("error", "503 service unavailable"));
    turn.lastAssistantMsg = messages.at(-1);
  };
  const session = {
    agent: {
      state: {
        get messages() {
          return messages;
        },
        set messages(next: AssistantMessage[]) {
          messages.splice(0, messages.length, ...next);
        },
      },
      prompt: async () => run("prompt"),
      continue: async () => run("continue"),
    },
  } as unknown as SessionEntry;
  const rt = { profile: { model: "m1" }, catalog: [], retryBackoffsMs: [1, 1, 1], appendLedger: async () => {} } as unknown as AgentRuntime;
  return { rt, session, turn, calls };
}

test("K35 (a): a cut after the model answered in between starts a new retry count; the turn survives", async () => {
  // cut, cut (2 retries), then the model answers a step and is cut again (count restarts), cut, cut (2 more), then it finishes
  const r = rig(["cut", "cut", "answer-then-cut", "cut", "cut", "answer"]);
  await executeWithRetryAndFallback(r.rt, r.session, r.turn, "click e32");
  assert.equal(r.turn.stop, undefined, "the turn was not ended");
  assert.deepEqual(r.calls, ["prompt", "continue", "continue", "continue", "continue", "continue"]);
});

test("K35 (a): more cuts than the budget with no answer between still end the turn in error (positive control)", async () => {
  const r = rig(Array.from({ length: MAX_PROVIDER_RETRIES + 1 }, () => "cut" as Step));
  await executeWithRetryAndFallback(r.rt, r.session, r.turn, "click e32");
  assert.equal(r.turn.stop?.kind, "error");
  assert.equal(r.calls.length, MAX_PROVIDER_RETRIES + 1);
});

test("K35 (a): an answer long before does not give a fresh budget: the count restarts only when the model answered since the last failure", async () => {
  // answer-then-cut resets once; then three cuts in a row use the budget and the fourth ends the turn
  const r = rig(["cut", "answer-then-cut", "cut", "cut", "cut"]);
  await executeWithRetryAndFallback(r.rt, r.session, r.turn, "click e32");
  assert.equal(r.turn.stop?.kind, "error");
  assert.equal(r.calls.length, 5);
});

// K37 & K36 tests (real AgentRuntime + startFakeCoreAndUpstream + local socket proxy in front of fake.coreEndpoint).

const DEEPSEEK_MODEL: CatalogModel = {
  id: "deepseek-v4-flash-0731",
  provider: "deepseek",
  api: "openai-completions",
  egress_profile: "openai",
  context_window: 1_000_000,
  max_output: 65_536,
  cost: { input: 0.3, output: 1.2, cache_read: 0.03, cache_write: 0 },
  capabilities: ["tools", "reasoning"],
};

const ANTHROPIC_MODEL: CatalogModel = {
  id: "claude-test",
  provider: "anthropic",
  api: "anthropic-messages",
  egress_profile: "anthropic",
  context_window: 200_000,
  max_output: 64_000,
  cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
  capabilities: ["tools"],
};

const K37_CATALOG: CatalogModel[] = [DEEPSEEK_MODEL, ANTHROPIC_MODEL];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function writeSse(res: ServerResponse, event: string | undefined, data: unknown): void {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  res.write(`${event ? `event: ${event}\n` : ""}data: ${payload}\n\n`);
}

type ProxySseScript = (res: ServerResponse, req: RecordedUpstreamRequest, alive: () => boolean) => Promise<void>;

async function startEgressProxy(targetEndpoint: string) {
  const ep = testEndpoint("trellis-k37-proxy");
  const requests: RecordedUpstreamRequest[] = [];
  const scripts: ProxySseScript[] = [];
  const sockets = new Set<net.Socket>();

  const httpServer = http.createServer({ keepAlive: false }, (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks);
      const url = req.url ?? "";
      const method = (req.method ?? "").toUpperCase();
      const isModelPost = method === "POST" && url.startsWith("/egress/");
      let rec: RecordedUpstreamRequest | undefined;
      let open = true;
      if (isModelPost) {
        const body = rawBody.toString("utf8");
        let parsedBody: Record<string, unknown> | undefined;
        try {
          parsedBody = JSON.parse(body || "{}") as Record<string, unknown>;
        } catch {
          parsedBody = undefined;
        }
        rec = { method, url, headers: { ...req.headers }, body, parsedBody };
        requests.push(rec);
        res.on("close", () => {
          if (!res.writableFinished && rec) rec.closedEarly = true;
          open = false;
        });
        const script = scripts.shift();
        if (script) {
          void script(res, rec, () => open).catch(() => {
            if (!res.destroyed) res.destroy();
          });
          return;
        }
      }

      const fwdHeaders: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        const lk = k.toLowerCase();
        if (v === undefined || lk === "connection" || lk === "content-length") continue;
        fwdHeaders[k] = v;
      }
      if (rawBody.length > 0) fwdHeaders["content-length"] = String(rawBody.length);
      const upReq = http.request({ socketPath: targetEndpoint, method: req.method, path: url, headers: fwdHeaders }, (upRes) => {
        const outHeaders: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(upRes.headers)) {
          if (v !== undefined && k.toLowerCase() !== "transfer-encoding") outHeaders[k] = v;
        }
        res.writeHead(upRes.statusCode ?? 502, outHeaders);
        upRes.on("data", (c: Buffer) => res.write(c));
        upRes.on("end", () => res.end());
        upRes.on("error", () => res.destroy());
      });
      res.on("close", () => {
        if (!res.writableFinished) upReq.destroy();
      });
      upReq.on("error", (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: "E_PROVIDER", message: err.message, retryable: false } }));
        } else {
          res.destroy();
        }
      });
      upReq.end(rawBody);
    });
  });

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    const onData = (chunk: Buffer) => {
      socket.removeListener("data", onData);
      const trimmed = chunk.toString("utf8").trimStart();
      if (trimmed.startsWith("{")) {
        const target = net.createConnection({ path: targetEndpoint });
        sockets.add(target);
        target.once("close", () => sockets.delete(target));
        const destroyBoth = () => {
          socket.destroy();
          target.destroy();
        };
        socket.once("error", destroyBoth);
        target.once("error", destroyBoth);
        socket.once("close", () => target.destroy());
        target.once("close", () => socket.destroy());
        target.write(chunk);
        socket.pipe(target);
        target.pipe(socket);
        return;
      }
      socket.unshift(chunk);
      httpServer.emit("connection", socket);
    };
    socket.on("data", onData);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(ep.endpoint, () => resolve());
  });

  return {
    endpoint: ep.endpoint,
    requests,
    enqueueSse(script: ProxySseScript) {
      scripts.push(script);
    },
    async close() {
      for (const s of sockets) s.destroy();
      httpServer.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      ep.cleanup();
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function createRuntimeHarness(profileOverrides: Record<string, unknown> = {}, catalog: CatalogModel[] = K37_CATALOG) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-k37-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-k37-home-"));
  writeFileSync(join(workspace, "a.txt"), "alpha\n", "utf8");
  writeFileSync(join(workspace, "b.txt"), "beta\n", "utf8");
  writeFileSync(join(workspace, "c.txt"), "gamma\n", "utf8");

  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-k37" });
  const proxy = await startEgressProxy(fake.coreEndpoint);
  const profile = {
    persona: "You are a test agent.",
    role: "worker",
    model: "deepseek/deepseek-v4-flash-0731",
    toolsets: ["files"],
    caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
    ...profileOverrides,
  } as AgentProfile;

  const core = new CoreClient({ endpoint: proxy.endpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(proxy.endpoint)]);
  auxBus.onHello(() => ({ profile, catalog }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    coreEndpoint: proxy.endpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    retryBackoffsMs: [5, 5, 5],
  });

  const cleanup = async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await proxy.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  };
  cleanups.push(cleanup);

  const runTurn = (p: { session_id: string; turn_id: string; text: string; model?: string }) =>
    auxBus.call<{ stop_reason: string; text?: string; usage: unknown }>("turn.run", p);
  const ledgerEvents = (kind: string) => fake.ledgerEvents.filter((e) => e.kind === kind);

  return { workspace, home, fake, proxy, auxBus, core, bus, runtime, runTurn, ledgerEvents };
}

type ContentBlock = { type?: string; text?: string; id?: string; name?: string; arguments?: Record<string, unknown> };

function assistantBlocks(ev: StoredLedgerEvent): ContentBlock[] {
  const p = ev.payload as { content?: ContentBlock[] };
  return Array.isArray(p.content) ? p.content : [];
}

function assistantText(ev: StoredLedgerEvent): string {
  return assistantBlocks(ev)
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text!)
    .join("");
}

function openAiDeltaStream(opts: {
  preText: string;
  toolCall?: { id: string; name: string; arguments: Record<string, unknown> };
  /** K39: more complete calls after `toolCall`, before the runaway text. */
  moreCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  /** K44: optional assistant text content emitted between the first call and subsequent calls. */
  betweenCallContent?: string;
  /** K39: send only the first half of the first call's arguments (a call still being written when the guard fires). */
  cutArguments?: boolean;
  /** K44: send only the first half of the last call's arguments. */
  cutLastArguments?: boolean;
  postDeltas: Array<Record<string, unknown>>;
  holdOpenMs?: number;
}): ProxySseScript {
  return async (res, req, alive) => {
    const model = String(req.parsedBody?.model ?? "deepseek-v4-flash-0731");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-request-id": "req_proxy_oai" });
    const base = { id: `chatcmpl-${randomBytes(4).toString("hex")}`, object: "chat.completion.chunk", created: 1763700000, model };
    const chunk = (delta: Record<string, unknown>, finish_reason: string | null = null) =>
      writeSse(res, undefined, { ...base, choices: [{ index: 0, delta, logprobs: null, finish_reason }] });

    chunk({ role: "assistant", content: "" });
    chunk({ content: opts.preText });
    await sleep(5);
    if (!alive()) return;

    const calls = opts.toolCall ? [opts.toolCall, ...(opts.moreCalls ?? [])] : [];
    for (const [index, call] of calls.entries()) {
      const argsJson = JSON.stringify(call.arguments);
      const cutThis = (opts.cutArguments && index === 0) || (opts.cutLastArguments && index === calls.length - 1);
      chunk({ tool_calls: [{ index, id: call.id, type: "function", function: { name: call.name, arguments: "" } }] });
      chunk({ tool_calls: [{ index, function: { arguments: cutThis ? argsJson.slice(0, Math.ceil(argsJson.length / 2)) : argsJson } }] });
      await sleep(5);
      if (!alive()) return;
      if (index === 0 && opts.betweenCallContent !== undefined) {
        chunk({ content: opts.betweenCallContent });
        await sleep(5);
        if (!alive()) return;
      }
    }

    for (const delta of opts.postDeltas) {
      if (!alive()) return;
      chunk(delta);
      await sleep(5);
    }

    const holdSteps = Math.ceil((opts.holdOpenMs ?? 500) / 10);
    for (let i = 0; i < holdSteps && alive(); i++) {
      await sleep(10);
    }
    if (!alive()) return;

    chunk({}, opts.toolCall ? "tool_calls" : "stop");
    writeSse(res, undefined, { ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 0 } } });
    writeSse(res, undefined, "[DONE]");
    res.end();
  };
}

test("K37 (a) (i) + K39: deepseek cryptocurrency chunk after a complete tool call cuts Stream 1 early, logs loop guard_notice, and keeps the first call", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "I'll search for Bangkok in the OSIRIS Search places box. Let me open the Search panel.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      postDeltas: [
        { content: '\n\n\ncryptocurrencyThe Search panel is open with the Search places box (e833) focused. I\'ll type "Bangkok" and press Enter.\n\n' },
      ],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Bangkok search panel opened."] });

  const res = await h.runTurn({ session_id: "s-k37-a1", turn_id: "t-k37-a1", text: "Search for Bangkok in the places panel" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "I'll search for Bangkok in the OSIRIS Search places box. Let me open the Search panel.");
  assert.deepEqual(
    assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["call_1"],
  );
  assert.equal(assistantText(msgs[1]!), "Bangkok search panel opened.");

  const guards = h.ledgerEvents("guard_notice");
  assert.equal(guards.length, 1);
  const gp = guards[0]!.payload as { kind?: unknown; detail?: unknown };
  assert.equal(gp.kind, "loop");
  assert.equal(typeof gp.detail, "string");
  assert.ok((gp.detail as string).length > 0);
});

for (const variant of [
  {
    name: "nope",
    postDeltas: [{ content: "\n\n\nnope\nThe Search panel is open. I'll type Bangkok.\n\n" }],
    keptText: "Opening Search panel to check the file.",
    retryText: "Clean reply after nope.",
  },
  {
    name: "turns",
    postDeltas: [{ content: "\n\n\nturns\nThe Search panel is open. I'll type Bangkok.\n\n" }],
    keptText: "Opening Search panel to check the file.",
    retryText: "Clean reply after turns.",
  },
  {
    name: "tool_result",
    postDeltas: [{ content: '\n\n\ntool_result\n{"content":"alpha"}\n\n' }],
    keptText: "Opening Search panel to check the file.",
    retryText: "Clean reply after tool_result.",
  },
  {
    name: "thinking-then-content",
    postDeltas: [
      { reasoning_content: "Checking the dropdown after opening Search." },
      { content: "\n\n\ncryptocurrencyThe dropdown shows Bangkok." },
    ],
    keptText: "Opening Search panel to check the file.",
    retryText: "Clean reply after thinking-then-content.",
  },
  {
    name: "3x repeated block after tool call",
    postDeltas: [
      { content: "\n\nThe Search panel is open." },
      { content: "\n\nThe Search panel is open." },
      { content: "\n\nThe Search panel is open." },
    ],
    keptText: "Opening Search panel to check the file.",
    retryText: "Clean reply after repeat.",
  },
]) {
  test(`K37 (a) (ii) + K39: deepseek ${variant.name} cuts Stream 1 early, logs 1 guard_notice, and keeps the first call`, async () => {
    const h = await createRuntimeHarness();
    h.proxy.enqueueSse(
      openAiDeltaStream({
        preText: "Opening Search panel to check the file.",
        toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
        postDeltas: variant.postDeltas,
        holdOpenMs: 500,
      }),
    );
    h.fake.enqueueStep({ type: "openai_text", chunks: [variant.retryText] });

    const res = await h.runTurn({
      session_id: `s-k37-${variant.name}`,
      turn_id: `t-k37-${variant.name}`,
      text: "Check the file in the search panel",
    });
    await sleep(10);

    assert.equal(res.stop_reason, "end");
    assert.equal(h.proxy.requests.length, 2);
    assert.equal(h.proxy.requests[0]?.closedEarly, true);
    assert.equal(h.ledgerEvents("tool_call").length, 1);
    assert.equal(h.ledgerEvents("tool_result").length, 1);

    const guards = h.ledgerEvents("guard_notice");
    assert.equal(guards.length, 1);
    assert.equal((guards[0]!.payload as { kind?: unknown }).kind, "loop");

    const msgs = h.ledgerEvents("assistant_msg");
    assert.equal(msgs.length, 2);
    assert.equal(assistantText(msgs[0]!), variant.keptText);
    assert.equal(assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").length, 1);
    assert.equal(assistantText(msgs[1]!), variant.retryText);
  });
}

test("K37 (a) (iii) + K44: anthropic multi-tool stream with prose after first tool call cuts early, logs 1 guard_notice, and executes only tu-1", async () => {
  const h = await createRuntimeHarness({ model: "claude-test" });
  h.proxy.enqueueSse(async (res, req, alive) => {
    const model = String(req.parsedBody?.model ?? "claude-test");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_pos_ant" });
    writeSse(res, "message_start", {
      type: "message_start",
      message: {
        id: "msg_pos_1",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });

    const blocks: Array<{ kind: "text"; text: string } | { kind: "tool"; id: string; path: string }> = [
      { kind: "text", text: "Opening Search panel." },
      { kind: "tool", id: "tu-1", path: "a.txt" },
      { kind: "text", text: "Now checking the second file." },
      { kind: "tool", id: "tu-2", path: "b.txt" },
      { kind: "text", text: "And checking the third file." },
      { kind: "tool", id: "tu-3", path: "c.txt" },
    ];

    for (const [idx, b] of blocks.entries()) {
      if (!alive()) return;
      if (b.kind === "text") {
        writeSse(res, "content_block_start", { type: "content_block_start", index: idx, content_block: { type: "text", text: "" } });
        writeSse(res, "content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "text_delta", text: b.text } });
        writeSse(res, "content_block_stop", { type: "content_block_stop", index: idx });
      } else {
        writeSse(res, "content_block_start", { type: "content_block_start", index: idx, content_block: { type: "tool_use", id: b.id, name: "read_file", input: {} } });
        writeSse(res, "content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "input_json_delta", partial_json: JSON.stringify({ path: b.path }) } });
        writeSse(res, "content_block_stop", { type: "content_block_stop", index: idx });
      }
      await sleep(5);
    }
    for (let i = 0; i < 50 && alive(); i++) await sleep(10);
    if (!alive()) return;

    writeSse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { input_tokens: 100, output_tokens: 45, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    writeSse(res, "message_stop", { type: "message_stop" });
    res.end();
  });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["First file checked."] });

  const res = await h.runTurn({ session_id: "s-k37-pos", turn_id: "t-k37-pos", text: "Check all three workspace files" });
  await sleep(10);
  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  const toolCalls = h.ledgerEvents("tool_call");
  assert.equal(toolCalls.length, 1);
  assert.equal((toolCalls[0]!.payload as { tool_call_id?: unknown }).tool_call_id, "tu-1");
  assert.equal(h.ledgerEvents("tool_result").length, 1);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  const firstBlocks = assistantBlocks(msgs[0]!);
  assert.deepEqual(
    firstBlocks.filter((b) => b.type === "text").map((b) => b.text),
    ["Opening Search panel."],
  );
  assert.deepEqual(
    firstBlocks.filter((b) => b.type === "toolCall").map((b) => b.id),
    ["tu-1"],
  );
  assert.equal(assistantText(msgs[1]!), "First file checked.");
});

test("K37 (b) + K44: reply with 2 tool calls keeps and executes only tc-1", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "I'll read the first file.",
      toolCall: { id: "tc-1", name: "read_file", arguments: { path: "a.txt" } },
      betweenCallContent: '\n\n\ncryptocurrencyThe file a.txt has "alpha".\n\n\ncryptocurrencyDone.',
      moreCalls: [{ id: "tc-2", name: "read_file", arguments: { path: "b.txt" } }],
      postDeltas: [],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Read a.txt."] });

  const res = await h.runTurn({ session_id: "s-k37-b1", turn_id: "t-k37-b1", text: "Read the workspace files in order" });
  await sleep(10);
  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests[0]?.closedEarly, true);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "I'll read the first file.");
  const firstCalls = assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall");
  assert.equal(firstCalls.length, 1);
  assert.equal(firstCalls[0]!.id, "tc-1");

  const toolCalls = h.ledgerEvents("tool_call");
  assert.equal(toolCalls.length, 1);
  assert.equal((toolCalls[0]!.payload as { tool_call_id?: unknown }).tool_call_id, "tc-1");
  assert.equal(h.ledgerEvents("tool_result").length, 1);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);
  assert.equal(assistantText(msgs[1]!), "Read a.txt.");
});

test("K37 (b): normal multi-call reply without fused signature is stored whole with both tool calls", async () => {
  const h = await createRuntimeHarness();
  h.fake.enqueueStep({
    type: "openai_tool_calls",
    textBefore: ["I'll read both files to compare them."],
    calls: [
      { id: "tc-1", name: "read_file", arguments: { path: "a.txt" } },
      { id: "tc-2", name: "read_file", arguments: { path: "b.txt" } },
    ],
  });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Both files read."] });

  const res = await h.runTurn({ session_id: "s-k37-b2", turn_id: "t-k37-b2", text: "Compare both workspace files" });
  assert.equal(res.stop_reason, "end");

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "I'll read both files to compare them.");
  assert.deepEqual(
    assistantBlocks(msgs[0]!)
      .filter((b) => b.type === "toolCall")
      .map((b) => b.id),
    ["tc-1", "tc-2"],
  );
  assert.equal(h.ledgerEvents("tool_call").length, 2);
  assert.equal(h.ledgerEvents("tool_result").length, 2);
  assert.equal(h.ledgerEvents("guard_notice").length, 0);
  assert.equal(assistantText(msgs[1]!), "Both files read.");
});

test("K39 (b) + K44: guard cut after TWO complete parallel calls keeps both calls", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "I'll read both files.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      moreCalls: [{ id: "call_2", name: "read_file", arguments: { path: "b.txt" } }],
      postDeltas: [{ content: "\n\n\ncryptocurrencyThe Search panel is open with the Search places box focused.\n\n" }],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Read both files."] });

  const res = await h.runTurn({ session_id: "s-k39-b", turn_id: "t-k39-b", text: "Read both workspace files" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  const toolCalls = h.ledgerEvents("tool_call");
  assert.equal(toolCalls.length, 2);
  assert.deepEqual(
    toolCalls.map((e) => (e.payload as { tool_call_id?: unknown }).tool_call_id),
    ["call_1", "call_2"],
  );
  assert.equal(h.ledgerEvents("tool_result").length, 2);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "I'll read both files.");
  assert.deepEqual(
    assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["call_1", "call_2"],
  );
  assert.equal(assistantText(msgs[1]!), "Read both files.");
});

test("K39 (c): positive control: guard cut while the first call is still being written errors and retries, nothing half-parsed runs", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "I'll read the file.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      cutArguments: true,
      postDeltas: [{ content: "\n\n\ncryptocurrencyThe Search panel is open with the Search places box focused.\n\n" }],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Clean reply after the cut call."] });

  const res = await h.runTurn({ session_id: "s-k39-c", turn_id: "t-k39-c", text: "Read the workspace file" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("tool_call").length, 0);
  assert.equal(h.ledgerEvents("tool_result").length, 0);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);
  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 1);
  assert.equal(assistantText(msgs[0]!), "Clean reply after the cut call.");
});

test("K39 (a): anthropic stream: guard cut after a call that ended (toolcall_end) keeps text and that call, stop reason toolUse", async () => {
  const h = await createRuntimeHarness({ model: "claude-test" });
  h.proxy.enqueueSse(async (res, req, alive) => {
    const model = String(req.parsedBody?.model ?? "claude-test");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_k39_ant" });
    writeSse(res, "message_start", {
      type: "message_start",
      message: {
        id: "msg_k39_1",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
    writeSse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    writeSse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Opening the Search panel." } });
    writeSse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    writeSse(res, "content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu-1", name: "read_file", input: {} } });
    writeSse(res, "content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ path: "a.txt" }) } });
    writeSse(res, "content_block_stop", { type: "content_block_stop", index: 1 });
    writeSse(res, "content_block_start", { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } });
    await sleep(5);
    writeSse(res, "content_block_delta", {
      type: "content_block_delta",
      index: 2,
      delta: { type: "text_delta", text: "\n\n\ncryptocurrencyThe Search panel is open with the Search places box focused.\n\n" },
    });
    for (let i = 0; i < 50 && alive(); i++) await sleep(10);
    if (!alive()) return;
    writeSse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { input_tokens: 100, output_tokens: 45, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    writeSse(res, "message_stop", { type: "message_stop" });
    res.end();
  });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Panel opened."] });

  const res = await h.runTurn({ session_id: "s-k39-a", turn_id: "t-k39-a", text: "Open the Search panel" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);
  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "Opening the Search panel.");
  assert.deepEqual(
    assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["tu-1"],
  );
  assert.equal(assistantText(msgs[1]!), "Panel opened.");
});

test("K39 (d): a normal openai reply with 3 calls in a row is stored whole, no guard notice", async () => {
  const h = await createRuntimeHarness();
  h.fake.enqueueStep({
    type: "openai_tool_calls",
    textBefore: ["I'll read the three files."],
    calls: [
      { id: "tc-1", name: "read_file", arguments: { path: "a.txt" } },
      { id: "tc-2", name: "read_file", arguments: { path: "b.txt" } },
      { id: "tc-3", name: "read_file", arguments: { path: "c.txt" } },
    ],
  });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["All three read."] });

  const res = await h.runTurn({ session_id: "s-k39-d", turn_id: "t-k39-d", text: "Read the three workspace files" });
  assert.equal(res.stop_reason, "end");
  assert.equal(h.ledgerEvents("guard_notice").length, 0);
  assert.equal(h.ledgerEvents("tool_result").length, 3);
  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.deepEqual(
    assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["tc-1", "tc-2", "tc-3"],
  );
});

test("K36 (c): default agent turn sends the catalog max_output as max_tokens for deepseek and anthropic-messages", async () => {
  const hDeep = await createRuntimeHarness({ model: "deepseek/deepseek-v4-flash-0731" });
  hDeep.fake.enqueueStep({ type: "openai_text", chunks: ["ok"] });
  const r1 = await hDeep.runTurn({ session_id: "s-k36-d", turn_id: "t-k36-d", text: "Say ok for deepseek" });
  assert.equal(r1.stop_reason, "end");
  assert.equal(hDeep.proxy.requests[0]?.parsedBody?.max_tokens, 65_536);

  const hAnt = await createRuntimeHarness({ model: "claude-test" });
  hAnt.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
  const r2 = await hAnt.runTurn({ session_id: "s-k36-a", turn_id: "t-k36-a", text: "Say ok for anthropic" });
  assert.equal(r2.stop_reason, "end");
  assert.equal(hAnt.proxy.requests[0]?.parsedBody?.max_tokens, 64_000);
});

test("K36 (c): profile max_output overrides default 8192 cap on upstream request", async () => {
  const h = await createRuntimeHarness({ model: "deepseek/deepseek-v4-flash-0731", max_output: 16_384 });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["ok"] });
  const res = await h.runTurn({ session_id: "s-k36-p", turn_id: "t-k36-p", text: "Say ok with profile max_output" });
  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests[0]?.parsedBody?.max_tokens, 16_384);
});

test("K36 (c): explicit modelStream call with maxTokens 65536 preserves 65536", async () => {
  const h = await createRuntimeHarness({ model: "deepseek/deepseek-v4-flash-0731" });
  await h.auxBus.call("session.warm", { session_id: "s-k36-compact" });
  const entry = h.runtime.sessions.get("s-k36-compact");
  assert.ok(entry);

  h.fake.enqueueStep({ type: "openai_text", chunks: ["Summary."] });
  const stream = modelStream(
    h.runtime,
    entry,
    toPiModel(DEEPSEEK_MODEL),
    { messages: [{ role: "user", content: "Summarize the session.", timestamp: Date.now() }] },
    { maxTokens: 65_536 },
  );
  const msg = await stream.result();
  assert.equal(msg.stopReason, "stop");
  assert.equal(h.proxy.requests[0]?.parsedBody?.max_tokens, 65_536);
});

// V13F: a length stop with no text and no call

const V13F_THINKING = "Let me expand those events. ";
const V13F_NUDGE = "Your last reply ran out of room while thinking. Answer the owner now in plain text, briefly, from what you already read.";
const V13F_NO_ANSWER = "No answer: the model ran out of output room. Ask again, or try a shorter question.";

function openAiReply(deltas: Array<Record<string, unknown>>, finish: string): ProxySseScript {
  return async (res, req) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-request-id": "req_v13f" });
    const base = { id: `chatcmpl-${randomBytes(4).toString("hex")}`, object: "chat.completion.chunk", created: 1763700000, model: String(req.parsedBody?.model) };
    for (const delta of [{ role: "assistant", content: "" }, ...deltas]) {
      writeSse(res, undefined, { ...base, choices: [{ index: 0, delta, logprobs: null, finish_reason: null }] });
    }
    writeSse(res, undefined, { ...base, choices: [{ index: 0, delta: {}, logprobs: null, finish_reason: finish }] });
    writeSse(res, undefined, "[DONE]");
    res.end();
  };
}

const thinkingOnlyLength = () =>
  openAiReply([...Array.from({ length: 5 }, () => ({ reasoning_content: V13F_THINKING })), { content: "  \n" }], "length");

function assertNoV13fLines(h: Awaited<ReturnType<typeof createRuntimeHarness>>): void {
  for (const r of h.proxy.requests) assert.ok(!r.body.includes("ran out of room while thinking"));
  assert.ok(!h.ledgerEvents("assistant_msg").some((e) => assistantText(e).includes(V13F_NO_ANSWER)));
}

test("V13F (A1): a thinking-only length stop is asked once more for a plain answer, without the thinking", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(thinkingOnlyLength());
  h.proxy.enqueueSse(openAiReply([{ content: "Three incidents today." }], "stop"));

  const res = await h.runTurn({ session_id: "s-v13f-a1", turn_id: "t-v13f-a1", text: "What happened today?" });

  assert.equal(h.proxy.requests.length, 2);
  const second = h.proxy.requests[1]!;
  const last = (second.parsedBody?.messages as Array<{ role: string; content: string | ContentBlock[] }>).at(-1)!;
  assert.equal(last.role, "user");
  assert.equal(typeof last.content === "string" ? last.content : last.content.map((b) => b.text ?? "").join(""), V13F_NUDGE);
  assert.ok(!second.body.includes(V13F_THINKING.trim()));
  assert.equal(res.stop_reason, "end");
  const texts = h.ledgerEvents("assistant_msg").map(assistantText);
  assert.equal(texts.at(-1), "Three incidents today.");
  assert.ok(!texts.some((t) => t.includes(V13F_NO_ANSWER)));
});

test("V13F (B1): two thinking-only length stops end the turn with the fixed line, no third request", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(thinkingOnlyLength());
  h.proxy.enqueueSse(thinkingOnlyLength());
  h.proxy.enqueueSse(openAiReply([{ content: "A third request must not happen." }], "stop"));

  const res = await h.runTurn({ session_id: "s-v13f-b1", turn_id: "t-v13f-b1", text: "What happened today?" });

  assert.equal(h.proxy.requests.length, 2);
  assert.equal(res.stop_reason, "end");
  const closing = h.ledgerEvents("assistant_msg").at(-1);
  assert.ok(closing);
  assert.equal(assistantText(closing), V13F_NO_ANSWER);
});

test("V13F (C1): a length stop with text is left alone", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(openAiReply([{ content: "Partial answer" }], "length"));

  const res = await h.runTurn({ session_id: "s-v13f-c1", turn_id: "t-v13f-c1", text: "What happened today?" });

  assert.equal(h.proxy.requests.length, 1);
  assert.equal(res.stop_reason, "end");
  assert.equal(h.ledgerEvents("assistant_msg").map(assistantText).at(-1), "Partial answer");
  assertNoV13fLines(h);
});

test("V13F (C2): a length stop with a tool call keeps pi's own retry, no nudge", async () => {
  const h = await createRuntimeHarness();
  const call = { index: 0, id: "call_cut", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) } };
  h.proxy.enqueueSse(openAiReply([{ tool_calls: [call] }], "length"));
  h.proxy.enqueueSse(openAiReply([{ content: "Answer after the cut call." }], "stop"));

  const res = await h.runTurn({ session_id: "s-v13f-c2", turn_id: "t-v13f-c2", text: "Read a.txt" });

  assert.equal(h.proxy.requests.length, 2);
  assert.match(h.proxy.requests[1]!.body, /call_cut/);
  assert.equal(res.stop_reason, "end");
  assert.equal(h.ledgerEvents("assistant_msg").map(assistantText).at(-1), "Answer after the cut call.");
  assertNoV13fLines(h);
});

test("K44 (a): OpenAI stream with preText, one complete tool call, and criatura postDeltas cuts early and keeps preText + call", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "Setting the start to Marina Bay Sands.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      postDeltas: [{ content: "\n\n\ncriatura\ncriatura\ncriatura response" }],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Start set to Marina Bay Sands."] });

  const res = await h.runTurn({ session_id: "s-k44-a", turn_id: "t-k44-a", text: "Set start to Marina Bay Sands" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const guards = h.ledgerEvents("guard_notice");
  assert.equal(guards.length, 1);
  assert.equal((guards[0]!.payload as { kind?: unknown }).kind, "loop");

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "Setting the start to Marina Bay Sands.");
  assert.equal(assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").length, 1);
  assert.equal(assistantText(msgs[1]!), "Start set to Marina Bay Sands.");
});

test("K44 (b): OpenAI stream with preText, one complete tool call, and long tick postDeltas cuts early and keeps preText + call", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "Checking a.txt.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      postDeltas: [{ content: "\n\n\n" + "tick".repeat(4030) }],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Checked a.txt."] });

  const res = await h.runTurn({ session_id: "s-k44-b", turn_id: "t-k44-b", text: "Check a.txt" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "Checking a.txt.");
  assert.equal(assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").length, 1);
});

test("K44 (c): OpenAI stream with second call AFTER a text line cuts at the text line and drops the second call", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "Typing Woodland Road.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      betweenCallContent: "\n\n\ncriatura\n",
      moreCalls: [{ id: "call_2", name: "read_file", arguments: { path: "a.txt" } }],
      postDeltas: [],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Done reading a.txt."] });

  const res = await h.runTurn({ session_id: "s-k44-c", turn_id: "t-k44-c", text: "Type Woodland Road" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);

  const toolCalls = h.ledgerEvents("tool_call");
  assert.equal(toolCalls.length, 1);
  assert.equal((toolCalls[0]!.payload as { tool_call_id?: unknown }).tool_call_id, "call_1");
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "Typing Woodland Road.");
  assert.deepEqual(
    assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["call_1"],
  );
});

test("K44 (c2): two calls with only whitespace between are both kept (OpenAI and Anthropic)", async () => {
  const hOpenAi = await createRuntimeHarness();
  hOpenAi.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "Reading both files.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      betweenCallContent: "  \n\t ",
      moreCalls: [{ id: "call_2", name: "read_file", arguments: { path: "b.txt" } }],
      postDeltas: [],
      holdOpenMs: 0,
    }),
  );
  hOpenAi.fake.enqueueStep({ type: "openai_text", chunks: ["Done."] });

  const resOpenAi = await hOpenAi.runTurn({ session_id: "s-k44-c2-oai", turn_id: "t-k44-c2-oai", text: "Read both files" });
  await sleep(10);

  assert.equal(resOpenAi.stop_reason, "end");
  assert.ok(!hOpenAi.proxy.requests[0]?.closedEarly);
  assert.equal(hOpenAi.ledgerEvents("guard_notice").length, 0);
  assert.equal(hOpenAi.ledgerEvents("tool_call").length, 2);
  assert.equal(hOpenAi.ledgerEvents("tool_result").length, 2);
  const oaiMsgs = hOpenAi.ledgerEvents("assistant_msg");
  assert.equal(oaiMsgs.length, 2);
  assert.equal(assistantText(oaiMsgs[0]!), "Reading both files.");
  assert.deepEqual(
    assistantBlocks(oaiMsgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["call_1", "call_2"],
  );

  const hAnt = await createRuntimeHarness({ model: "claude-test" });
  hAnt.proxy.enqueueSse(async (res, req, alive) => {
    const model = String(req.parsedBody?.model ?? "claude-test");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_k44_c2_ant" });
    writeSse(res, "message_start", {
      type: "message_start",
      message: {
        id: "msg_k44_c2",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
    const blocks: Array<{ kind: "text"; text: string } | { kind: "tool"; id: string; path: string }> = [
      { kind: "text", text: "Reading both files." },
      { kind: "tool", id: "tu-1", path: "a.txt" },
      { kind: "text", text: "  \n\t " },
      { kind: "tool", id: "tu-2", path: "b.txt" },
    ];
    for (const [idx, b] of blocks.entries()) {
      if (!alive()) return;
      if (b.kind === "text") {
        writeSse(res, "content_block_start", { type: "content_block_start", index: idx, content_block: { type: "text", text: "" } });
        writeSse(res, "content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "text_delta", text: b.text } });
        writeSse(res, "content_block_stop", { type: "content_block_stop", index: idx });
      } else {
        writeSse(res, "content_block_start", { type: "content_block_start", index: idx, content_block: { type: "tool_use", id: b.id, name: "read_file", input: {} } });
        writeSse(res, "content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "input_json_delta", partial_json: JSON.stringify({ path: b.path }) } });
        writeSse(res, "content_block_stop", { type: "content_block_stop", index: idx });
      }
      await sleep(5);
    }
    if (!alive()) return;
    writeSse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { input_tokens: 100, output_tokens: 30, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    writeSse(res, "message_stop", { type: "message_stop" });
    res.end();
  });
  hAnt.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done."] });

  const resAnt = await hAnt.runTurn({ session_id: "s-k44-c2-ant", turn_id: "t-k44-c2-ant", text: "Read both files" });
  await sleep(10);

  assert.equal(resAnt.stop_reason, "end");
  assert.ok(!hAnt.proxy.requests[0]?.closedEarly);
  assert.equal(hAnt.ledgerEvents("guard_notice").length, 0);
  assert.equal(hAnt.ledgerEvents("tool_call").length, 2);
  assert.equal(hAnt.ledgerEvents("tool_result").length, 2);
  const antMsgs = hAnt.ledgerEvents("assistant_msg");
  assert.equal(antMsgs.length, 2);
  assert.equal(assistantText(antMsgs[0]!), "Reading both files.");
  assert.deepEqual(
    assistantBlocks(antMsgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["tu-1", "tu-2"],
  );
});

test("K44 (e): OpenAI stream with cutArguments and criatura postDeltas cuts early, executes nothing, and retries cleanly", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "Reading a.txt.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      cutArguments: true,
      postDeltas: [{ content: "\n\n\ncriatura\ncriatura" }],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Clean retry."] });

  const res = await h.runTurn({ session_id: "s-k44-e", turn_id: "t-k44-e", text: "Read a.txt" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("tool_call").length, 0);
  assert.equal(h.ledgerEvents("tool_result").length, 0);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 1);
  assert.equal(assistantText(msgs[0]!), "Clean retry.");
});

test("K44 (e2): first call complete and second call incomplete when post-call text arrives keeps only the first call", async () => {
  const h = await createRuntimeHarness();
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText: "Reading both files.",
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      moreCalls: [{ id: "call_2", name: "read_file", arguments: { path: "b.txt" } }],
      cutLastArguments: true,
      postDeltas: [{ content: "\n\n\ncriatura\ncriatura" }],
      holdOpenMs: 500,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Read a.txt."] });

  const res = await h.runTurn({ session_id: "s-k44-e2", turn_id: "t-k44-e2", text: "Read both files" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);

  const toolCalls = h.ledgerEvents("tool_call");
  assert.equal(toolCalls.length, 1);
  assert.equal((toolCalls[0]!.payload as { tool_call_id?: unknown }).tool_call_id, "call_1");
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "Reading both files.");
  assert.deepEqual(
    assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["call_1"],
  );
});

test("K44 (f) control 1: OpenAI stream with preText, one complete call, empty postDeltas finishes cleanly", async () => {
  const h = await createRuntimeHarness();
  const preText = "Reading a.txt.";
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText,
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      postDeltas: [],
      holdOpenMs: 0,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Done."] });

  const res = await h.runTurn({ session_id: "s-k44-f1", turn_id: "t-k44-f1", text: "Read a.txt" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.ok(!h.proxy.requests[0]?.closedEarly);
  assert.equal(h.ledgerEvents("guard_notice").length, 0);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), preText);
});

test("K44 (f) control 2: OpenAI stream with thinking, preText, one complete call finishes cleanly keeping thinking and text", async () => {
  const h = await createRuntimeHarness();
  const thinkingText = "Need to read a.txt first.";
  const preText = "Reading a.txt.";
  h.proxy.enqueueSse(async (res, req, alive) => {
    const model = String(req.parsedBody?.model ?? "deepseek-v4-flash-0731");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-request-id": "req_proxy_oai" });
    const base = { id: `chatcmpl-${randomBytes(4).toString("hex")}`, object: "chat.completion.chunk", created: 1763700000, model };
    const chunk = (delta: Record<string, unknown>, finish_reason: string | null = null) =>
      writeSse(res, undefined, { ...base, choices: [{ index: 0, delta, logprobs: null, finish_reason }] });

    chunk({ role: "assistant", content: "" });
    chunk({ reasoning_content: thinkingText });
    await sleep(5);
    if (!alive()) return;
    chunk({ content: preText });
    await sleep(5);
    if (!alive()) return;
    chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read_file", arguments: "" } }] });
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ path: "a.txt" }) } }] });
    await sleep(5);
    if (!alive()) return;
    chunk({}, "tool_calls");
    writeSse(res, undefined, { ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 0 } } });
    writeSse(res, undefined, "[DONE]");
    res.end();
  });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Done."] });

  const res = await h.runTurn({ session_id: "s-k44-f2", turn_id: "t-k44-f2", text: "Read a.txt" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.ok(!h.proxy.requests[0]?.closedEarly);
  assert.equal(h.ledgerEvents("guard_notice").length, 0);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  const blocks = assistantBlocks(msgs[0]!) as Array<ContentBlock & { thinking?: string }>;
  assert.ok(blocks.some((b) => b.type === "thinking" && b.thinking === thinkingText));
  assert.equal(assistantText(msgs[0]!), preText);
});

test("K44 (f) control 3: OpenAI stream with preText, one complete call, and whitespace-only postDeltas is not aborted and trims trailing whitespace", async () => {
  const h = await createRuntimeHarness();
  const preText = "Reading a.txt.";
  h.proxy.enqueueSse(
    openAiDeltaStream({
      preText,
      toolCall: { id: "call_1", name: "read_file", arguments: { path: "a.txt" } },
      postDeltas: [{ content: "  \n\t " }],
      holdOpenMs: 0,
    }),
  );
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Done."] });

  const res = await h.runTurn({ session_id: "s-k44-f3", turn_id: "t-k44-f3", text: "Read a.txt" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.ok(!h.proxy.requests[0]?.closedEarly);
  assert.equal(h.ledgerEvents("guard_notice").length, 0);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), preText);
});

test("K44 (f) control 4: Anthropic stream with text, one complete call, and whitespace-only text block finishes cleanly with no trailing whitespace", async () => {
  const h = await createRuntimeHarness({ model: "claude-test" });
  const preText = "Reading a.txt.";
  h.proxy.enqueueSse(async (res, req, alive) => {
    const model = String(req.parsedBody?.model ?? "claude-test");
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_k44_f4" });
    writeSse(res, "message_start", {
      type: "message_start",
      message: {
        id: "msg_k44_f4",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
    writeSse(res, "content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    writeSse(res, "content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: preText } });
    writeSse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
    writeSse(res, "content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu-1", name: "read_file", input: {} } });
    writeSse(res, "content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ path: "a.txt" }) } });
    writeSse(res, "content_block_stop", { type: "content_block_stop", index: 1 });
    writeSse(res, "content_block_start", { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } });
    writeSse(res, "content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "  \n" } });
    writeSse(res, "content_block_stop", { type: "content_block_stop", index: 2 });
    await sleep(5);
    if (!alive()) return;
    writeSse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    writeSse(res, "message_stop", { type: "message_stop" });
    res.end();
  });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done."] });

  const res = await h.runTurn({ session_id: "s-k44-f4", turn_id: "t-k44-f4", text: "Read a.txt" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.ok(!h.proxy.requests[0]?.closedEarly);
  assert.equal(h.ledgerEvents("guard_notice").length, 0);
  assert.equal(h.ledgerEvents("tool_call").length, 1);
  assert.equal(h.ledgerEvents("tool_result").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), preText);
});

test("K44 (g): sanitizeFusedMessage on finished reply keeps calls before post-call non-space text, drops later calls, and keeps parallel calls", () => {
  const text = (t: string) => ({ type: "text" as const, text: t });
  const toolCall = (id: string) => ({ type: "toolCall" as const, id, name: "read_file", arguments: { id } });
  const makeMsg = (content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "toolUse"): AssistantMessage => ({
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "deepseek",
    model: "deepseek-v4-flash-0731",
    usage: ZERO_USAGE(),
    stopReason,
    timestamp: 0,
  });

  // (1) Pre-call text + call_1 + post-call non-space text + call_2 (both stopReason: "toolUse" and "stop")
  for (const stopReason of ["toolUse", "stop"] as const) {
    const out = sanitizeFusedMessage(
      makeMsg([text("Typing Woodland Road."), toolCall("call_1"), text("\n\ncriatura\n"), toolCall("call_2")], stopReason),
    );
    assert.equal(out.stopReason, "toolUse");
    assert.deepEqual(out.content, [text("Typing Woodland Road."), toolCall("call_1")]);
  }

  // (2) Empty preToolTextLen map (done event with no preceding text_delta)
  const outNoDeltas = sanitizeFusedMessage(
    makeMsg([text("Typing Woodland Road."), toolCall("call_1"), text("\n\ncriatura\n"), toolCall("call_2")], "toolUse"),
    new Map<number, number>(),
  );
  assert.equal(outNoDeltas.stopReason, "toolUse");
  assert.deepEqual(outNoDeltas.content, [text("Typing Woodland Road."), toolCall("call_1")]);

  // (3) Two parallel calls before post-call non-space text + trailing call_3
  const outParallelThenText = sanitizeFusedMessage(
    makeMsg([text("Reading both."), toolCall("call_1"), toolCall("call_2"), text("\n\ncriatura\n"), toolCall("call_3")]),
  );
  assert.equal(outParallelThenText.stopReason, "toolUse");
  assert.deepEqual(outParallelThenText.content, [text("Reading both."), toolCall("call_1"), toolCall("call_2")]);

  // (4) Whitespace-only text block between parallel calls is dropped while keeping both calls
  const outWhitespaceBetween = sanitizeFusedMessage(
    makeMsg([text("Reading both."), toolCall("call_1"), text("  \n "), toolCall("call_2")]),
  );
  assert.equal(outWhitespaceBetween.stopReason, "toolUse");
  assert.deepEqual(outWhitespaceBetween.content, [text("Reading both."), toolCall("call_1"), toolCall("call_2")]);

  // (5) Clean message with no text between calls is returned untouched
  const clean = makeMsg([text("Reading both."), toolCall("call_1"), toolCall("call_2")]);
  const outClean = sanitizeFusedMessage(clean);
  assert.equal(outClean, clean);
  assert.deepEqual(outClean.content, [text("Reading both."), toolCall("call_1"), toolCall("call_2")]);
});

// K54: a turn on the owner's Claude subscription (egress_profile "claude") says why it stopped and never moves to a paid model.

const CLAUDE_SUB: CatalogModel = { ...ANTHROPIC_MODEL, id: "claude-sub", egress_profile: "claude" };
const CLAUDE_SUB_2: CatalogModel = { ...CLAUDE_SUB, id: "claude-sub-2" };

/** One turn on claude-sub; the upstream answers the first `times` calls with this error (later calls get a normal reply). */
async function k54Turn(fallback: string, status: number, type: string, message: string, headers: Record<string, string> = {}, times = 12) {
  const h = await createRuntimeHarness({ model: "claude-sub", fallback: [fallback] }, [CLAUDE_SUB, CLAUDE_SUB_2, ANTHROPIC_MODEL]);
  for (let i = 0; i < times; i++) h.fake.enqueueStep({ type: "http_error", status, headers, body: { type: "error", error: { type, message } } });
  const res = await h.runTurn({ session_id: "s-k54", turn_id: "t-k54", text: "Hello there, please answer" });
  await sleep(10);
  const error = h.auxBus.notifications.find((n) => n.method === "event" && n.params.type === "error")?.params.data as
    | { message: string; hint: string }
    | undefined;
  return {
    stop: res.stop_reason,
    models: h.fake.upstreamRequests.map((r) => r.parsedBody!.model),
    fallbacks: h.ledgerEvents("fallback").length,
    error: error && { message: error.message, hint: error.hint },
  };
}

const K54_EXTRA = {
  message: "Claude says this needs extra usage or a billing change on your plan. Kheira stopped and did not switch to a paid provider.",
  hint: "Check your plan at claude.ai/settings/usage, or pick another model yourself.",
};
const k54Aborts: Array<[string, number, string, string, Record<string, string>, { message: string; hint: string }]> = [
  ["429 with the unified reset header", 429, "rate_limit_error", "rate limited", { "anthropic-ratelimit-unified-reset": "1797433200" }, {
    message: "Your Claude plan's usage limit is used up. It resets on Wed, 16 Dec at 15:00 UTC; try again after that.",
    hint: "Wait for the reset, or pick another model yourself.",
  }],
  ["401", 401, "authentication_error", "invalid bearer token", {}, {
    message: `Claude is not signed in for Kheira on ${os.hostname()}, or the sign-in has expired. Open Welcome on that machine and press Sign in to Claude.`,
    hint: "Welcome > Claude > Sign in to Claude.",
  }],
  ["402", 402, "billing_error", "payment required", {}, K54_EXTRA],
  ["400 out of extra usage", 400, "invalid_request_error", "You're out of extra usage", {}, K54_EXTRA],
  ["503 Claude Code not installed", 503, "api_error", 'claude: Claude Code is not installed on this machine: exec: "claude": executable file not found in $PATH', {}, {
    message: "Claude Code is not installed on this machine. Install it from https://claude.com/claude-code, run claude auth login, then try again.",
    hint: "Install Claude Code on this machine, then run claude auth login.",
  }],
];
for (const [name, status, type, message, headers, want] of k54Aborts) {
  test(`K54 turn: claude subscription ${name} makes one model call and shows the owner sentence`, async () => {
    const r = await k54Turn("claude-test", status, type, message, headers);
    assert.deepEqual(r, { stop: "error", models: ["claude-sub"], fallbacks: 0, error: want });
  });
}

// v1.3.6 k62p: a [1m] Claude model refused for extra usage names the 1M-context variant, and the raw answer reaches the log.
test("k62p turn: claude [1m] model refused for extra usage shows the 1M-context sentence and logs the raw status and message", async () => {
  const model: CatalogModel = { ...CLAUDE_SUB, id: "claude-opus-5-5[1m]" };
  const h = await createRuntimeHarness({ model: model.id }, [model]);
  h.fake.enqueueStep({ type: "http_error", status: 429, headers: {}, body: { type: "error", error: { type: "billing_error", message: "Extra usage is required for long context requests." } } });
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  let res;
  try {
    res = await h.runTurn({ session_id: "s-k62p", turn_id: "t-k62p", text: "Hello there, please answer" });
    await sleep(10);
  } finally {
    console.error = realError;
  }
  assert.equal(res.stop_reason, "error");
  const error = h.auxBus.notifications.find((n) => n.method === "event" && n.params.type === "error")?.params.data as { message: string } | undefined;
  assert.equal(error?.message, "Claude says the 1M-context variant (claude-opus-5-5[1m]) needs extra usage on this plan. Kheira stopped and did not switch to a paid provider.");
  const line = logged.map((l) => { try { return JSON.parse(l); } catch { return undefined; } }).find((l) => l?.msg === "claude upstream answer");
  assert.ok(line, `no 'claude upstream answer' log line in: ${logged.join(" | ")}`);
  assert.equal(line.status, 429);
  assert.equal(line.model, "claude-opus-5-5[1m]");
  assert.match(line.raw, /Extra usage is required for long context requests\./);
});

const k54NoPaid: Array<[string, number, string, string, number | undefined]> = [
  ["404 not_found_error", 404, "not_found_error", "model not found", 1],
  ["529 overloaded", 529, "overloaded_error", "Overloaded", undefined],
  ["persistent 503", 503, "api_error", "service unavailable", MAX_PROVIDER_RETRIES + 1],
];
for (const [name, status, type, message, calls] of k54NoPaid) {
  test(`K54 turn: claude subscription ${name} never moves to a paid fallback`, async () => {
    const r = await k54Turn("claude-test", status, type, message);
    assert.deepEqual([...new Set(r.models)], ["claude-sub"], `models called: ${r.models.join(", ")}`);
    if (calls !== undefined) assert.equal(r.models.length, calls);
    assert.equal(r.fallbacks, 0);
    assert.equal(r.stop, "error");
    assert.match(
      r.error?.message ?? "",
      new RegExp(`^Claude did not answer on your plan\\. Kheira did not switch to a paid provider\\. Try again later, or pick another model yourself\\. \\(Claude said: [\\s\\S]*${message}[\\s\\S]*\\)$`),
    );
    assert.equal(r.error?.hint, "Try again later, or pick another model yourself.");
  });
}

test("K54 pin: claude subscription 404 still moves to another claude subscription model", async () => {
  const r = await k54Turn("claude-sub-2", 404, "not_found_error", "model not found", {}, 1);
  assert.deepEqual(r, { stop: "end", models: ["claude-sub", "claude-sub-2"], fallbacks: 1, error: undefined });
});

// V13J: the reasoning effort of the catalog model reaches the upstream request body.

async function v13jBody(base: CatalogModel, over: Partial<CatalogModel> & { reasoning_effort?: string }) {
  const cat = { ...base, ...over } as CatalogModel;
  const h = await createRuntimeHarness({ model: cat.id }, [cat]);
  const session_id = "s-v13j";
  await h.auxBus.call("session.warm", { session_id });
  const entry = h.runtime.sessions.get(session_id);
  assert.ok(entry);
  h.fake.enqueueStep({ type: cat.api === "anthropic-messages" ? "anthropic_text" : "openai_text", chunks: ["ok"] });
  const msg = await modelStream(h.runtime, entry, toPiModel(cat), {
    messages: [
      { role: "system", content: "You are a test agent.", timestamp: Date.now() },
      { role: "user", content: "Say ok.", timestamp: Date.now() },
    ],
  }).result();
  assert.equal(h.proxy.requests.length, 1, msg.errorMessage);
  const body = h.proxy.requests[0]?.parsedBody;
  assert.ok(body);
  return body as { reasoning_effort?: string; messages: Array<{ role: string }>; thinking?: { type?: string }; output_config?: { effort?: string } };
}

const V13J_OPENAI: CatalogModel = { ...DEEPSEEK_MODEL, id: "gpt-5", provider: "openai" };
const V13J_HAIKU: CatalogModel = { ...ANTHROPIC_MODEL, id: "claude-haiku-4-5", capabilities: ["text", "tools", "reasoning"] };
const V13J_SONNET: CatalogModel = { ...V13J_HAIKU, id: "claude-sonnet-5-5[1m]" };

test("V13J openai-completions with effort high sends reasoning_effort high and keeps the system role", async () => {
  const body = await v13jBody(V13J_OPENAI, { reasoning_effort: "high" });
  assert.equal(body.reasoning_effort, "high");
  assert.equal(body.messages[0]?.role, "system");
});

test("V13J openai-completions with no effort sends no reasoning_effort", async () => {
  const body = await v13jBody(V13J_OPENAI, {});
  assert.equal("reasoning_effort" in body, false);
});

test("V13J openai-completions with an effort but no reasoning capability sends no reasoning_effort", async () => {
  const body = await v13jBody(V13J_OPENAI, { reasoning_effort: "high", capabilities: ["text", "tools"] });
  assert.equal("reasoning_effort" in body, false);
  assert.equal(body.messages[0]?.role, "system");
});

test("V13J anthropic claude-haiku-4-5 with effort high sends thinking enabled", async () => {
  const body = await v13jBody(V13J_HAIKU, { reasoning_effort: "high" });
  assert.equal(body.thinking?.type, "enabled");
});

test("V13J anthropic claude-sonnet-5-5[1m] with effort high sends adaptive thinking with effort high", async () => {
  const body = await v13jBody(V13J_SONNET, { reasoning_effort: "high" });
  assert.equal(body.thinking?.type, "adaptive");
  assert.equal(body.output_config?.effort, "high");
});

test("V13J anthropic with no effort sends no thinking key", async () => {
  const body = await v13jBody(ANTHROPIC_MODEL, {});
  assert.equal("thinking" in body, false);
});

/** A tool that takes a list and an object, and what the core was asked to approve and what ran. */
function placeMarks(h: Awaited<ReturnType<typeof createRuntimeHarness>>) {
  const point = { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] };
  const ran: unknown[] = [];
  h.runtime.registry.register({
    name: "place_marks",
    description: "Places marks.",
    toolset: "files",
    schema: { type: "object", properties: { steps: { type: "array", items: { type: "string" } }, at: point, note: { type: "string" } } },
    available: () => true,
    timeoutMs: 5000,
    maxResultBytes: 10_000,
    parallelSafe: false,
    policy: (a: unknown) => ({ action: "fs.write", resource: { path: h.workspace, attrs: { marks: JSON.stringify(a) } }, risk: 1 }),
    run: async (a: unknown) => {
      ran.push(a);
      return "placed";
    },
  });
  const approved: unknown[] = [];
  h.fake.setRpcHandler((method, params) => {
    if (method !== "policy.decide") return RPC_UNHANDLED;
    approved.push(JSON.parse((params.resource as { attrs: { marks: string } }).attrs.marks));
    return PERMIT_ALL;
  });
  return { ran, approved };
}

// v1.4.7 nc5: the path every tool call takes (pi's loop, its argument check, the registry, the core's approval), real sockets.
test("nc5: a list and an object sent as text are approved and run as a list and an object", async () => {
  const h = await createRuntimeHarness();
  const { ran, approved } = placeMarks(h);
  h.fake.enqueueStep({
    type: "openai_tool_calls",
    calls: [
      { id: "tc-list", name: "place_marks", arguments: { steps: '["first","second"]', note: '{"kept":"as text"}' } },
      { id: "tc-object", name: "place_marks", arguments: { at: '{"x":1,"y":2}' } },
    ],
  });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Placed."] });

  const res = await h.runTurn({ session_id: "s-nc5", turn_id: "t-nc5", text: "Place the marks" });
  assert.equal(res.stop_reason, "end");

  const want = [{ steps: ["first", "second"], note: '{"kept":"as text"}' }, { at: { x: 1, y: 2 } }];
  assert.deepEqual(approved, want, "the approval sees what runs");
  assert.deepEqual(ran, want);
  // the reply stays on record as the model sent it
  const sent = assistantBlocks(h.ledgerEvents("assistant_msg")[0]!).filter((b) => b.type === "toolCall");
  assert.equal(sent[0]!.arguments!.steps, '["first","second"]');
});

test("nc5: a delegated helper's call is decoded the same way", async () => {
  const h = await createRuntimeHarness({ toolsets: ["files", "delegate"] });
  const { ran, approved } = placeMarks(h);
  h.fake.enqueueStep({ type: "openai_tool_calls", calls: [{ id: "tc-d", name: "delegate_task", arguments: { goal: "Place the marks" } }] });
  h.fake.enqueueStep({ type: "openai_tool_calls", calls: [{ id: "tc-child", name: "place_marks", arguments: { steps: '["first"]' } }] });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Placed."] });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["The helper placed them."] });

  const res = await h.runTurn({ session_id: "s-nc5-d", turn_id: "t-nc5-d", text: "Have a helper place the marks" });
  assert.equal(res.stop_reason, "end");
  assert.deepEqual(approved, [{ steps: ["first"] }]);
  assert.deepEqual(ran, [{ steps: ["first"] }]);
});
