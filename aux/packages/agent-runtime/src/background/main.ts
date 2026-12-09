// v1.1.0 C18 (docs/78-v110-design.md 6.2, 6.3, 6.7): process entry of the background agent ("Background work · <machine>"),
// the same agent-runtime package started in background mode by aux-node (background.ts BACKGROUND_ENTRYPOINT, core
// proc.launch with caps.cpu_pct). No chat input, no recall injection, no persona: it lowers its own CPU priority, says
// bus.hello like any agent (so it is listed, R180: no hidden session), then loops bg.next -> job -> bg.done until aux-node
// stops it (15 min with nothing to do) or the bus closes. Any other bus request is refused with a plain line.
// Reads only TRELLIS_AGENT, TRELLIS_CORE_SOCKET, TRELLIS_WORKSPACE and TRELLIS_LAUNCH_ID, like main.ts.
import os from "node:os";
import { CoreClient, CoreError, SDK_VERSION } from "@trellis/aux-sdk";
import { createAgentFiles } from "@trellis/skills";
import { connectBus } from "../bus.ts";
import { resolveBackgroundProfile } from "../profile.ts";
import type { BusHelloResult } from "../types.ts";
import { lowerPriority, NOT_A_CHAT } from "./mode.ts";
import { BackgroundRuntime } from "./runtime.ts";

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`missing required environment variable ${name}`);
  return val;
}

function logLine(level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify({ level, msg, agent: "background", ...(fields ?? {}) })}\n`);
}

async function run(): Promise<void> {
  lowerPriority((m) => logLine("warn", m));
  const agentId = requireEnv("TRELLIS_AGENT");
  const coreSocket = requireEnv("TRELLIS_CORE_SOCKET");
  const workspace = requireEnv("TRELLIS_WORKSPACE");
  const launchId = process.env.TRELLIS_LAUNCH_ID?.trim() ?? "";

  const core = new CoreClient({ endpoint: coreSocket, clientVersion: SDK_VERSION });
  await core.hello({ api: ["core.v1"] });
  const bus = await connectBus(coreSocket);
  const hello = await bus.request<BusHelloResult>("bus.hello", { agent: agentId, launch_id: launchId, version: SDK_VERSION });
  const profile = resolveBackgroundProfile(hello.profile);
  const home = os.homedir();
  const files = createAgentFiles({
    home,
    append: async (events) => {
      await core.ledgerAppend(events.map((ev) => ({ kind: ev.kind, agent_id: agentId, session_id: null, turn_id: null, sensitivity: ev.sensitivity, payload: ev.payload })));
    },
    enabled: profile.skills,
    budgets: profile.notes,
  });

  let open = true;
  bus.onRequest(() => {
    throw new CoreError({ code: "E_UNAVAILABLE", message: NOT_A_CHAT, retryable: false });
  });
  const runtime = new BackgroundRuntime({
    bus,
    env: { bus, coreEndpoint: coreSocket, catalog: hello.catalog, profile, skills: files.skills, home, workspace },
    appendUsage: (u, sessionId) => core.ledgerAppend([{ kind: "usage", agent_id: agentId, session_id: sessionId, turn_id: null, sensitivity: "internal", payload: u }]),
    alive: () => open,
    log: (level, msg, fields) => logLine(level, msg, fields),
  });

  const shutdown = async () => {
    open = false;
    await runtime.close();
    bus.close();
    await core.close();
  };
  const onSig = () => {
    void shutdown().finally(() => process.exit(0));
  };
  process.once("SIGINT", onSig);
  process.once("SIGTERM", onSig);
  logLine("info", "background agent started", { pid: process.pid });

  void bus.closed.then(() => {
    open = false;
    void runtime.close();
  });
  await runtime.start();
  await shutdown();
}

run().catch((err: unknown) => {
  logLine("error", "background agent fatal", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
