// R200 F1: wire_turns timing propagation tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAuxTurns, overlordRunTurn, type AuxRpc } from "./wire_turns.ts";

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
