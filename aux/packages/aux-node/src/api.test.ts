// Integration tests for aux.v1 local API, agent bus, session projection, model.set, E_STOPPED, and main.ts.
// Specification references:
// - schema/v1/aux-api.json (aux.v1 methods, agent bus, event notifications)
// - specs/003-m1-agent-thinks/plan.md ("How the pieces talk", "Agent bus (changed 2026-11-21)")
// - specs/003-m1-agent-thinks/spec.md scenarios 2, 4-8

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CoreClient, CoreError, JsonRpcPeer, generateUuidV7 } from "@trellis/aux-sdk";

import { resolveAuxSocketPath, startAuxApiServer } from "./api.ts";
import { connect, helloAgent, startFakeCore, tempDir, tempEndpoint, waitFor, writeConfig } from "./testutil.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAIN_PATH = path.join(THIS_DIR, "main.ts");

let testSeq = 0;

interface FakeLedgerEntry {
  seq: number;
  event_id: string;
  node_id: string;
  ts: string;
  agent_id: string;
  session_id: string;
  turn_id: string;
  kind: string;
  principal: string;
  sensitivity: string;
  payload: unknown;
  payload_hash: string;
  prev_hash: string;
  hash: string;
}

interface FakeLaunch {
  launch_id: string;
  pid: number;
  principal: string;
  kind: string;
  owner_agent: string;
  os_user: string;
  exe: string;
  argv: string[];
  started_at: string;
  state: "running" | "exited";
  paused: boolean;
  endpoint: string;
}

interface FakeCoreHarness {
  auxCoreEndpoint: string;
  launches: FakeLaunch[];
  signals: Array<{ launch_id: string; signal: string }>;
  ledger: FakeLedgerEntry[];
  setStopped(stopped: boolean): void;
  closeAgentBus(agent: string): void;
  setRejectFirstBusMessage(reject: boolean): void;
  close(): Promise<void>;
}

/**
 * Starts a fake core server implementing core.hello, health.ping, proc.launch, proc.signal,
 * proc.list, bus.attach/bus.connect relay, ledger.read, and stop.status, plus an in-process
 * fake agent on the other side of the relayed bus.
 */
