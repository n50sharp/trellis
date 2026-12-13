// v1.2.0 M6 (R206): idle agent processes stop after 30 min without a turn, and start again on demand.
// Real fake-core sockets (testutil.ts), a fake clock for the idle time; no network.

import assert from "node:assert/strict";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import type { JsonRpcPeer } from "@trellis/aux-sdk";

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { AgentManager, DEFAULT_AGENT_ENTRYPOINT, IDLE_AGENT_STOP_MS, agentEntrypointFor } from "./agents.ts";
import { startFakeCore, tempDir, waitFor, writeConfig } from "./testutil.ts";

const TOML = `schema_version = 1
persona = "Helper"
role = "coder"
model = "claude-sonnet-4-6"
`;
const MIN = 60_000;

async function setup(t: Parameters<typeof tempDir>[0], names: string[], extra: Partial<ConstructorParameters<typeof AgentManager>[0]> = {}) {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, Object.fromEntries(names.map((n) => [`agents/${n}.toml`, TOML])));
  const peers = new Map<string, JsonRpcPeer>();
  const turns = { started: 0, release: [] as Array<() => void> };
  const core = await startFakeCore(dir, {
    // like testutil helloAgent, but a hello answer lost to closeAll() at the end of a test is not an unhandled rejection
    onAgent: async (ctx) => {
      ctx.peer.handle("turn.run", () => {
        turns.started++;
        return new Promise((resolve) => turns.release.push(() => resolve({ ok: true })));
      });
      peers.set(ctx.agent, ctx.peer);
      await ctx.peer.call("bus.hello", { agent: ctx.agent, launch_id: ctx.launchId, version: "0.1.0" }).catch(() => undefined);
    },
  });
  const clock = { t: 1_000_000, now: () => clock.t };
  const stopped: string[] = [];
  const agents = new AgentManager({
    core: new CoreClient({ endpoint: core.endpoint }),
    configDir,
    idleClock: clock,
    idleCheckMs: 0, // no timer: the tests call sweepIdle() themselves
    onAgentStopped: (a) => void stopped.push(a),
    ...extra,
  });
  t.after(async () => {
    agents.closeAll();
    await core.close();
  });
  return { agents, clock, peers, turns, stopped, core };
}

test("default idle stop is 30 minutes", () => {
  assert.equal(IDLE_AGENT_STOP_MS, 30 * MIN);
});

test("three idle agents (overlord, assist, plan) stop after 31 min; not before 30", async (t) => {
  const { agents, clock, stopped } = await setup(t, ["overlord", "overlord-assist", "overlord-plan"]);
  for (const a of ["overlord", "overlord-assist", "overlord-plan"]) await agents.startAgent(a);
  assert.equal(agents.listRunningEntries().length, 3);

  clock.t += 29 * MIN;
  assert.equal(await agents.sweepIdle(), 0);
  assert.equal(agents.listRunningEntries().length, 3);

  clock.t += 2 * MIN; // 31 min in total
  assert.equal(await agents.sweepIdle(), 3);
  await waitFor(() => stopped.length === 3, 2000, "3 stops");
  assert.equal(agents.listRunningEntries().length, 0);
  assert.equal(agents.getRunningEntry("overlord"), null);
});

test("a running turn blocks the stop; the turn's end restarts the idle clock", async (t) => {
  const { agents, clock, turns, stopped } = await setup(t, ["overlord"]);
  await agents.startAgent("overlord");
  const entry = agents.getRunningEntry("overlord")!;
  const turn = entry.peer.call("turn.run", {}, { timeoutMs: 0 });
  await waitFor(() => turns.started === 1, 2000, "turn start");

  clock.t += 45 * MIN;
  assert.equal(await agents.sweepIdle(), 0, "a turn in flight is never stopped");
  assert.equal(stopped.length, 0);

  turns.release.shift()!();
  await turn;
  clock.t += 29 * MIN;
  assert.equal(await agents.sweepIdle(), 0, "idle time counts from the turn's end");
  clock.t += 2 * MIN;
  assert.equal(await agents.sweepIdle(), 1);
  await waitFor(() => stopped.length === 1, 2000, "stop");
});

