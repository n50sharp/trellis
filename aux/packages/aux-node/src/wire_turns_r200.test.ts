// R200 F1: wire_turns timing propagation tests.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "../../agent-runtime/src/bus.ts";
import { AgentRuntime } from "../../agent-runtime/src/loop.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream, testEndpoint } from "../../agent-runtime/src/test-harness.ts";
import type { AgentProfile, CatalogModel } from "../../agent-runtime/src/types.ts";
import * as assistMod from "../../mission/src/assist/assist.ts";
import { startAuxApiServer } from "./api.ts";
import { connectAuxRpc, createAuxTurns, minionAgentsPort, overlordRunTurn, type AuxRpc } from "./wire_turns.ts";

interface TimingShape {
  pre_ms?: number;
  recall_ms?: number;
  model_ms?: number[];
  tools_ms?: number;
  ledger_ms?: number;
  total_ms?: number;
  agent_total_ms?: number;
  agent_list_ms?: number;
  first_event_ms?: number;
}

test("R200 F1: createAuxTurns.turn and overlordRunTurn propagate first_event_ms, agent_list_ms, and turn_end timing", async () => {
  let notifyEvent: ((params: unknown) => void) | undefined;
  let seq = 0;

  const rpc: AuxRpc = {
    async call<T = unknown>(method: string): Promise<T> {
      if (method === "events.subscribe") return {} as T;
      if (method === "agent.list") return { agents: [{ agent: "overlord-assist" }] } as T;
      if (method === "chat.send") {
        seq += 1;
        const turn_id = `t${seq}`;
        queueMicrotask(() => {
          notifyEvent?.({
            agent: "overlord-assist",
            session_id: "s1",
            turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: '{"say":"OK","patch":null}' }] },
          });
          notifyEvent?.({
            agent: "overlord-assist",
            session_id: "s1",
            turn_id,
            type: "turn_end",
            data: {
              stop_reason: "end",
              timing: { pre_ms: 12, recall_ms: 3, model_ms: [45], tools_ms: 0, ledger_ms: 2, total_ms: 62 },
            },
          });
        });
        return { session_id: "s1", turn_id } as T;
      }
      return {} as T;
    },
    onNotification(method: string, cb: (params: unknown) => void) {
      if (method === "event") notifyEvent = cb;
    },
  };

  const turns = await createAuxTurns(rpc);

  const turnOut = (await turns.turn("overlord-assist", "hello", { session_id: "s1" })) as unknown as {
    stop_reason: string;
    text: string;
    first_event_ms?: number;
    timing?: TimingShape;
  };
  assert.equal(turnOut.stop_reason, "end");
  assert.equal(typeof turnOut.first_event_ms, "number");
  assert.ok((turnOut.first_event_ms ?? -1) >= 0);
  assert.deepEqual(turnOut.timing, {
    pre_ms: 12,
    recall_ms: 3,
    model_ms: [45],
    tools_ms: 0,
    ledger_ms: 2,
    total_ms: 62,
  });

  const runTurn = overlordRunTurn(turns, "overlord");
  const runRes = (await runTurn({ mission_id: "assist:s1", prompt: "hello again", attempt: 1 })) as unknown as {
    text: string;
    timing?: TimingShape;
  };
  assert.ok(runRes.timing, "expected timing on overlordRunTurn result");
  assert.equal(typeof runRes.timing.agent_list_ms, "number");
  assert.ok((runRes.timing.agent_list_ms ?? -1) >= 0);
  assert.equal(typeof runRes.timing.first_event_ms, "number");
  assert.ok((runRes.timing.first_event_ms ?? -1) >= 0);
  assert.equal(runRes.timing.pre_ms, 12);
  assert.equal(runRes.timing.recall_ms, 3);
  assert.deepEqual(runRes.timing.model_ms, [45]);
  assert.equal(runRes.timing.agent_total_ms, 62);
});

// R200 F2 (docs/ux/v112/r200-chat-speed.md section 3, card F2): agent.list is asked once per 10 s, not on every turn.
function listCountingTurns(agents: string[]) {
  const state = { lists: 0, turns: 0, agents };
  const turns = {
    async listAgents() {
      state.lists += 1;
      return [...state.agents];
    },
    async turn() {
      state.turns += 1;
      return { stop_reason: "end", text: '{"say":"OK","patch":null}' };
    },
  };
  return { state, turns };
}

