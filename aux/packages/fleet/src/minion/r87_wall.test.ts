// R87 (v0.11.2): the turn's wall-time limit travels with the turn request. A task hook may name wall_s (seconds); the
// runner hands it to the agents port as TurnRequest.wall_s. A task whose hook names none sends no wall_s, so the agent's
// own default applies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TaskRunner, type AgentsPort, type FleetSender, type TurnRequest } from "./index.ts";

function rig() {
  const reqs: TurnRequest[] = [];
  const sender: FleetSender = { send: async () => ({ msg_id: "1" }) };
  const agents: AgentsPort = {
    listAgents: async () => [{ agent: "alice" }],
    runTurn: async (req) => {
      reqs.push(req);
      return { stop_reason: "end", text: "ok" };
    },
    cancelTurn: async () => undefined,
  };
  const runner = new TaskRunner({ sender, agents, scheduleEvery: () => () => undefined });
  return { runner, reqs };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test("a hook's wall_s reaches the agents port as TurnRequest.wall_s", async () => {
  const f = rig();
  f.runner.onTask(() => ({ wall_s: 3000 }));
  await f.runner.assign({ task_id: "w1", run_id: "r1", agent: "alice", body: "do it", request_id: "q1" });
  await tick();
  assert.equal(f.reqs.length, 1);
  assert.equal(f.reqs[0]!.wall_s, 3000);
});

test("without a hook wall_s the request carries none (the agent's default applies)", async () => {
  const f = rig();
  f.runner.onTask(() => ({ text: "changed" }));
  await f.runner.assign({ task_id: "w2", run_id: "r2", agent: "alice", body: "do it", request_id: "q2" });
  await tick();
  assert.equal(f.reqs.length, 1);
  assert.equal("wall_s" in f.reqs[0]!, false);
});

test("a bad wall_s (zero, negative, NaN) is ignored", async () => {
  for (const [i, bad] of [0, -5, Number.NaN].entries()) {
    const f = rig();
    f.runner.onTask(() => ({ wall_s: bad }));
    await f.runner.assign({ task_id: `w3${i}`, run_id: `r3${i}`, agent: "alice", body: "x", request_id: `q3${i}` });
    await tick();
    assert.equal("wall_s" in f.reqs[0]!, false);
  }
});