async function startFakeCoreWithAgent(opts?: {
  wrongFirstBusMsg?: boolean;
}): Promise<FakeCoreHarness> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-fake-core-"));
  const auxCoreEndpoint = tempEndpoint(tmpDir, "core-aux");

  const launches: FakeLaunch[] = [];
  const signals: Array<{ launch_id: string; signal: string }> = [];
  const ledger: FakeLedgerEntry[] = [];
  let stopped = false;
  let rejectFirstBusMsg = opts?.wrongFirstBusMsg ?? false;
  let launchCounter = 0;
  let seqCounter = 0;

  const activeAgentPeers = new Map<string, { peer: JsonRpcPeer; socket: net.Socket; server: net.Server }>();
  const coreConnections = new Set<net.Socket>();

  const appendLedger = (
    agent: string,
    session_id: string,
    turn_id: string,
    kind: string,
    payload: unknown,
  ): string => {
    const seq = ++seqCounter;
    const event_id = generateUuidV7();
    ledger.push({
      seq,
      event_id,
      node_id: "n-test",
      ts: new Date(1763700000000 + seq * 1000).toISOString(),
      agent_id: agent,
      session_id,
      turn_id,
      kind,
      principal: `agent:${agent}`,
      sensitivity: "internal",
      payload,
      payload_hash: "sha256:00",
      prev_hash: "sha256:00",
      hash: "sha256:00",
    });
    return event_id;
  };

  // Start a per-agent fake core socket so the fake agent uses real bus.connect {} -> raw JSON-RPC relay!
  const spawnFakeAgent = async (launch: FakeLaunch): Promise<void> => {
    const agentEP = launch.endpoint;
    const agentBusServer = net.createServer((coreSideAgentSock) => {
      coreConnections.add(coreSideAgentSock);
      coreSideAgentSock.on("close", () => coreConnections.delete(coreSideAgentSock));
      coreSideAgentSock.on("error", () => {});
      let rx = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        rx = Buffer.concat([rx, chunk]);
        const nl = rx.indexOf(0x0a);
        if (nl === -1) return;
        const line = rx.subarray(0, nl).toString("utf8");
        const rest = rx.subarray(nl + 1);
        coreSideAgentSock.removeListener("data", onData);
        const req = JSON.parse(line) as { id: string; method: string };
        assert.equal(req.method, "bus.connect");
        coreSideAgentSock.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } }) + "\n");
        // Wait for aux side attach, then bridge sockets!
        pendingAgentSide.set(launch.owner_agent, { sock: coreSideAgentSock, rest });
        tryBridge(launch.owner_agent);
      };
      coreSideAgentSock.on("data", onData);
    });

    await new Promise<void>((resolve, reject) => {
      agentBusServer.once("error", reject);
      agentBusServer.listen(agentEP, () => {
        agentBusServer.removeListener("error", reject);
        resolve();
      });
    });

    // Connect fake agent client to agentEP and send bus.connect {}
    const agentSock = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.createConnection({ path: agentEP });
      s.once("error", reject);
      s.once("connect", () => {
        s.removeListener("error", reject);
        resolve(s);
      });
    });

    agentSock.write(JSON.stringify({ jsonrpc: "2.0", id: "bc-1", method: "bus.connect", params: {} }) + "\n");

    const { initialBuf } = await new Promise<{ initialBuf: Buffer }>((resolve, reject) => {
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        buf = Buffer.concat([buf, chunk]);
        const nl = buf.indexOf(0x0a);
        if (nl === -1) return;
        agentSock.removeListener("data", onData);
        const line = buf.subarray(0, nl).toString("utf8");
        const resp = JSON.parse(line) as { result?: { ok?: boolean } };
        if (resp.result?.ok !== true) {
          reject(new Error(`bus.connect failed: ${line}`));
          return;
        }
        resolve({ initialBuf: buf.subarray(nl + 1) });
      };
      agentSock.on("data", onData);
    });

    const agentPeer = new JsonRpcPeer(agentSock, { initialBuffer: initialBuf });
    activeAgentPeers.set(launch.owner_agent, {
      peer: agentPeer,
      socket: agentSock,
      server: agentBusServer,
    });

    let activeModel = "claude-sonnet-4-6";
    const sessionModels = new Map<string, string>();
    const cancelledSessions = new Set<string>();

    agentPeer.handle("turn.run", async (rawParams) => {
      const p = rawParams as { session_id: string; turn_id: string; text: string; model?: string };
      const model = p.model ?? sessionModels.get(p.session_id) ?? activeModel;

      const userEvId = appendLedger(launch.owner_agent, p.session_id, p.turn_id, "user_msg", {
        content: [{ type: "text", text: p.text }],
        model,
      });

      const emit = (type: string, data: Record<string, unknown>, ledger_event_id?: string): void => {
        agentPeer.notify("event", {
          agent: launch.owner_agent,
          session_id: p.session_id,
          turn_id: p.turn_id,
          type,
          ...(ledger_event_id ? { ledger_event_id } : {}),
          data,
        });
      };

      emit("turn_start", { model }, userEvId);

      if (p.text.includes("slow-turn")) {
        for (let i = 0; i < 20; i++) {
          if (cancelledSessions.has(p.session_id)) {
            cancelledSessions.delete(p.session_id);
            emit("turn_end", { stop_reason: "cancelled", usage: { input: 1, output: 0 } });
            return { stop_reason: "cancelled", usage: { input: 1, output: 0 } };
          }
          emit("message_update", { delta: `chunk-${i} ` });
          await new Promise((r) => setTimeout(r, 20));
        }
      }

      emit("message_update", { delta: "Hello " });
      emit("message_update", { delta: "world!" });

      const replyText = `Reply to "${p.text}" using ${model}`;
      const asstEvId = appendLedger(launch.owner_agent, p.session_id, p.turn_id, "assistant_msg", {
        content: [{ type: "text", text: replyText }],
        model,
      });
      emit("message_end", { content: [{ type: "text", text: replyText }] }, asstEvId);
      if (p.text.includes("ctx-report")) emit("context_usage", { used: 4321, budget: 655_200, window: 1_000_000, model, mission_id: "m-d5" });
      const usage = { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.001 };
      emit("turn_end", { stop_reason: "end", usage });
      return { stop_reason: "end", usage };
    });

    agentPeer.handle("context.usage", () => ({ used: 0, budget: 655_200, window: 1_000_000, model: "claude-sonnet-4-6" }));

    agentPeer.handle("turn.cancel", (rawParams) => {
      const p = rawParams as { session_id: string };
      cancelledSessions.add(p.session_id);
      return { ok: true };
    });

    agentPeer.handle("model.set", (rawParams) => {
      const p = rawParams as { scope: "agent" | "session"; session_id?: string; model: string };
      const from = p.scope === "session" && p.session_id ? (sessionModels.get(p.session_id) ?? activeModel) : activeModel;
      if (p.scope === "agent") {
        activeModel = p.model;
      } else if (p.session_id) {
        sessionModels.set(p.session_id, p.model);
      }
      appendLedger(launch.owner_agent, p.session_id ?? "", "", "model_change", {
        scope: p.scope,
        from,
        to: p.model,
      });
      return { ok: true };
    });

    // Send bus.hello (or invalid first message if testing refusal)
    if (rejectFirstBusMsg) {
      agentPeer.call("turn.run", { session_id: "s", turn_id: "t", text: "hi" }).catch(() => {});
    } else {
      const helloRes = await agentPeer
        .call<{ profile: { model: string }; catalog: unknown[] }>("bus.hello", {
          agent: launch.owner_agent,
          launch_id: launch.launch_id,
          version: "0.1.0",
        })
        .catch(() => null);
      if (helloRes?.profile?.model) {
        activeModel = helloRes.profile.model;
      }
    }
  };

  const pendingAuxSide = new Map<string, { sock: net.Socket; rest: Buffer }>();
  const pendingAgentSide = new Map<string, { sock: net.Socket; rest: Buffer }>();

  const tryBridge = (agent: string): void => {
    const auxSide = pendingAuxSide.get(agent);
    const agSide = pendingAgentSide.get(agent);
    if (!auxSide || !agSide) return;
    pendingAuxSide.delete(agent);
    pendingAgentSide.delete(agent);

    if (auxSide.rest.length > 0) agSide.sock.write(auxSide.rest);
    if (agSide.rest.length > 0) auxSide.sock.write(agSide.rest);

    auxSide.sock.pipe(agSide.sock);
    agSide.sock.pipe(auxSide.sock);
    auxSide.sock.on("close", () => agSide.sock.destroy());
    agSide.sock.on("close", () => auxSide.sock.destroy());
  };

  const coreServer = net.createServer((socket) => {
    coreConnections.add(socket);
    socket.on("close", () => coreConnections.delete(socket));
    socket.on("error", () => {});

    let rx = Buffer.alloc(0);
    let takenOver = false;

    const onData = (chunk: Buffer): void => {
      if (takenOver) return;
      rx = Buffer.concat([rx, chunk]);
      let nl: number;
      while ((nl = rx.indexOf(0x0a)) !== -1) {
        const line = rx.subarray(0, nl).toString("utf8");
        rx = rx.subarray(nl + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line) as {
          id: string;
          method: string;
          params?: Record<string, unknown>;
        };

        if (req.method === "bus.attach") {
          takenOver = true;
          socket.removeListener("data", onData);
          const p = req.params as { agent: string; launch_id: string };
          const found = launches.find(
            (l) => l.owner_agent === p.agent && l.launch_id === p.launch_id && l.state === "running",
          );
          if (!found) {
            socket.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                error: { code: -32000, message: "not running", data: { code: "E_NOT_FOUND", message: "not running", retryable: false } },
              }) + "\n",
            );
            socket.destroy();
            return;
          }
          socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } }) + "\n");
          pendingAuxSide.set(p.agent, { sock: socket, rest: rx });
          tryBridge(p.agent);
          return;
        }

        const reply = (result: unknown): void => {
          socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
        };
        const replyErr = (code: string, message: string): void => {
          socket.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32000, message, data: { code, message, retryable: false } },
            }) + "\n",
          );
        };

        switch (req.method) {
          case "core.hello":
            reply({ core_version: "0.1.0", api_versions: ["core.v1"], node_id: "n-test", role: "minion", principal: "aux" });
            break;
          case "health.ping":
            reply({ ok: true });
            break;
          case "stop.status":
            reply({ local: stopped, fleet: false, kill_inflight: false });
            break;
          case "proc.launch": {
            if (stopped) {
              replyErr("E_STOPPED", "emergency stop active");
              break;
            }
            const p = req.params as { kind: string; owner_agent: string; argv: string[] };
            const launch_id = `L-${++launchCounter}`;
            const launch: FakeLaunch = {
              launch_id,
              pid: 10000 + launchCounter,
              principal: `agent:${p.owner_agent}`,
              kind: p.kind,
              owner_agent: p.owner_agent,
              os_user: `trellis-a-${p.owner_agent}`,
              exe: p.argv[0],
              argv: p.argv,
              started_at: new Date().toISOString(),
              state: "running",
              paused: false,
              endpoint: tempEndpoint(tmpDir, `core-agent-${launch_id}`),
            };
            launches.push(launch);
            reply({ launch_id, endpoint: launch.endpoint, pid: launch.pid, os_user: launch.os_user });
            void spawnFakeAgent(launch).catch(() => {});
            break;
          }
          case "proc.signal": {
            const p = req.params as { launch_id: string; signal: string };
            signals.push(p);
            const found = launches.find((l) => l.launch_id === p.launch_id);
            if (!found) {
              replyErr("E_NOT_FOUND", "launch not found");
              break;
            }
            if (p.signal === "pause") found.paused = true;
            if (p.signal === "resume") found.paused = false;
            if (p.signal === "stop" || p.signal === "kill") {
              found.state = "exited";
              const entry = activeAgentPeers.get(found.owner_agent);
              if (entry) {
                entry.peer.close();
                entry.socket.destroy();
                entry.server.close();
                activeAgentPeers.delete(found.owner_agent);
              }
            }
            reply({ ok: true });
            break;
          }
          case "proc.list": {
            const p = (req.params ?? {}) as { filter?: { owner_agent?: string; state?: string; kind?: string } };
            const filtered = launches.filter((l) => {
              if (p.filter?.owner_agent && l.owner_agent !== p.filter.owner_agent) return false;
              if (p.filter?.state && l.state !== p.filter.state) return false;
              if (p.filter?.kind && l.kind !== p.filter.kind) return false;
              return true;
            });
            reply({ launches: filtered });
            break;
          }
          case "ledger.read": {
            const p = (req.params ?? {}) as {
              from_seq?: number;
              limit?: number;
              filter?: { kinds?: string[]; session_id?: string; agent_id?: string };
            };
            const fromSeq = p.from_seq && p.from_seq >= 1 ? p.from_seq : 1;
            const limit = p.limit && p.limit > 0 && p.limit <= 500 ? p.limit : 500;
            const matched = ledger.filter((ev) => {
              if (ev.seq < fromSeq) return false;
              if (p.filter?.kinds?.length && !p.filter.kinds.includes(ev.kind)) return false;
              if (p.filter?.session_id && ev.session_id !== p.filter.session_id) return false;
              if (p.filter?.agent_id && ev.agent_id !== p.filter.agent_id) return false;
              return true;
            });
            reply({ events: matched.slice(0, limit) });
            break;
          }
          case "ledger.append": {
            const p = (req.params ?? {}) as { events?: Array<Record<string, unknown>> };
            const events = Array.isArray(p.events) ? p.events : [];
            const receipts = events.map((ev) => {
              const seq = ++seqCounter;
              const event_id = generateUuidV7();
              const ts = new Date(1763700000000 + seq * 1000).toISOString();
              ledger.push({
                seq,
                event_id,
                node_id: "n-test",
                ts,
                agent_id: typeof ev.agent_id === "string" ? ev.agent_id : "",
                session_id: typeof ev.session_id === "string" ? ev.session_id : "",
                turn_id: typeof ev.turn_id === "string" ? ev.turn_id : "",
                kind: String(ev.kind),
                principal: "aux",
                sensitivity: typeof ev.sensitivity === "string" ? ev.sensitivity : "internal",
                payload: ev.payload ?? {},
                payload_hash: "sha256:00",
                prev_hash: "sha256:00",
                hash: "sha256:00",
              });
              return { event_id, seq, hash: "sha256:00", ts };
            });
            reply({ receipts });
            break;
          }
          default:
            replyErr("E_NOT_FOUND", `unknown method ${req.method}`);
        }
      }
    };
    socket.on("data", onData);
  });

  await new Promise<void>((resolve, reject) => {
    coreServer.once("error", reject);
    coreServer.listen(auxCoreEndpoint, () => {
      coreServer.removeListener("error", reject);
      resolve();
    });
  });

  return {
    auxCoreEndpoint,
    launches,
    signals,
    ledger,
    setStopped(v: boolean) {
      stopped = v;
    },
    closeAgentBus(agent: string) {
      const entry = activeAgentPeers.get(agent);
      if (entry) {
        entry.peer.close();
        entry.socket.destroy();
        entry.server.close();
        activeAgentPeers.delete(agent);
      }
      const running = launches.find((l) => l.owner_agent === agent && l.state === "running");
      if (running) running.state = "exited";
    },
    setRejectFirstBusMessage(v: boolean) {
      rejectFirstBusMsg = v;
    },
    async close() {
      for (const entry of activeAgentPeers.values()) {
        entry.peer.close();
        entry.socket.destroy();
        entry.server.close();
      }
      activeAgentPeers.clear();
      for (const c of coreConnections) c.destroy();
      await new Promise<void>((resolve) => coreServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function connectAuxClient(endpoint: string): Promise<{ peer: JsonRpcPeer; socket: net.Socket }> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ path: endpoint });
    s.once("error", reject);
    s.once("connect", () => {
      s.removeListener("error", reject);
      resolve(s);
    });
  });
  return { peer: new JsonRpcPeer(socket), socket };
}

