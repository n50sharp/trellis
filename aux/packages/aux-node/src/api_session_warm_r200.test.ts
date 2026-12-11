// R200 F4 (docs/ux/v112/r200-chat-speed.md section 3, card F4): aux-node session.warm bus method
// forwards to agent bus session.warm (listed in schema/v1/aux-api.json).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "../../agent-runtime/src/bus.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream, testEndpoint } from "../../agent-runtime/src/test-harness.ts";
import type { AgentProfile, CatalogModel } from "../../agent-runtime/src/types.ts";
import { startAuxApiServer } from "./api.ts";
import { connectAuxRpc } from "./wire_turns.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

test("R200 F4: schema/v1/aux-api.json lists session.warm under methods and bus", () => {
  const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "schema/v1/aux-api.json"), "utf8")) as {
    methods?: Record<string, { params?: Record<string, string>; result?: Record<string, string> }>;
    bus?: Record<string, { from?: string; params?: Record<string, string>; result?: Record<string, string> }>;
  };

  const method = schema.methods?.["session.warm"];
  assert.ok(method, "schema/v1/aux-api.json methods['session.warm'] exists");
  assert.equal(method.params?.agent, "string");
  assert.equal(method.params?.session_id, "string");
  assert.equal(method.result?.ok, "bool");

  const bus = schema.bus?.["session.warm"];
  assert.ok(bus, "schema/v1/aux-api.json bus['session.warm'] exists");
  assert.equal(bus.from, "aux");
  assert.equal(bus.params?.session_id, "string");
  assert.equal(bus.result?.ok, "bool");
});

test("R200 F4: aux-node session.warm starts stopped agent and forwards session.warm to the agent bus", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aux-api-warm-r200-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(path.join(configDir, "agents"), { recursive: true });
  fs.writeFileSync(
    path.join(configDir, "models.toml"),
    [
      "[model.claude-warm]",
      'provider = "anthropic"',
      'api = "anthropic-messages"',
      'egress_profile = "anthropic"',
      "context_window = 200000",
      "max_output = 4096",
      "cost_input = 3.0",
      "cost_output = 15.0",
      "cost_cache_read = 0.3",
      "cost_cache_write = 3.75",
      'capabilities = ["text", "tools"]',
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(configDir, "agents", "overlord-assist.toml"),
    ['persona = "Helpful"', 'role = "worker"', 'model = "claude-warm"', 'toolsets = ["files"]', ""].join("\n"),
  );

  const fake = await startFakeCoreAndUpstream();
  const cleanups: Array<() => unknown> = [];
  t.after(async () => {
    for (const c of cleanups.reverse()) await c();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const warmed: Array<{ session_id?: string }> = [];
  let stopped = false;

  const startFakeAgent = async (launch_id: string): Promise<void> => {
    const bus = await connectBus(fake.coreEndpoint);
    cleanups.push(() => bus.close());
    await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
      agent: "overlord-assist",
      launch_id,
      version: "0.0.0",
    });
    bus.onRequest(async (method, params) => {
      if (method === "session.warm") {
        warmed.push(params as { session_id?: string });
        return { ok: true };
      }
      throw Object.assign(new Error(`unexpected ${method}`), { code: "E_NOT_FOUND" });
    });
  };

  fake.setRpcHandler((method) => {
    if (method === "stop.status") return { local: stopped, fleet: false, kill_inflight: false };
    if (method === "health.ping" || method === "proc.signal") return { ok: true };
    if (method === "proc.list") return { launches: [] };
    if (method === "proc.launch") {
      void startFakeAgent("L-warm");
      return { launch_id: "L-warm" };
    }
    return RPC_UNHANDLED;
  });

  const auxCore = new CoreClient({ endpoint: fake.coreEndpoint });
  cleanups.push(() => auxCore.close());
  const sock = testEndpoint("trellis-aux-warm-r200");
  cleanups.push(sock.cleanup);
  const server = await startAuxApiServer({
    socketPath: sock.endpoint,
    configDir,
    stateDir: path.join(dir, "state"),
    core: auxCore,
    log: () => undefined,
  });
  cleanups.push(() => server.close());

  const rpc = await connectAuxRpc(sock.endpoint);
  cleanups.push(() => rpc.close?.());

  const res = (await rpc.call("session.warm", { agent: "overlord-assist", session_id: "s-bus-warm" })) as { ok?: boolean };
  assert.equal(res.ok, true);
  assert.deepEqual(warmed, [{ session_id: "s-bus-warm" }]);

  await assert.rejects(
    rpc.call("session.warm", { agent: "overlord-assist" }),
    (err: { code?: string; message?: string }) => err.code === "E_BAD_REQUEST" || /session_id/i.test(String(err.message)),
  );

  stopped = true;
  await assert.rejects(
    rpc.call("session.warm", { agent: "overlord-assist", session_id: "s-bus-warm-2" }),
    (err: { code?: string; message?: string }) => err.code === "E_STOPPED" || /stop/i.test(String(err.message)),
  );
});
