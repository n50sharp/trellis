// Card t_80b47a4a: the mission turn carries mission_id/task_id from the running task to the agent (turn.run `mission`),
// and the owner steers the runner hands back after a tool batch are passed to the agent's running turn (chat.steer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { missionAgentPort, type AuxTurns, type TurnOptions } from "./wire_turns.ts";

test("missionAgentPort sends the task's mission ids with the turn and steers the running turn with the runner's steers", async () => {
  const steers: Array<[string, string, string, string]> = [];
  let seen: TurnOptions | undefined;
  const turns: Pick<AuxTurns, "turn" | "steer"> = {
    async turn(_agent, _text, opts) {
      seen = opts;
      opts?.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act" } });
      opts?.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true } });
      return { stop_reason: "end", text: "ok" };
    },
    async steer(agent, session_id, text, by) {
      steers.push([agent, session_id, text, by]);
    },
  };
  const port = missionAgentPort(turns);
  const out = await port.runTurn(
    { agent: "alice", session_id: "s-1", turn_id: "t-1", text: "go", trigger: "fleet", tools: ["mission_finding"], pane_id: "p1", mission_id: "m-1", task_id: "task-1" } as never,
    { step: async () => [{ text: "use the blue one", by: "owner" }] },
  );
  assert.equal(out.stop_reason, "end");
  assert.deepEqual(seen?.mission, { mission_id: "m-1", task_id: "task-1", pane_id: "p1" }); // pane_id: finding evidence
  assert.deepEqual(steers, [["alice", "s-1", "use the blue one", "owner"]]);
});