function setupTestConfigDir(): { configDir: string; cleanup: () => void } {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-conf-"));
  fs.mkdirSync(path.join(configDir, "agents"), { recursive: true });
  fs.writeFileSync(
    path.join(configDir, "models.toml"),
    `
[model.claude-sonnet-4-6]
provider = "anthropic"
api = "anthropic-messages"
egress_profile = "anthropic"
context_window = 200000
max_output = 8192
cost_input = 3.0
cost_output = 15.0
cost_cache_read = 0.3
cost_cache_write = 3.75
capabilities = ["text", "tools"]

[model.gpt-4o]
provider = "openai"
api = "openai-completions"
egress_profile = "openai"
context_window = 128000
max_output = 4096
cost_input = 2.5
cost_output = 10.0
cost_cache_read = 1.25
cost_cache_write = 0.0
capabilities = ["text", "tools"]
`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(configDir, "agents", "coder.toml"),
    `# Coder agent profile
persona = "You are coder."
role = "coder"
model = "claude-sonnet-4-6"
fallback = ["gpt-4o"]
toolsets = ["files", "shell"]

[caps]
turns = 20
tool_calls = 60
input_tokens = 150000
wall_s = 120
`,
    "utf8",
  );
  return {
    configDir,
    cleanup: () => fs.rmSync(configDir, { recursive: true, force: true }),
  };
}

