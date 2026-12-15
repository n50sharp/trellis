// K35 (K34): a model reply cut at 120 s gets its own retries. The retry budget (MAX_PROVIDER_RETRIES) is per model request,
// not per turn: once the model answered in between, a later cut starts counting again. Real executeWithRetryAndFallback and
// classifyProviderError; only the agent (the model stream) is a fake that fails or answers on a script.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { MAX_PROVIDER_RETRIES } from "./errors.ts";
import { AgentRuntime } from "./loop.ts";
import { executeWithRetryAndFallback, modelStream } from "./model_call.ts";
import type { ActiveTurnState, SessionEntry } from "./session_store.ts";
import { startFakeCoreAndUpstream, testEndpoint, type RecordedUpstreamRequest, type StoredLedgerEvent } from "./test-harness.ts";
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

async function createRuntimeHarness(profileOverrides: Record<string, unknown> = {}) {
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
  auxBus.onHello(() => ({ profile, catalog: K37_CATALOG }));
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
  /** K39: send only the first half of the first call's arguments (a call still being written when the guard fires). */
  cutArguments?: boolean;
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
      chunk({ tool_calls: [{ index, id: call.id, type: "function", function: { name: call.name, arguments: "" } }] });
      chunk({ tool_calls: [{ index, function: { arguments: opts.cutArguments ? argsJson.slice(0, Math.ceil(argsJson.length / 2)) : argsJson } }] });
      await sleep(5);
      if (!alive()) return;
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
    keptText: "Opening Search panel to check the file.\n\nThe Search panel is open.",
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

test("K37 (a) (iii): positive control: anthropic multi-tool stream with ordinary prose is not aborted and executes all 3 tool calls", async () => {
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
    if (!alive()) return;

    writeSse(res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: { input_tokens: 100, output_tokens: 45, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    writeSse(res, "message_stop", { type: "message_stop" });
    res.end();
  });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["All three checked."] });

  const res = await h.runTurn({ session_id: "s-k37-pos", turn_id: "t-k37-pos", text: "Check all three workspace files" });
  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.ok(!h.proxy.requests[0]?.closedEarly);
  assert.equal(h.ledgerEvents("tool_result").length, 3);
  assert.equal(h.ledgerEvents("guard_notice").length, 0);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  const firstBlocks = assistantBlocks(msgs[0]!);
  assert.deepEqual(
    firstBlocks.filter((b) => b.type === "text").map((b) => b.text),
    ["Opening Search panel.", "Now checking the second file.", "And checking the third file."],
  );
  assert.deepEqual(
    firstBlocks.filter((b) => b.type === "toolCall").map((b) => b.id),
    ["tu-1", "tu-2", "tu-3"],
  );
  assert.equal(assistantText(msgs[1]!), "All three checked.");
});

test("K37 (b): finished fused reply with pre-tool cryptocurrency and 2 tool calls is stored cut to first tool call", async () => {
  const h = await createRuntimeHarness();
  h.fake.enqueueStep({
    type: "openai_tool_calls",
    textBefore: ['I\'ll read the first file.\n\n\ncryptocurrencyThe file a.txt has "alpha".\n\n\ncryptocurrencyDone.'],
    calls: [
      { id: "tc-1", name: "read_file", arguments: { path: "a.txt" } },
      { id: "tc-2", name: "read_file", arguments: { path: "b.txt" } },
    ],
  });
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Read a.txt."] });

  const res = await h.runTurn({ session_id: "s-k37-b1", turn_id: "t-k37-b1", text: "Read the workspace files in order" });
  assert.equal(res.stop_reason, "end");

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
  assert.equal(assistantText(msgs[1]!), "Both files read.");
});

test("K39 (b): guard cut after TWO complete calls keeps only the first call", async () => {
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
  h.fake.enqueueStep({ type: "openai_text", chunks: ["Read a.txt."] });

  const res = await h.runTurn({ session_id: "s-k39-b", turn_id: "t-k39-b", text: "Read both workspace files" });
  await sleep(10);

  assert.equal(res.stop_reason, "end");
  assert.equal(h.proxy.requests.length, 2);
  assert.equal(h.proxy.requests[0]?.closedEarly, true);
  const toolCalls = h.ledgerEvents("tool_call");
  assert.equal(toolCalls.length, 1);
  assert.equal((toolCalls[0]!.payload as { tool_call_id?: unknown }).tool_call_id, "call_1");
  assert.equal(h.ledgerEvents("tool_result").length, 1);
  assert.equal(h.ledgerEvents("guard_notice").length, 1);

  const msgs = h.ledgerEvents("assistant_msg");
  assert.equal(msgs.length, 2);
  assert.equal(assistantText(msgs[0]!), "I'll read both files.");
  assert.deepEqual(
    assistantBlocks(msgs[0]!).filter((b) => b.type === "toolCall").map((b) => b.id),
    ["call_1"],
  );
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

test("K36 (c): default agent turn caps max_tokens to 8192 for deepseek and anthropic-messages", async () => {
  const hDeep = await createRuntimeHarness({ model: "deepseek/deepseek-v4-flash-0731" });
  hDeep.fake.enqueueStep({ type: "openai_text", chunks: ["ok"] });
  const r1 = await hDeep.runTurn({ session_id: "s-k36-d", turn_id: "t-k36-d", text: "Say ok for deepseek" });
  assert.equal(r1.stop_reason, "end");
  assert.equal(hDeep.proxy.requests[0]?.parsedBody?.max_tokens, 8192);

  const hAnt = await createRuntimeHarness({ model: "claude-test" });
  hAnt.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
  const r2 = await hAnt.runTurn({ session_id: "s-k36-a", turn_id: "t-k36-a", text: "Say ok for anthropic" });
  assert.equal(r2.stop_reason, "end");
  assert.equal(hAnt.proxy.requests[0]?.parsedBody?.max_tokens, 8192);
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
