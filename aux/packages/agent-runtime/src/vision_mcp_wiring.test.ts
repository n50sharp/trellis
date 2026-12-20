// A real AgentRuntime offers vision_analyze and the mcp__<server>__<tool> tools to the model.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, afterEach, describe } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { NO_VISION_FIRST_MESSAGE } from "../../tools/src/vision.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

const CATALOG: CatalogModel[] = [
  { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools", "image"] },
];

const SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (l) => { const m = JSON.parse(l);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: {} } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "hello", description: "Say hello", inputSchema: { type: "object", properties: { who: { type: "string" } } } }] } });
});`;

test("a real agent is offered vision_analyze and the MCP server's tools", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c1-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-c1-home-"));
  const script = join(workspace, "srv.cjs");
  writeFileSync(script, SERVER);
  const profile: AgentProfile = {
    persona: "p",
    role: "worker",
    model: "claude-test",
    toolsets: ["vision", "mcp"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
    mcp_servers: [{ name: "demo", command: process.execPath, args: [script] }, { name: "dead", command: join(workspace, "missing") }],
  };
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG, retryBackoffsMs: [10] });
  try {
    await (runtime as unknown as { mcp: { ready: Promise<unknown> } }).mcp.ready;
    fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: "hi" });
    const tools = ((fake.upstreamRequests[0]!.parsedBody!.tools as { name: string }[]) ?? []).map((t) => t.name);
    assert.ok(tools.includes("vision_analyze"), tools.join());
    assert.ok(tools.includes("mcp__demo__hello"), tools.join());
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home]) rmSync(d, { recursive: true, force: true });
  }
});

// Assist-like profile with "vision" and no "web" still gets ToolContext.fetch (purpose "tool")
// so vision_analyze can fetch an https image through core egress without exposing web_fetch/web_search.
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("D16: AgentRuntime with vision and no web binds ctx.fetch for https vision_analyze", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-d16-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-d16-home-"));
  const profile: AgentProfile = {
    persona: "p",
    role: "worker",
    model: "claude-test",
    toolsets: ["memory", "history", "pane", "skills", "notes", "vision"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
  };
  const fake = await startFakeCoreAndUpstream();
  fake.setWebHandler((reqPath) => {
    assert.equal(reqPath, "/cat.png");
    return { status: 200, headers: { "content-type": "image/png" }, body: PNG_1X1 as unknown as string };
  });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord-assist", "launch-d16"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord-assist", launch_id: "launch-d16", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "overlord-assist", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG, retryBackoffsMs: [10] });
  try {
    fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-d16", name: "vision_analyze", input: { image: "https://images.example.test/cat.png", question: "what animal?" } }],
    });
    fake.enqueueStep({ type: "http_error", status: 200, body: JSON.stringify({ content: [{ type: "text", text: "a small cat" }] }) });
    fake.enqueueStep({ type: "anthropic_text", chunks: ["It is a small cat."] });

    await auxBus.call("turn.run", { session_id: "s-d16", turn_id: "t-d16", text: "describe the image" });

    const tools = ((fake.upstreamRequests[0]!.parsedBody!.tools as { name: string }[]) ?? []).map((t) => t.name);
    assert.ok(tools.includes("vision_analyze"), tools.join());
    assert.ok(!tools.includes("web_fetch"), "assist-like profile must not get web_fetch");
    assert.ok(!tools.includes("web_search"), "assist-like profile must not get web_search");

    const imgEgress = fake.egressRequests.find((r) => r.url === "/egress/web/cat.png");
    assert.ok(imgEgress, `expected /egress/web/cat.png in ${JSON.stringify(fake.egressRequests.map((r) => r.url))}`);
    assert.equal(imgEgress.purpose, "tool");
    assert.equal(imgEgress.headers["x-trellis-target"], "https://images.example.test/cat.png");

    const visionReq = fake.upstreamRequests[1]?.parsedBody as { messages?: Array<{ content?: Array<{ type?: string; source?: { media_type?: string; data?: string } }> }> } | undefined;
    const imgBlock = visionReq?.messages?.[0]?.content?.find((b) => b.type === "image");
    assert.ok(imgBlock, "vision_analyze must send fetched image to the vision model");
    assert.equal(imgBlock.source?.media_type, "image/png");
    assert.equal(imgBlock.source?.data, PNG_1X1.toString("base64"));

    const toolResultTurn = fake.upstreamRequests[2]?.parsedBody as { messages?: Array<{ content?: Array<{ type?: string; is_error?: boolean; content?: string }> }> } | undefined;
    const tr = toolResultTurn?.messages?.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result");
    assert.ok(tr, "expected tool_result in follow-up turn");
    assert.notEqual(tr.is_error, true, `unexpected tool_result error: ${tr.content}`);
    assert.match(String(tr.content), /a small cat/);
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home]) rmSync(d, { recursive: true, force: true });
  }
});

test("D25/cu16: AgentRuntime vision_analyze with a model that has no image flag still reads the picture with its own model", async () => {
  const textCatalog: CatalogModel[] = [
    { id: "text-only", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] },
  ];
  const workspace = mkdtempSync(join(tmpdir(), "trellis-d25-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-d25-home-"));
  const profile: AgentProfile = {
    persona: "p",
    role: "worker",
    model: "text-only",
    toolsets: ["vision"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
  };
  const fake = await startFakeCoreAndUpstream();
  fake.setWebHandler(() => ({ status: 200, headers: { "content-type": "image/png" }, body: PNG_1X1 as unknown as string }));
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord-assist", "launch-d25"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: textCatalog }));
  await bus.request("bus.hello", { agent: "overlord-assist", launch_id: "launch-d25", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "overlord-assist", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: textCatalog, retryBackoffsMs: [10] });
  try {
    fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-d25", name: "vision_analyze", input: { image: "https://images.example.test/cat.png", question: "what animal?" } }],
    });
    fake.enqueueStep({ type: "http_error", status: 200, body: JSON.stringify({ content: [{ type: "text", text: "a small cat" }] }) });
    fake.enqueueStep({ type: "anthropic_text", chunks: ["It is a small cat."] });

    await auxBus.call("turn.run", { session_id: "s-d25", turn_id: "t-d25", text: "describe the image" });

    const toolResultTurn = fake.upstreamRequests[2]?.parsedBody as { messages?: Array<{ content?: Array<{ type?: string; is_error?: boolean; content?: string }> }> } | undefined;
    const tr = toolResultTurn?.messages?.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result");
    assert.ok(tr, "expected tool_result in follow-up turn");
    assert.notEqual(tr.is_error, true);
    // cu16: no picture gate. The picture went to the agent's own model (request 1 carries the image) and its text came back.
    const visionReq = fake.upstreamRequests[1]?.parsedBody as { model?: string; messages?: Array<{ content?: Array<{ type?: string }> }> } | undefined;
    assert.ok(visionReq?.messages?.[0]?.content?.some((c) => c.type === "image"), "the picture reached the model");
    assert.equal(visionReq?.model, "text-only");
    assert.notEqual(String(tr.content), NO_VISION_FIRST_MESSAGE);
    assert.match(String(tr.content), /a small cat/);
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home]) rmSync(d, { recursive: true, force: true });
  }
});

// With no image-reading model the agent was told "no model" and still looked about 35 times.
// The first vision answer in a turn is clear and final, the 2nd and 3rd are short with no model call, the loop counts
// them, and after the 3rd any further vision call is blocked (the gate the caps use) so the turn moves on or ends.
// A machine WITH a vision model is unchanged. Real runtime and fake core/upstream.
const NO_IMAGE_CATALOG: CatalogModel[] = [
  {
    id: "claude-test",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools"],
  },
];

const VISION_CATALOG: CatalogModel[] = [{ ...NO_IMAGE_CATALOG[0]!, capabilities: ["tools", "vision"] }];

function profileWith(): AgentProfile {
  return {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: ["files", "vision"],
    learning: { review: false, curator: false }, // the post-turn review would use up scripted model steps
    caps: { turns: 20, tool_calls: 40, input_tokens: 1_000_000, wall_s: 600 },
  };
}

async function createHarness(catalog: CatalogModel[]) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r87v-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-r87v-state-"));
  writeFileSync(join(workspace, "shot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
  const profile = profileWith();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home: stateDir,
    stateDir,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
  });
  return {
    fake,
    auxBus,
    async cleanup() {
      await runtime.close();
      await bus.close();
      await auxBus.close();
      core.close();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});


const look = (n: number) => ({ type: "anthropic_tool_calls" as const, calls: [{ id: `tc-${n}`, name: "vision_analyze", input: { image: "shot.png", question: `look ${n}` } }] });

/** The tool_result text the model was sent for each tool call id, read from the last request that carried them. */
function toolResultTexts(h: Awaited<ReturnType<typeof createHarness>>, ids: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const req of h.fake.upstreamRequests) {
    const msgs = ((req.parsedBody as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? []) as Array<{ content?: unknown }>;
    for (const m of msgs) {
      if (!Array.isArray(m.content)) continue;
      for (const c of m.content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>) {
        if (c.type === "tool_result" && c.tool_use_id && ids.includes(c.tool_use_id)) {
          out[c.tool_use_id] = typeof c.content === "string" ? c.content : JSON.stringify(c.content);
        }
      }
    }
  }
  return out;
}

describe("R87: no image-reading model", () => {
  // cu16: every model takes pictures, so the tool answers "no model" only when NO usable model exists, and this harness cannot
  // produce that (the agent's chat model has to be an anthropic-messages entry for the fake upstream). The R87 gate is driven
  // here by the other thing that counts toward it: a model that refuses the picture at run time (refused_by_model).
  const REFUSE = { type: "http_error" as const, status: 400, body: JSON.stringify({ error: { message: "image input is not supported by this model" } }) };

  test("a catalog model with no image flag reads the picture with its own model: nothing is answered by the no-model path or blocked", async () => {
    const h = await createHarness(NO_IMAGE_CATALOG);
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep(look(1));
    h.fake.enqueueStep({ type: "http_error", status: 200, body: JSON.stringify({ content: [{ type: "text", text: "a red dot" }] }) });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["It is a red dot."] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-v1", turn_id: "t-v1", text: "look at the screen" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    const r = toolResultTexts(h, ["tc-1"]);
    assert.match(r["tc-1"]!, /a red dot/);
    assert.ok(!r["tc-1"]!.includes(NO_VISION_FIRST_MESSAGE), r["tc-1"]);
    assert.equal(h.fake.upstreamRequests.length, 3); // chat, the vision model's own request, chat
    const vreq = h.fake.upstreamRequests[1]!.parsedBody as { model?: string; messages?: Array<{ content?: Array<{ type?: string }> }> };
    assert.equal(vreq.model, "claude-test");
    assert.ok(vreq.messages?.[0]?.content?.some((c) => c.type === "image"));
  });

  test("a model that refuses the picture: its own error comes back once, the next look is blocked at the gate (no provider request), the one after ends the turn", async () => {
    const h = await createHarness(NO_IMAGE_CATALOG);
    cleanups.push(() => h.cleanup());
    // chat 1 asks to look, the vision request is refused, chat 2 looks again (blocked), chat 3 looks again (blocked, turn ends)
    h.fake.enqueueStep(look(1));
    h.fake.enqueueStep(REFUSE);
    h.fake.enqueueStep(look(2));
    h.fake.enqueueStep(look(3));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["unused"] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-v2", turn_id: "t-v2", text: "look at the screen" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    const withImage = h.fake.upstreamRequests.filter((rq) => JSON.stringify(rq.parsedBody ?? {}).includes('"type":"image"'));
    assert.equal(withImage.length, 1, "the provider got one picture request in the whole turn");
    const r = toolResultTexts(h, ["tc-1", "tc-2"]);
    assert.match(r["tc-1"]!, /image input is not supported by this model/);
    assert.match(r["tc-2"]!, /vision/i);
    assert.ok(!r["tc-2"]!.includes("image input is not supported"), "the 2nd look is blocked at the gate, not sent to the model");
    const lines = JSON.stringify(h.fake.ledgerEvents).match(/no model is set up to look at pictures, or the model refused the picture/g) ?? [];
    assert.ok(lines.length >= 1, "the owner gets a plain line");
  });

  test("a machine WITH a vision model is unchanged: five looks all reach the model backend and none is blocked or counted", async () => {
    const h = await createHarness(VISION_CATALOG);
    cleanups.push(() => h.cleanup());
    for (let i = 1; i <= 5; i++) {
      h.fake.enqueueStep(look(i));
      // The vision backend's own request to the model. The fake upstream only streams, so the backend answers E_UPSTREAM:
      // good enough to show the call went to the model (not answered by the no-model path, not blocked by the gate).
      h.fake.enqueueStep({ type: "anthropic_text", chunks: [`picture ${i}`] });
    }
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["all looked at"] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-v4", turn_id: "t-v4", text: "look at the screen" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    const r = toolResultTexts(h, ["tc-1", "tc-2", "tc-3", "tc-4", "tc-5"]);
    for (let i = 1; i <= 5; i++) {
      assert.match(r[`tc-${i}`]!, /vision model sent no JSON/);
      assert.ok(!r[`tc-${i}`]!.includes("no model for pictures") && !r[`tc-${i}`]!.includes("No model is set up"), r[`tc-${i}`]);
    }
    assert.equal(h.fake.upstreamRequests.length, 11); // 6 chat requests + 5 vision-model requests
  });
});