test("aux.v1 full lifecycle: agent.start idempotency, chat.send streaming, events.subscribe, session persistence across restart, model.set, agent.signal, E_STOPPED", async () => {
  const fakeCore = await startFakeCoreWithAgent();
  const { configDir, cleanup: cleanupCfg } = setupTestConfigDir();
  const sockTmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-sock-"));
  const auxSocket = tempEndpoint(sockTmp, "aux");
  const stateDir = path.join(sockTmp, "state");

  const coreClient = new CoreClient({ endpoint: fakeCore.auxCoreEndpoint });
  let auxSrv = await startAuxApiServer({
    socketPath: auxSocket,
    configDir,
    stateDir,
    core: coreClient,
  });

  try {
    if (process.platform !== "win32") {
      const mode = fs.statSync(auxSocket).mode & 0o777;
      assert.equal(mode, 0o600, "aux.sock must be mode 0600 on Linux");
    }

    const { peer: cli } = await connectAuxClient(auxSocket);
    const { peer: subCli } = await connectAuxClient(auxSocket);

    const subEvents: Array<Record<string, unknown>> = [];
    subCli.onNotification("event", (params) => {
      subEvents.push(params as Record<string, unknown>);
    });
    const subRes = await subCli.call<{ ok: boolean }>("events.subscribe", { agent: "coder" });
    assert.deepEqual(subRes, { ok: true });

    // 1. model.list
    const modelsRes = await cli.call<{ models: Array<{ id: string }> }>("model.list", {});
    assert.deepEqual(
      modelsRes.models.map((m) => m.id),
      ["claude-sonnet-4-6", "gpt-4o"],
    );

    // 2. agent.list initially stopped
    const list0 = await cli.call<{ agents: Array<{ agent: string; state: string; model: string; sessions: number }> }>(
      "agent.list",
      {},
    );
    // C18: the background agent's row (agents/background.toml, written at node start) is listed too
    assert.ok(list0.agents.some((a) => a.agent === "background"), "the background agent is listed before its first launch");
    assert.deepEqual(list0.agents.filter((a) => a.agent !== "background"), [
      { agent: "coder", state: "stopped", model: "claude-sonnet-4-6", sessions: 0 },
    ]);

    // 3. agent.start + idempotency
    const start1 = await cli.call<{ launch_id: string }>("agent.start", { agent: "coder" });
    const start2 = await cli.call<{ launch_id: string }>("agent.start", { agent: "coder" });
    assert.equal(start1.launch_id, start2.launch_id);
    assert.equal(fakeCore.launches.length, 1);

    // Verify argv passed to proc.launch matches [process.execPath, <slot>/packages/agent-runtime/src/main.ts]
    assert.equal(fakeCore.launches[0].argv[0], process.execPath);
    assert.ok(fakeCore.launches[0].argv[1].endsWith(path.join("packages", "agent-runtime", "src", "main.ts")));

    // 4. chat.send streams events in order and ends at turn_end
    const cliEvents: Array<{ type: string; turn_id: string; session_id: string; data: Record<string, unknown> }> = [];
    cli.onNotification("event", (params) => {
      cliEvents.push(params as { type: string; turn_id: string; session_id: string; data: Record<string, unknown> });
    });

    const chat1 = await cli.call<{ session_id: string; turn_id: string }>("chat.send", {
      agent: "coder",
      text: "Hello agent",
    });
    assert.ok(chat1.session_id.length > 0);
    assert.ok(chat1.turn_id.length > 0);

    // Wait for turn_end
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 2000;
      const poll = (): void => {
        if (cliEvents.some((e) => e.turn_id === chat1.turn_id && e.type === "turn_end")) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error("timed out waiting for turn_end"));
          return;
        }
        setTimeout(poll, 10);
      };
      poll();
    });

    assert.deepEqual(
      cliEvents.map((e) => e.type),
      ["turn_start", "message_update", "message_update", "message_end", "turn_end"],
    );
    assert.equal(cliEvents[0].data.model, "claude-sonnet-4-6");
    assert.equal(subEvents.length, 5, "events.subscribe connection also received all 5 events");

    // 5. model.set scope session & scope agent
    const setSess = await cli.call<{ ok: boolean }>("model.set", {
      agent: "coder",
      scope: "session",
      session_id: chat1.session_id,
      model: "gpt-4o",
    });
    assert.deepEqual(setSess, { ok: true });
    assert.ok(
      fs.readFileSync(path.join(configDir, "agents", "coder.toml"), "utf8").includes('model = "claude-sonnet-4-6"'),
      "session model.set must not modify agents/<agent>.toml",
    );

    const setAgent = await cli.call<{ ok: boolean }>("model.set", {
      agent: "coder",
      scope: "agent",
      model: "gpt-4o",
    });
    assert.deepEqual(setAgent, { ok: true });
    const tomlAfter = fs.readFileSync(path.join(configDir, "agents", "coder.toml"), "utf8");
    assert.ok(tomlAfter.includes('model = "gpt-4o"'));
    assert.ok(tomlAfter.includes('# Coder agent profile\npersona = "You are coder."'));

    // 6. chat.cancel
    const chatSlow = await cli.call<{ session_id: string; turn_id: string }>("chat.send", {
      agent: "coder",
      session_id: chat1.session_id,
      text: "slow-turn please",
    });
    const cancelRes = await cli.call<{ ok: boolean }>("chat.cancel", {
      agent: "coder",
      session_id: chatSlow.session_id,
    });
    assert.deepEqual(cancelRes, { ok: true });
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 2000;
      const poll = (): void => {
        if (cliEvents.some((e) => e.turn_id === chatSlow.turn_id && e.type === "turn_end")) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error("timed out waiting for cancelled turn_end"));
          return;
        }
        setTimeout(poll, 10);
      };
      poll();
    });

    // 7. agent.signal pause/resume/stop
    assert.deepEqual(await cli.call("agent.signal", { agent: "coder", signal: "pause" }), { ok: true });
    const listPaused = await cli.call<{ agents: Array<{ agent: string; state: string }> }>("agent.list", {});
    assert.equal(listPaused.agents.find((a) => a.agent === "coder")!.state, "paused");

    assert.deepEqual(await cli.call("agent.signal", { agent: "coder", signal: "resume" }), { ok: true });
    assert.deepEqual(await cli.call("agent.signal", { agent: "coder", signal: "stop" }), { ok: true });
    await new Promise((r) => setTimeout(r, 30));
    const listStopped = await cli.call<{ agents: Array<{ agent: string; state: string; sessions: number }> }>("agent.list", {});
    const coderStopped = listStopped.agents.find((a) => a.agent === "coder")!;
    assert.equal(coderStopped.state, "stopped");
    assert.equal(coderStopped.sessions, 1);

    // 8. chat.send restarts stopped agent automatically
    const chatRestart = await cli.call<{ session_id: string; turn_id: string }>("chat.send", {
      agent: "coder",
      session_id: chat1.session_id,
      text: "After stop",
    });
    assert.equal(fakeCore.launches.length, 2);
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 2000;
      const poll = (): void => {
        if (cliEvents.some((e) => e.turn_id === chatRestart.turn_id && e.type === "turn_end")) {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error("timed out waiting for restarted turn_end"));
          return;
        }
        setTimeout(poll, 10);
      };
      poll();
    });

    // 9. E_STOPPED when core stop file is set
    fakeCore.setStopped(true);
    await assert.rejects(
      () => cli.call("chat.send", { agent: "coder", text: "Blocked by stop" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_STOPPED",
    );
    fakeCore.setStopped(false);

    // 10. Restart aux-node -> session.list and session.history come from ledger.read
    cli.close();
    subCli.close();
    await auxSrv.close();

    const coreClient2 = new CoreClient({ endpoint: fakeCore.auxCoreEndpoint });
    auxSrv = await startAuxApiServer({
      socketPath: auxSocket,
      configDir,
      stateDir,
      core: coreClient2,
    });

    const { peer: cli2 } = await connectAuxClient(auxSocket);
    try {
      const sessList = await cli2.call<{
        sessions: Array<{ session_id: string; title: string; started_at: string; last_event_seq: number }>;
      }>("session.list", { agent: "coder" });
      assert.equal(sessList.sessions.length, 1);
      assert.equal(sessList.sessions[0].session_id, chat1.session_id);
      assert.equal(sessList.sessions[0].title, "Hello agent");

      const hist = await cli2.call<{
        messages: Array<{ event_id: string; kind: string; ts: string; content: unknown[]; model?: string }>;
      }>("session.history", { agent: "coder", session_id: chat1.session_id });
      assert.ok(hist.messages.length >= 4);
      assert.equal(hist.messages[0].kind, "user_msg");
      assert.equal(hist.messages[1].kind, "assistant_msg");

      const histLimited = await cli2.call<{ messages: Array<{ kind: string }> }>("session.history", {
        agent: "coder",
        session_id: chat1.session_id,
        limit: 2,
      });
      assert.equal(histLimited.messages.length, 2);
    } finally {
      cli2.close();
      await coreClient2.close();
    }
  } finally {
    await auxSrv.close();
    await coreClient.close();
    await fakeCore.close();
    cleanupCfg();
    fs.rmSync(sockTmp, { recursive: true, force: true });
  }
});

