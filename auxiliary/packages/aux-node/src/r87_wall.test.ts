// R87 (v0.11.2): chat.send passes an optional wall_s on to the agent's turn.run. A mission task sends about 10 minutes
// per step; a plain chat turn sends none, so the agent keeps its own default.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_TURN_WALL_S, chatTurnParams, turnWallSeconds } from "./api.ts";

test("turn.run params carry wall_s when the caller gave one", () => {
  const p = chatTurnParams({ session_id: "s", turn_id: "t", text: "go", mission: { mission_id: "m", task_id: "k" }, wall_s: 3000 });
  assert.deepEqual(p, { session_id: "s", turn_id: "t", text: "go", mission: { mission_id: "m", task_id: "k" }, wall_s: 3000 });
});

test("a plain chat turn sends no wall_s", () => {
  const p = chatTurnParams({ session_id: "s", turn_id: "t", text: "hi", model: "claude-test" });
  assert.deepEqual(p, { session_id: "s", turn_id: "t", text: "hi", model: "claude-test" });
  assert.equal("wall_s" in p, false);
});

test("a caller's wall_s is validated: positive, whole seconds, at most 60 minutes", () => {
  assert.equal(turnWallSeconds(3000), 3000);
  assert.equal(turnWallSeconds(1800.9), 1800);
  assert.equal(turnWallSeconds(99999), MAX_TURN_WALL_S);
  assert.equal(MAX_TURN_WALL_S, 3600);
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "600", null, undefined, {}]) assert.equal(turnWallSeconds(bad), undefined);
});

// Rework: wall_s must survive the whole way from the mission runner's request to the chat.send params (the ports in wire_turns.ts).
import { createAuxTurns, minionAgentsPort, missionAgentPort, type AuxRpc, type AuxTurns, type TurnOptions } from "./wire_turns.ts";

test("createAuxTurns.turn puts wall_s in the chat.send params, and leaves it out when none was given", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const rpc: AuxRpc = {
    async call(method: string, params?: unknown) {
      calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      return method === "chat.send" ? ({ session_id: "s", turn_id: "t" } as never) : ({} as never);
    },
    onNotification() {},
  } as never;
  const turns = await createAuxTurns(rpc);
  void turns.turn("alice", "go", { wall_s: 3000 });
  void turns.turn("alice", "hi");
  await new Promise((r) => setTimeout(r, 10));
  const sends = calls.filter((c) => c.method === "chat.send");
  assert.equal(sends[0]!.params["wall_s"], 3000);
  assert.equal("wall_s" in sends[1]!.params, false);
});

test("missionAgentPort passes the request's wall_s on to the turn; no wall_s sends none", async () => {
  const seen: TurnOptions[] = [];
  const turns: Pick<AuxTurns, "turn" | "steer"> = {
    async turn(_a, _t, opts) {
      seen.push(opts ?? {});
      return { stop_reason: "end", text: "ok" };
    },
    async steer() {},
  };
  const port = missionAgentPort(turns);
  const base = { agent: "a", session_id: "s", turn_id: "t", text: "go", trigger: "fleet", tools: [], pane_id: "p", mission_id: "m", task_id: "k" };
  await port.runTurn({ ...base, wall_s: 3000 } as never, { step: async () => [] });
  await port.runTurn(base as never, { step: async () => [] });
  assert.equal(seen[0]!.wall_s, 3000);
  assert.equal("wall_s" in seen[1]!, false);
});

test("minionAgentsPort passes a TurnRequest's wall_s on to the turn", async () => {
  const seen: TurnOptions[] = [];
  const port = minionAgentsPort({
    async turn(_a: string, _t: string, opts?: TurnOptions) {
      seen.push(opts ?? {});
      return { stop_reason: "end", text: "" };
    },
    async cancel() {},
    async listAgents() {
      return [];
    },
    async steer() {},
  });
  await port.runTurn({ agent: "a", session_id: "s", text: "go", wall_s: 1800 } as never);
  await port.runTurn({ agent: "a", session_id: "s", text: "go" } as never);
  assert.equal(seen[0]!.wall_s, 1800);
  assert.equal("wall_s" in seen[1]!, false);
});