test("an open approval blocks the stop until it is decided", async (t) => {
  let decide!: () => void;
  const handlers = {
    "exec_approval.notice": async () => ({ ok: true }),
    "exec_approval.unwatch": async () => ({ ok: true }),
    "exec_approval.watch": () => new Promise((resolve) => (decide = () => resolve({ decision: "approve" }))),
  };
  const { agents, clock, peers, stopped } = await setup(t, ["overlord"], { busExtensions: { handlers } });
  await agents.startAgent("overlord");
  await waitFor(() => peers.has("overlord"), 2000, "hello");
  const agentSide = peers.get("overlord")!;
  await agentSide.call("exec_approval.notice", { request_id: "r1" });
  const watching = agentSide.call("exec_approval.watch", { request_id: "r1", wait_ms: 130_000 }, { timeoutMs: 0 });
  await waitFor(() => typeof decide === "function", 2000, "watch started");

  clock.t += 45 * MIN;
  assert.equal(await agents.sweepIdle(), 0, "an approval waiting for the owner is never stopped");

  decide();
  await watching;
  assert.equal(await agents.sweepIdle(), 0, "the decision counts as activity");
  clock.t += 31 * MIN;
  assert.equal(await agents.sweepIdle(), 1);
  await waitFor(() => stopped.length === 1, 2000, "stop");
});

test("a paused agent is not stopped; the background agent is left to its own idle rule", async (t) => {
  const { agents, clock } = await setup(t, ["overlord", "background"]);
  await agents.startAgent("overlord");
  await agents.startAgent("background");
  await agents.signalAgent("overlord", "pause");
  clock.t += 60 * MIN;
  assert.equal(await agents.sweepIdle(), 0);
});

test("chat.send after a stop starts the agent again and the turn completes", async (t) => {
  const { agents, clock, turns, stopped } = await setup(t, ["overlord"]);
  const first = await agents.startAgent("overlord");
  clock.t += 31 * MIN;
  assert.equal(await agents.sweepIdle(), 1);
  await waitFor(() => stopped.length === 1, 2000, "stop");

  // the chat.send path of api.ts: startAgent, getRunningEntry, turn.run
  const second = await agents.startAgent("overlord");
  assert.notEqual(second.launch_id, first.launch_id);
  const entry = agents.getRunningEntry("overlord");
  assert.ok(entry, "agent is running again");
  const turn = entry.peer.call<{ ok: boolean }>("turn.run", {}, { timeoutMs: 0 });
  await waitFor(() => turns.started === 1, 2000, "turn start");
  turns.release.shift()!();
  assert.deepEqual(await turn, { ok: true });
});

test("a send that arrives while the stop is closing waits for it, then starts a fresh agent", async (t) => {
  const { agents, clock } = await setup(t, ["overlord"]);
  const first = await agents.startAgent("overlord");
  clock.t += 31 * MIN;
  const sweep = agents.sweepIdle(); // stop begins; getRunningEntry no longer hands the old process out
  assert.equal(agents.getRunningEntry("overlord"), null);
  const second = await agents.startAgent("overlord");
  await sweep;
  assert.notEqual(second.launch_id, first.launch_id);
  assert.ok(agents.getRunningEntry("overlord"));
});

test("the idle timer runs by itself (wired): stops an idle agent, and closeAll clears it", async (t) => {
  const { agents, clock, stopped } = await setup(t, ["overlord"], { idleCheckMs: 15 });
  await agents.startAgent("overlord");
  clock.t += 31 * MIN;
  await waitFor(() => stopped.length === 1, 2000, "timer stop");
  assert.equal(agents.idleTimerRunning(), false, "no agent left, timer is off");
});

// v1.2.0 M8 (R206/R207): the release bundle runs aux-node from node_modules/@trellis/aux-node/src/*.js (stripped), so
// the agent runtime it launches is the main.js next to it there; in the repo (TypeScript) it stays main.ts.
test("the agent-runtime entry sits next to this file: main.js in the bundle, main.ts in the repo", () => {
  const bundle = path.resolve("/opt/trellis/aux/current");
  const js = pathToFileURL(path.join(bundle, "node_modules", "@trellis", "aux-node", "src", "agents.js")).href;
  assert.equal(agentEntrypointFor(js), path.join(bundle, "node_modules", "@trellis", "agent-runtime", "src", "main.js"));
  const repo = path.resolve("/src/trellis/aux/packages");
  const ts = pathToFileURL(path.join(repo, "aux-node", "src", "agents.ts")).href;
  assert.equal(agentEntrypointFor(ts), path.join(repo, "agent-runtime", "src", "main.ts"));
  // the default, run from the repo, is the real agent-runtime main.ts
  const here = path.dirname(fileURLToPath(import.meta.url));
  assert.equal(DEFAULT_AGENT_ENTRYPOINT, path.resolve(here, "../../agent-runtime/src/main.ts"));
  assert.ok(fs.existsSync(DEFAULT_AGENT_ENTRYPOINT), DEFAULT_AGENT_ENTRYPOINT);
});