test("aux.v1 rejects bus message other than bus.hello first, and keeps connection usable after non-JSON line", async () => {
  const fakeCore = await startFakeCoreWithAgent({ wrongFirstBusMsg: true });
  const { configDir, cleanup: cleanupCfg } = setupTestConfigDir();
  const sockTmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-err-"));
  const auxSocket = tempEndpoint(sockTmp, "aux");

  const coreClient = new CoreClient({ endpoint: fakeCore.auxCoreEndpoint });
  const auxSrv = await startAuxApiServer({
    socketPath: auxSocket,
    configDir,
    stateDir: path.join(sockTmp, "state"),
    core: coreClient,
    helloTimeoutMs: 500,
  });

  try {
    const { peer, socket } = await connectAuxClient(auxSocket);

    // Non-JSON line gets parse error and connection remains usable
    socket.write("{bad json\n");
    const parseErrLine = await new Promise<string>((resolve) => {
      let buf = "";
      const onData = (d: Buffer): void => {
        buf += d.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl >= 0) {
          socket.removeListener("data", onData);
          resolve(buf.slice(0, nl));
        }
      };
      socket.on("data", onData);
    });
    const parsedErr = JSON.parse(parseErrLine) as { id: null; error: { code: number; data: { code: string } } };
    assert.equal(parsedErr.error.code, -32700);
    assert.equal(parsedErr.error.data.code, "E_BAD_REQUEST");

    // Connection still works for model.list
    const models = await peer.call<{ models: unknown[] }>("model.list", {});
    assert.equal(models.models.length, 2);

    // agent.start fails when first bus message is not bus.hello
    await assert.rejects(
      () => peer.call("agent.start", { agent: "coder" }),
      (err: unknown) => err instanceof CoreError,
    );

    peer.close();
  } finally {
    await auxSrv.close();
    await coreClient.close();
    await fakeCore.close();
    cleanupCfg();
    fs.rmSync(sockTmp, { recursive: true, force: true });
  }
});