test("R200 F2: overlordRunTurn reads agent.list once for two turns within 10 s, again after 10 s", async () => {
  let clock = 1_000;
  const { state, turns } = listCountingTurns(["overlord-assist"]);
  const run = overlordRunTurn(turns as never, undefined, undefined, { now: () => clock });
  const req = { mission_id: "assist:s1", prompt: "hi" } as never;
  await run(req);
  await run(req);
  assert.equal(state.turns, 2);
  assert.equal(state.lists, 1, "agent.list is cached between turns");
  clock += 10_001;
  await run(req);
  assert.equal(state.lists, 2, "the cache expires after 10 s");
});

// R200 F3 (docs/ux/v112/r200-chat-speed.md section 3, card F3): chat.send carries the owner's own words as recall_text.
function sendCapturingRpc() {
  const sent: Array<Record<string, unknown>> = [];
  let notify: ((params: unknown) => void) | undefined;
  const rpc: AuxRpc = {
    async call<T = unknown>(method: string, params?: unknown): Promise<T> {
      if (method === "agent.list") return { agents: [{ agent: "overlord-assist" }, { agent: "worker" }] } as T;
      if (method !== "chat.send") return {} as T;
      sent.push(params as Record<string, unknown>);
      const turn_id = `t${sent.length}`;
      queueMicrotask(() => notify?.({ turn_id, type: "turn_end", data: { stop_reason: "end" } }));
      return { session_id: "s1", turn_id } as T;
    },
    onNotification(method: string, cb: (params: unknown) => void) {
      if (method === "event") notify = cb;
    },
  };
  return { rpc, sent };
}

function withRecallText<T>(sessionId: string, words: string, fn: () => Promise<T>): Promise<T> {
  const f = (assistMod as unknown as { withRecallText?: (s: string, w: string, fn: () => Promise<T>) => Promise<T> }).withRecallText;
  assert.equal(typeof f, "function", "assist.ts exports withRecallText");
  return f!(sessionId, words, fn);
}

test("R200 F3: createAuxTurns.turn sends opts.recall_text in chat.send", async () => {
  const { rpc, sent } = sendCapturingRpc();
  const turns = await createAuxTurns(rpc);
  await turns.turn("overlord-assist", "wrapped prompt", { session_id: "s1", recall_text: "owner words" } as never);
  assert.equal(sent[0]!.recall_text, "owner words");
  assert.equal(sent[0]!.text, "wrapped prompt");
});

test("R200 F3: createAuxTurns.turn sends no recall_text key when there is none", async () => {
  const { rpc, sent } = sendCapturingRpc();
  const turns = await createAuxTurns(rpc);
  await turns.turn("overlord-assist", "plain", { session_id: "s-none" });
  await turns.turn("overlord-assist", "plain");
  for (const p of sent) assert.equal("recall_text" in p, false);
});

test("R200 F3: createAuxTurns.turn takes recall_text from recallTextFor(session_id); opts.recall_text wins", async () => {
  const { rpc, sent } = sendCapturingRpc();
  const turns = await createAuxTurns(rpc);
  await withRecallText("s-held", "held words", async () => {
    await turns.turn("overlord-assist", "wrapped", { session_id: "s-held" });
    await turns.turn("overlord-assist", "wrapped", { session_id: "s-held", recall_text: "explicit words" } as never);
    await turns.turn("overlord-assist", "wrapped", { session_id: "s-unrelated" });
  });
  await turns.turn("overlord-assist", "wrapped", { session_id: "s-held" });
  assert.equal(sent[0]!.recall_text, "held words");
  assert.equal(sent[1]!.recall_text, "explicit words");
  assert.equal("recall_text" in sent[2]!, false, "another session gets nothing");
  assert.equal("recall_text" in sent[3]!, false, "nothing after the words are released");
});

test("R200 F3: overlordRunTurn (prompt + session id only) sends the held words", async () => {
  const { rpc, sent } = sendCapturingRpc();
  const run = overlordRunTurn(await createAuxTurns(rpc));
  await withRecallText("s-over", "held words", () => run({ mission_id: "assist:s-over", prompt: "wrapped", attempt: 1 }) as Promise<unknown>);
  assert.equal(sent[0]!.recall_text, "held words");
});

test("R200 F3: minionAgentsPort sends the held words", async () => {
  const { rpc, sent } = sendCapturingRpc();
  const port = minionAgentsPort(await createAuxTurns(rpc));
  await withRecallText("chat:s1:n-ryzen", "held words", () => port.runTurn({ agent: "worker", session_id: "chat:s1:n-ryzen", text: "wrapped" } as never) as Promise<unknown>);
  assert.equal(sent[0]!.recall_text, "held words");
});

