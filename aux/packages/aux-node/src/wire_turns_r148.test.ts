// R148a: the node's mission agent port names each tool call's action (from its arguments) and outcome (from its result) for the step's chat line.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentStep } from "../../mission/src/runner/index.ts";
import { missionAgentPort, type AuxTurns } from "./wire_turns.ts";

test("R148a: missionAgentPort gives io.step what the call did and what came of it, never the page text after it", async () => {
  const steps: AgentStep[] = [];
  const turns: Pick<AuxTurns, "turn" | "steer"> = {
    async turn(_a, _t, opts) {
      const on = (opts as { onEvent?: (ev: { type: string; data?: Record<string, unknown> }) => void }).onEvent!;
      on({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act", args: { pane_id: "p", kind: "click", text: "Live Flights", intent: "switch the Live Flights layer on" } } });
      on({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true, summary: 'step 4 click: click "Live Flights" (result ok)\n\n<untrusted source="pane">[e1] switch "Live Flights: ON" ... 400 more lines</untrusted>' } });
      on({ type: "tool_execution_start", data: { tool_call_id: "c2", tool: "app_op", args: { app: "http://127.0.0.1:42003", op: "Aircraft in area", args: { "area.place": "Changi", radius_km: 20 } } } });
      on({ type: "tool_execution_end", data: { tool_call_id: "c2", ok: false, summary: "error E_TIMEOUT: the feed did not answer in 30 s" } });
      return { stop_reason: "end", text: "done" };
    },
    async steer() {},
  };
  const port = missionAgentPort(turns);
  await port.runTurn({ agent: "a", session_id: "s", turn_id: "t", text: "go", trigger: "fleet", tools: [], pane_id: "p", mission_id: "m", task_id: "k" } as never, { step: async (s) => (steps.push(s), []) });
  assert.equal(steps.length, 2);
  assert.equal(steps[0]!.action, 'switch the Live Flights layer on (clicked "Live Flights")');
  assert.equal(steps[0]!.outcome, 'ok: click "Live Flights" (result ok)');
  assert.equal(steps[0]!.ok, true);
  assert.equal(steps[1]!.action, 'ran the app command "Aircraft in area" with area.place="Changi", radius_km=20');
  assert.equal(steps[1]!.outcome, "failed: error E_TIMEOUT: the feed did not answer in 30 s");
  assert.equal(steps[1]!.ok, false);
});