test("main.ts starts aux.v1 server alongside heartbeat and prints READY once", async () => {
  const fakeCore = await startFakeCoreWithAgent();
  const { configDir, cleanup: cleanupCfg } = setupTestConfigDir();
  const sockTmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-main-"));
  const auxSocket = tempEndpoint(sockTmp, "aux");

  const child = spawn(process.execPath, [MAIN_PATH, "--socket", fakeCore.auxCoreEndpoint, "--interval-ms", "40"], {
    env: {
      ...process.env,
      TRELLIS_AUX_SOCKET: auxSocket,
      TRELLIS_AUX_CONFIG: configDir,
      TRELLIS_AUX_STATE: path.join(sockTmp, "state"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    stdout += d;
  });
  child.stderr.on("data", (d: string) => {
    stderr += d;
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15000; // spawned node + type stripping; 3 s timed out under heavy build load
      const poll = (): void => {
        if (stdout === "READY\n") {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error(`timed out waiting for READY (stdout=${stdout}, stderr=${stderr})`));
          return;
        }
        setTimeout(poll, 10);
      };
      poll();
    });

    const { peer } = await connectAuxClient(auxSocket);
    const models = await peer.call<{ models: Array<{ id: string }> }>("model.list", {});
    assert.equal(models.models.length, 2);
    peer.close();

    if (process.platform === "win32") {
      child.stdin.end();
    } else {
      child.kill("SIGTERM");
    }
    const code = await new Promise<number | null>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("main.ts did not close within 2s")), 2000);
      child.once("close", (c) => {
        clearTimeout(t);
        resolve(c);
      });
    });
    assert.equal(code, 0);
    assert.equal(stdout, "READY\n");
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await fakeCore.close();
    cleanupCfg();
    fs.rmSync(sockTmp, { recursive: true, force: true });
  }
});

