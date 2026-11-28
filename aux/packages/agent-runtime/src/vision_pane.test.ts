// C1b: vision_analyze looks at a canvas pane by its pane id; screenshot bytes reach the vision model,
// and the ledger records only the sha256 frame_hash.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { CorePaneHost, paneCoreFrom } from "./pane-host.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
  { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools", "image"] },
];

const PROFILE: AgentProfile = {
  persona: "p",
  role: "worker",
  model: "claude-test",
  toolsets: ["vision", "pane"],
  learning: { review: false },
  caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

test("C1b: vision_analyze on a pane id sends fake driver screenshot to vision model and writes only sha256 to ledger", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c1b-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-c1b-home-"));
  const paneCore = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: paneCore.api });
  const opened = await ctl.open({ agentId: "test-agent", sessionId: "s1", url: "https://shop.example/orders" });
  const paneId = opened.pane.pane_id;
  // Fake driver returns a distinct base64 image for Page.captureScreenshot.
  const expectedBase64 = Buffer.from("fake-png-bytes-for-c1b").toString("base64");
  const actor = ctl.get(paneId)!.actor;
  const origSend = actor.driver.cdp.send.bind(actor.driver.cdp);
  actor.driver.cdp.send = (async (method: string, params?: unknown, opts?: unknown) => {
    if (method === "Page.captureScreenshot") return { data: expectedBase64 };
    return origSend(method as never, params as never, opts as never);
  }) as typeof actor.driver.cdp.send;

  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  auxBus.onRequest(() => ({}));
  await bus.request("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });

  fake.setRpcHandler(async (method, params) => {
    const p = (params ?? {}) as Record<string, unknown>;
    if (method === "pane.list") return { panes: ctl.list("test-agent") };
    if (method === "pane.act") {
      return await ctl.act(String(p.pane_id ?? ""), "test-agent", p.request as never, {
        ...(typeof p.intent === "string" ? { intent: p.intent } : {}),
      });
    }
    return RPC_UNHANDLED;
  });

  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: PROFILE,
    catalog: CATALOG,
    retryBackoffsMs: [10],
    paneHost: new CorePaneHost(paneCoreFrom(core)),
  });

  cleanups.push(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    await ctl.closeAll("stop");
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-v1", name: "vision_analyze", input: { image: paneId, question: "What is on the page?" } }] });
  fake.enqueueStep({ type: "http_error", status: 200, body: JSON.stringify({ content: [{ type: "text", text: "It shows the orders page." }] }) });
  fake.enqueueStep({ type: "anthropic_text", chunks: ["The orders page is visible."] });

  const out = (await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: `Look at pane ${paneId}` })) as { stop_reason?: string };
  assert.equal(out.stop_reason, "end");

  // Upstream request #1 (index 1) is the vision_analyze call to the vision model.
  const visionReq = fake.upstreamRequests[1]?.parsedBody as { messages?: Array<{ content?: Array<{ type?: string; source?: { media_type?: string; data?: string } }> }> } | undefined;
  const imgBlock = visionReq?.messages?.[0]?.content?.find((b) => b.type === "image");
  assert.ok(imgBlock, "vision_analyze must send an image block to the model");
  assert.equal(imgBlock.source?.media_type, "image/jpeg");
  assert.equal(imgBlock.source?.data, expectedBase64);

  // Upstream request #2 (index 2) carries the vision_analyze tool_result back to the agent model.
  const turnMsgs = JSON.stringify(fake.upstreamRequests[2]?.parsedBody?.messages ?? []);
  assert.match(turnMsgs, /It shows the orders page\./);

  // Ledger must hold only the sha256 frame_hash, never the screenshot base64.
  const obs = paneCore.sink.events.filter((e) => e.kind === "pane_observed" && e.payload.kind === "screenshot");
  assert.equal(obs.length, 1);
  assert.match(String(obs[0]!.payload.frame_hash), /^sha256:/);
  assert.equal(JSON.stringify(paneCore.sink.events).includes(expectedBase64), false);
});