// R200 F3 timing proof: a stub end-to-end chat turn (real assist, real turn runner, real agent runtime; stub model, and a
// memory.recall that takes 2 s) printing the F1 "assist timing" line.
const E2E_CATALOG: CatalogModel[] = [
  { id: "claude-e2e-r200", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] },
];
const E2E_PROFILE: AgentProfile = {
  persona: "You are a concise assistant.",
  role: "worker",
  model: "claude-e2e-r200",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
  learning: { review: false, curator: false },
};

async function stubChatTurn(t: TestContext, label: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wire-turns-e2e-r200-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord-assist", "e2e-launch"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: E2E_PROFILE, catalog: E2E_CATALOG }));
  await bus.request("bus.hello", { agent: "overlord-assist", launch_id: "e2e-launch", version: "0.0.0" });
  let recalls = 0;
  auxBus.onRequest(async (method) => {
    if (method !== "memory.recall") throw Object.assign(new Error(`unexpected ${method}`), { code: "E_NOT_FOUND" });
    recalls += 1;
    await new Promise((r) => setTimeout(r, 2000));
    return { hits: [] };
  });
  const runtime = new AgentRuntime({ agentId: "overlord-assist", workspace: path.join(dir, "ws"), home: fs.mkdtempSync(path.join(dir, "home-")), coreEndpoint: fake.coreEndpoint, core, bus, profile: E2E_PROFILE, catalog: E2E_CATALOG, retryBackoffsMs: [10, 20] });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fake.enqueueStep({ type: "anthropic_text", chunks: ['{"say":"Fine","patch":null}'], usage: { input_tokens: 100, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, delayMs: 0 });

  // a stand-in for an older aux API: its turn.run has no recall_text; the agent's bus events go back to the caller
  let notify: ((params: unknown) => void) | undefined;
  const push = auxBus.notifications.push.bind(auxBus.notifications);
  auxBus.notifications.push = (...items) => {
    for (const n of items) if (n.method === "event") notify?.(n.params);
    return push(...items);
  };
  let seq = 0;
  const rpc: AuxRpc = {
    async call<T = unknown>(method: string, params?: unknown): Promise<T> {
      if (method === "agent.list") return { agents: [{ agent: "overlord-assist" }] } as T;
      if (method !== "chat.send") return {} as T;
      const p = params as { session_id: string; text: string };
      const turn_id = `t-e2e-${++seq}`;
      const turnParams = { session_id: p.session_id, turn_id, text: p.text };
      setImmediate(() => {
        auxBus.call("turn.run", turnParams).catch((err: Error) => notify?.({ turn_id, type: "error", data: { message: err.message } }));
      });
      return { session_id: p.session_id, turn_id } as T;
    },
    onNotification(method: string, cb: (params: unknown) => void) {
      if (method === "event") notify = cb;
    },
  };
  const runTurn = overlordRunTurn(await createAuxTurns(rpc), "overlord");

  const logs: string[] = [];
  const assist = assistMod.createAssist({
    stateDir: dir,
    agentName: () => "",
    // shaped like the adapter in wire_ui_overlord.ts: only the prompt and the session id go on
    runTurn: async (prompt: string, opts: { session_id: string }) => (await runTurn({ mission_id: `assist:${opts.session_id}`, prompt, attempt: 1 })).text,
    log: (line: string) => logs.push(line),
  } as never);
  const res = await assist.ask({ screen: "operate", text: "OK" });
  assert.match(res.say, /Fine/);
  const line = logs.find((l) => l.includes('"msg":"assist timing"'));
  assert.ok(line, "an 'assist timing' line was logged");
  console.log(`R200 F3 timing ${label}: ${line}`);
  return { timing: JSON.parse(line) as { recall_ms?: number }, recalls };
}

test("R200 F3 timing A: a turn.run without recall_text (an older caller): a 2 s recall is cut at about 800 ms", async (t) => {
  const { timing, recalls } = await stubChatTurn(t, "A (turn.run without recall_text)");
  assert.equal(recalls, 1);
  const ms = timing.recall_ms ?? -1;
  assert.ok(ms >= 700 && ms <= 1500, `recall_ms ${ms}, expected 700..1500`);
});

// The live path: real assist -> createAuxTurns -> the real aux API server's chat.send over its socket -> a real agent runtime,
// which gets the turn.run params exactly as the server sends them. Core is the runtime tests' fake (it relays the agent bus).
test("R200 F3 timing C: through the real chat.send, 'OK' reaches turn.run as recall_text and recall is skipped", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wire-turns-real-r200-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(path.join(configDir, "agents"), { recursive: true });
  fs.writeFileSync(
    path.join(configDir, "models.toml"),
    [
      "[model.claude-e2e-r200]",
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
    ['persona = "You are a concise assistant."', 'role = "worker"', 'model = "claude-e2e-r200"', 'toolsets = ["files"]', "", "[caps]", "turns = 10", "tool_calls = 20", "input_tokens = 1000000", "wall_s = 60", ""].join("\n"),
  );

  const fake = await startFakeCoreAndUpstream();
  const cleanups: Array<() => unknown> = [];
  t.after(async () => {
    for (const c of cleanups.reverse()) await c();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let recalls = 0;
  let agentReady!: () => void;
  let agentFailed!: (err: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    agentReady = resolve;
    agentFailed = reject;
  });
  // what core does on proc.launch: the agent process connects its bus, says hello, and runs the real runtime
  const startAgentProcess = async (launch_id: string): Promise<void> => {
    const core = new CoreClient({ endpoint: fake.coreEndpoint });
    cleanups.push(() => core.close());
    await core.hello();
    const bus = await connectBus(fake.coreEndpoint);
    cleanups.push(() => bus.close());
    const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "overlord-assist", launch_id, version: "0.0.0" });
    const request = bus.request.bind(bus);
    bus.request = (async (method: string, params: unknown) => {
      if (method !== "memory.recall") return request(method, params);
      recalls += 1;
      await new Promise((r) => setTimeout(r, 2000));
      return { hits: [] };
    }) as typeof bus.request;
    const profile: AgentProfile = { ...hello.profile, learning: { review: false, curator: false } };
    const runtime = new AgentRuntime({ agentId: "overlord-assist", workspace: path.join(dir, "ws"), home: fs.mkdtempSync(path.join(dir, "home-")), coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: hello.catalog, retryBackoffsMs: [10, 20] });
    cleanups.push(() => runtime.close());
  };
  fake.setRpcHandler((method) => {
    if (method === "stop.status") return { local: false, fleet: false, kill_inflight: false };
    if (method === "health.ping" || method === "proc.signal") return { ok: true };
    if (method === "proc.list") return { launches: [] };
    if (method === "proc.launch") {
      startAgentProcess("L-r200").then(agentReady, agentFailed);
      return { launch_id: "L-r200" };
    }
    return RPC_UNHANDLED;
  });

  const auxCore = new CoreClient({ endpoint: fake.coreEndpoint });
  cleanups.push(() => auxCore.close());
  const sock = testEndpoint("trellis-aux-r200");
  cleanups.push(sock.cleanup);
  const server = await startAuxApiServer({ socketPath: sock.endpoint, configDir, stateDir: path.join(dir, "state"), core: auxCore, log: () => undefined });
  cleanups.push(() => server.close());
  const rpc = await connectAuxRpc(sock.endpoint);
  cleanups.push(() => rpc.close?.());
  await rpc.call("agent.start", { agent: "overlord-assist" });
  await ready;

  fake.enqueueStep({ type: "anthropic_text", chunks: ['{"say":"Fine","patch":null}'], usage: { input_tokens: 100, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, delayMs: 0 });
  const runTurn = overlordRunTurn(await createAuxTurns(rpc), "overlord");
  const logs: string[] = [];
  let promptChars = 0;
  const assist = assistMod.createAssist({
    stateDir: path.join(dir, "assist"),
    agentName: () => "",
    missionBrief: async () => `Mission brief. ${"Follow the page rules and answer in plain words. ".repeat(70)}`,
    runTurn: async (prompt: string, opts: { session_id: string }) => {
      promptChars = prompt.length;
      return (await runTurn({ mission_id: `assist:${opts.session_id}`, prompt, attempt: 1 })).text;
    },
    log: (line: string) => logs.push(line),
  } as never);
  const res = await assist.ask({ screen: "operate", mission_id: "m1", text: "OK" });
  assert.match(res.say, /Fine/);
  const line = logs.find((l) => l.includes('"msg":"assist timing"'));
  assert.ok(line, "an 'assist timing' line was logged");
  console.log(`R200 F3 timing C (real chat.send): ${line}`);
  console.log(`R200 F3 timing C prompt chars: ${promptChars}, memory.recall calls: ${recalls}`);
  assert.ok(promptChars > 4500, `the wrapped prompt is ${promptChars} chars`);
  const timing = JSON.parse(line) as { recall_ms?: number };
  assert.equal(recalls, 0, "memory.recall is never called for 'OK'");
  assert.equal(timing.recall_ms, 0, `recall_ms ${timing.recall_ms}, expected 0`);
});