test(
  "Windows named pipe default and TRELLIS_AUX_SOCKET override work",
  { skip: process.platform !== "win32" },
  async () => {
    const fakeCore = await startFakeCoreWithAgent();
    const { configDir, cleanup: cleanupCfg } = setupTestConfigDir();
    const coreClient = new CoreClient({ endpoint: fakeCore.auxCoreEndpoint });

    const prevEnv = process.env.TRELLIS_AUX_SOCKET;
    try {
      delete process.env.TRELLIS_AUX_SOCKET;
      assert.equal(resolveAuxSocketPath(), "\\\\.\\pipe\\trellis-aux");

      const customPipe = `\\\\.\\pipe\\trellis-test-aux-override-${process.pid}-${++testSeq}`;
      process.env.TRELLIS_AUX_SOCKET = customPipe;
      assert.equal(resolveAuxSocketPath(), customPipe);

      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-state-win-"));
      const srv = await startAuxApiServer({
        configDir,
        stateDir,
        core: coreClient,
      });
      try {
        assert.equal(srv.socketPath, customPipe);
        const { peer } = await connectAuxClient(customPipe);
        const res = await peer.call<{ models: unknown[] }>("model.list", {});
        assert.equal(res.models.length, 2);
        peer.close();
      } finally {
        await srv.close();
        fs.rmSync(stateDir, { recursive: true, force: true });
      }
    } finally {
      if (prevEnv === undefined) delete process.env.TRELLIS_AUX_SOCKET;
      else process.env.TRELLIS_AUX_SOCKET = prevEnv;
      await coreClient.close();
      await fakeCore.close();
      cleanupCfg();
    }
  },
);

