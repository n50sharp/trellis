// Process entry point for trellis-agent (`node main.ts`).
// v1.1.0 C18: every agent process runs without the in-agent review and curator (background/mode.ts); both are jobs of
// the background agent (background/main.ts), so nothing of that work slows a reply.
// Spec: schema/v1/aux-api.json transport.agent_bus & bus.hello, specs/003-m1-agent-thinks/plan.md.
// Reads only TRELLIS_AGENT, TRELLIS_CORE_SOCKET, TRELLIS_WORKSPACE, and optional TRELLIS_LAUNCH_ID;
// never reads aux config files (profile and catalog come exclusively from bus.hello).

import { CoreClient, SDK_VERSION } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { AGENT_PROCESS_OPTIONS } from "./background/mode.ts";
import { paneCoreFrom, probePaneHost } from "./pane-host.ts";
import type { BusHelloResult } from "./types.ts";

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`missing required environment variable ${name}`);
  }
  return val;
}

async function run(): Promise<void> {
  const agentId = requireEnv("TRELLIS_AGENT");
  const coreSocket = requireEnv("TRELLIS_CORE_SOCKET");
  const workspace = requireEnv("TRELLIS_WORKSPACE");
  const launchId = process.env.TRELLIS_LAUNCH_ID?.trim() ?? "";

  const core = new CoreClient({ endpoint: coreSocket, clientVersion: SDK_VERSION });
  await core.hello({ api: ["core.v1"] });

  const bus = await connectBus(coreSocket);
  const hello = await bus.request<BusHelloResult>("bus.hello", {
    agent: agentId,
    launch_id: launchId,
    version: SDK_VERSION,
  });

  // Pane tools only when this node's core answers pane.list (A10 controller in aux-node, [pane] enabled).
  const paneHost = await probePaneHost(paneCoreFrom(core), agentId);

  const runtime = new AgentRuntime({
    agentId,
    workspace,
    coreEndpoint: coreSocket,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    ...(paneHost ? { paneHost } : {}),
    ...AGENT_PROCESS_OPTIONS,
  });

  // v1.2.0 M7: one 'mem' line now and every 5 minutes (rss, heap, sessions in memory, evictions)
  runtime.startMemLog();

  const shutdown = async () => {
    await runtime.close();
    bus.close();
    await core.close();
  };

  const onSig = () => {
    void shutdown().finally(() => process.exit(0));
  };
  process.once("SIGINT", onSig);
  process.once("SIGTERM", onSig);

  await bus.closed;
  process.removeListener("SIGINT", onSig);
  process.removeListener("SIGTERM", onSig);
  await shutdown();
}

run().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${JSON.stringify({ level: "error", msg: "trellis-agent fatal", error: msg })}\n`);
  process.exit(1);
});
