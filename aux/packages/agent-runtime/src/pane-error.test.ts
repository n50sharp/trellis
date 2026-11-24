// Card t_2b450745 (e2e008 S06): a pane tool whose host throws a coded error (the A10 controller's E_FORBIDDEN while
// the owner holds the lease) must reach the model as a tool_result carrying the code and the message, not empty.
// Real runtime, real tool registry, fake core and scripted upstream at the process edge.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoreClient } from "@trellis/aux-sdk";
import type { PaneToolHost } from "@trellis/tools";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { CorePaneHost, paneCoreFrom } from "./pane-host.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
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

const PROFILE = {
  persona: "You are a helpful test agent.",
  role: "worker",
  model: "claude-test",
  toolsets: ["pane"],
  caps: { turns: 10, tool_calls: 10, input_tokens: 5_000_000, wall_s: 60 },
} as AgentProfile;

class CodedError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const HELD = "pane p-1 is held by human:owner@x (lease human); the agent may act only after hand back";

function heldHost(): PaneToolHost {
  const view = { pane_id: "p-1", app: "example.test", url: "https://example.test/", lease: { state: "human", holder: "human:owner@x" } };
  return {
    open: async () => ({ pane: view }) as never,
    snapshot: async () => ({ text: "", url: view.url }),
    act: async () => {
      throw new CodedError("E_FORBIDDEN", HELD);
    },
    yieldLease: async () => view.lease as never,
    list: () => [view] as never,
  } as PaneToolHost;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function heldActText(viaCore: boolean): Promise<{ text: string | undefined; isError: unknown }> {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-paneerr-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-paneerr-home-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  auxBus.onRequest(() => ({}));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    retryBackoffsMs: [10, 20, 40],
    paneHost: viaCore ? new CorePaneHost(paneCoreFrom(core)) : heldHost(),
  });
  cleanups.push(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  if (viaCore) {
    // The core's pane.act proxy forwards the controller's code and message unchanged (core/internal/api/pane_tools.go).
    let acts = 0;
    fake.setRpcHandler((method) => {
      if (method === "pane.list") return { panes: [] };
      if (method === "pane.act" && ++acts === 1) return { ok: true, step: 1, kind: "click", summary: "clicked Search", event_id: "ev-1" };
      if (method === "pane.act") throw new CodedError("E_FORBIDDEN", HELD);
      return RPC_UNHANDLED;
    });
  }
  let req = 1;
  if (viaCore) {
    // e2e008 S06: an earlier turn clicked the same ref while the agent held the pane.
    fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-focus", name: "pane_act", input: { pane_id: "p-1", kind: "click", ref: "e1", intent: "Focus search" } }] });
    fake.enqueueStep({ type: "anthropic_text", chunks: ["focused"] });
    await auxBus.call("turn.run", { session_id: "s-1", turn_id: "t-0", text: "focus the search box" });
    req = 3;
  }
  fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-act", name: "pane_act", input: { pane_id: "p-1", kind: "type", ref: "e1", text: "hello", intent: "search" } }] });
  fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
  await auxBus.call("turn.run", { session_id: "s-1", turn_id: "t-1", text: "type hello in the search box" });

  const msgs = fake.upstreamRequests[req]!.parsedBody!.messages as Array<{ role: string; content: unknown }>;
  let text: string | undefined;
  let isError: unknown;
  for (const m of msgs) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content as Array<{ type: string; tool_use_id?: string; content?: unknown; is_error?: unknown }>) {
      if (b.type !== "tool_result" || b.tool_use_id !== "tc-act") continue;
      isError = b.is_error;
      text = typeof b.content === "string" ? b.content : (b.content as Array<{ text?: string }>).map((x) => x.text ?? "").join("\n");
    }
  }
  return { text, isError };
}

for (const viaCore of [false, true]) {
  test(`pane_act E_FORBIDDEN reaches the model as tool_result text with code and message (${viaCore ? "CorePaneHost over core RPC" : "direct host"})`, async () => {
    const { text, isError } = await heldActText(viaCore);
    assert.ok(text !== undefined, "the model got a tool_result for pane_act");
    assert.equal(isError, true);
    assert.equal(text, `E_FORBIDDEN ${HELD}`);
  });
}