test("D5: the node's ONE context meter is fed from the runtime's context_usage reports and answers before the first call from context.usage", async () => {
  const fakeCore = await startFakeCoreWithAgent();
  const { configDir, cleanup: cleanupCfg } = setupTestConfigDir();
  const sockTmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-sock-"));
  const auxSocket = tempEndpoint(sockTmp, "aux");
  const coreClient = new CoreClient({ endpoint: fakeCore.auxCoreEndpoint });
  const { createContextMeter } = await import("../../mission/src/web/context_meter.ts");
  const meter = createContextMeter();
  const srv = await startAuxApiServer({ socketPath: auxSocket, configDir, stateDir: path.join(sockTmp, "state"), core: coreClient, contextMeter: meter });
  try {
    assert.equal(srv.contextMeter, meter, "the handle exposes the meter it feeds");
    const { peer: cli } = await connectAuxClient(auxSocket);
    await cli.call("agent.start", { agent: "coder" });
    // before the first call: budget and window with used 0, asked of the running runtime (never nothing, never 503)
    assert.deepEqual(await meter.usage("m-d5"), { used: 0, budget: 655_200, window: 1_000_000, model: "claude-sonnet-4-6" });
    const chat = await cli.call<{ session_id: string; turn_id: string }>("chat.send", { agent: "coder", text: "ctx-report please" });
    for (let i = 0; i < 100 && (await meter.usage("m-d5"))!.used === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(await meter.usage("m-d5"), { used: 4321, budget: 655_200, window: 1_000_000, model: "claude-sonnet-4-6" });
    assert.equal((await meter.usage(chat.session_id))!.used, 4321, "also by session");
    assert.equal((await meter.usage("coder"))!.used, 4321, "also by agent");
  } finally {
    await srv.close();
    await fakeCore.close();
    cleanupCfg();
    fs.rmSync(sockTmp, { recursive: true, force: true });
  }
});

// ---- T033 step 4: aux.v1 memory.list and skills.list (full server + bus wiring, testutil.ts fake core). schema/v1/aux-api.json;
// docs/spec/01-prd.md E03-S03 (closed items in memory.list), E02-S02 (skills.list). ----

const AGENT_TOML = `schema_version = 1
persona = "Coder"
role = "coder"
model = "claude-sonnet-4-6"
`;

test("aux.v1 memory.list returns active items and include_closed shows superseded items; skills.list forwards or returns E_UNAVAILABLE", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, {
    "agents/coder.toml": AGENT_TOML,
  });

  const fakeSkills = [
    {
      name: "deploy",
      description: "Deploy workflow",
      version: "1.0.0",
      pinned: true,
      state: "active",
      path: "/home/coder/skills/deploy/SKILL.md",
    },
    {
      name: "old-tool",
      description: "Archived skill",
      version: "0.2.0",
      pinned: false,
      state: "archived",
      path: "/home/coder/skills/.archive/old-tool/SKILL.md",
    },
  ];

  const agentPeers = new Map<string, import("@trellis/aux-sdk").JsonRpcPeer>();
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      (ctx) => {
        agentPeers.set(ctx.agent, ctx.peer);
      },
      (ctx) => {
        ctx.peer.handle("skills.list", () => ({ skills: fakeSkills }));
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
  });
  const cli = await connect(srv.socketPath);

  try {
    // 1. skills.list returns E_UNAVAILABLE while agent is stopped.
    await assert.rejects(
      () => cli.call("skills.list", { agent: "coder" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_UNAVAILABLE",
    );

    // Bad agent name -> E_BAD_REQUEST.
    await assert.rejects(
      () => cli.call("skills.list", { agent: "../evil" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
    );
    await assert.rejects(
      () => cli.call("memory.list", { agent: "../evil" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
    );

    // 2. Start agent and verify skills.list forwards over bus.
    await cli.call("agent.start", { agent: "coder" });
    await waitFor(() => agentPeers.has("coder"), 2000, "coder bus.hello");

    const skillsRes = await cli.call<{ skills: unknown[] }>("skills.list", { agent: "coder" });
    assert.deepEqual(skillsRes.skills, fakeSkills);

    // 3. Remember + supersede over the agent bus, then inspect via aux.v1 memory.list.
    const src = core.push({
      kind: "user_msg",
      agent_id: "coder",
      session_id: "s-1",
      payload: { content: [{ type: "text", text: "Deploy target notes" }] },
    });
    const coderPeer = agentPeers.get("coder")!;
    const oldItem = await coderPeer.call<{ item_id: string }>("memory.remember", {
      text: "Legacy endpoint is alpha-99",
      scope: "project",
      project: "trellis",
      session_id: "s-1",
      source_event_ids: [src.event_id],
    });
    const newItem = await coderPeer.call<{ item_id: string; closed?: string }>("memory.remember", {
      text: "Current endpoint is beta-88",
      scope: "project",
      project: "trellis",
      supersedes: oldItem.item_id,
      session_id: "s-1",
      source_event_ids: [src.event_id],
    });
    assert.equal(newItem.closed, oldItem.item_id);

    const activeOnly = await cli.call<{ items: Array<{ item_id: string; valid_to?: string }> }>("memory.list", {
      agent: "coder",
    });
    assert.deepEqual(
      activeOnly.items.map((i) => i.item_id),
      [newItem.item_id],
    );

    const withClosed = await cli.call<{ items: Array<{ item_id: string; valid_to?: string }> }>("memory.list", {
      agent: "coder",
      include_closed: true,
    });
    assert.equal(withClosed.items.length, 2);
    const closedRow = withClosed.items.find((i) => i.item_id === oldItem.item_id);
    assert.ok(closedRow?.valid_to, "closed item must carry valid_to");

    // Query + include_closed via hybrid recall.
    const queried = await cli.call<{ items: Array<{ item_id: string }> }>("memory.list", {
      agent: "coder",
      query: "alpha-99",
      scope: "project",
      include_closed: true,
    });
    assert.equal(queried.items.length, 1);
    assert.equal(queried.items[0]!.item_id, oldItem.item_id);

    // 4. Pause agent -> skills.list returns E_UNAVAILABLE; stop -> E_UNAVAILABLE.
    await cli.call("agent.signal", { agent: "coder", signal: "pause" });
    await assert.rejects(
      () => cli.call("skills.list", { agent: "coder" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_UNAVAILABLE",
    );
    await cli.call("agent.signal", { agent: "coder", signal: "stop" });
    await waitFor(() => !agentPeers.has("coder") || agentPeers.get("coder")!.isClosed, 2000, "coder closed");
    await assert.rejects(
      () => cli.call("skills.list", { agent: "coder" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_UNAVAILABLE",
    );
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});
