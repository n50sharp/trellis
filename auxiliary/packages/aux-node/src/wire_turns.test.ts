// Card t_80b47a4a: the mission turn carries mission_id/task_id from the running task to the agent (turn.run `mission`),
// and the owner steers the runner hands back after a tool batch are passed to the agent's running turn (chat.steer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { missionAgentPort, overlordRunTurn, type AuxTurns, type TurnOptions } from "./wire_turns.ts";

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

// Card t_e199a150: after the owner's Deny the task ends blocked (capability_gap), whatever the agent's final text says.
test("missionAgentPort: an owner denial in the task ends it blocked with the refused action as the need", async () => {
  let denied: string | undefined;
  const turns: Pick<AuxTurns, "turn" | "steer"> = {
    async turn(_a, _t, opts) {
      opts?.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act" } });
      denied = "click Agents item";
      opts?.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: false } });
      return { stop_reason: "end", text: "The heading is Fleet Configuration (read from another pane)" };
    },
    async steer() {},
  };
  const port = missionAgentPort(turns, { ownerDenied: () => denied });
  const out = await port.runTurn({ agent: "a", session_id: "s", turn_id: "t", text: "go", trigger: "fleet", tools: [], pane_id: "p", mission_id: "m", task_id: "task-1" } as never, { step: async () => [] });
  assert.match(out.capability_gap ?? "", /owner refused click Agents item/);
});

test("missionAgentPort: an agent that keeps going after the Deny is cancelled after the grace and the task ends blocked", async () => {
  let denied: string | undefined;
  const cancelled: string[] = [];
  let release: () => void = () => {};
  const turns = {
    async turn(_a: string, _t: string, opts?: TurnOptions) {
      opts?.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: false } });
      await new Promise<void>((r) => (release = r));
      return { stop_reason: "cancelled" as never, text: "" };
    },
    async steer() {},
    async cancel(a: string, s: string) {
      cancelled.push(`${a}/${s}`);
      release();
    },
  };
  denied = "navigate /agents";
  const port = missionAgentPort(turns as never, { ownerDenied: () => denied, graceMs: 20 });
  const out = await port.runTurn({ agent: "a", session_id: "s", turn_id: "t", text: "go", trigger: "fleet", tools: [], pane_id: "p", mission_id: "m", task_id: "task-1" } as never, { step: async () => [] });
  assert.deepEqual(cancelled, ["a/s"]);
  assert.match(out.capability_gap ?? "", /owner refused navigate/);
});

test("overlordRunTurn: two assist messages reach the runtime with the same session_id and overlord-assist profile, and turn 2 sees turn 1", async () => {
  const calls: Array<{ agent: string; text: string; opts?: TurnOptions }> = [];
  const sessions = new Map<string, string[]>();
  const turns: Pick<AuxTurns, "turn" | "listAgents"> = {
    async listAgents() {
      return ["overlord", "overlord-assist"];
    },
    async turn(agent, text, opts) {
      calls.push({ agent, text, ...(opts ? { opts } : {}) });
      const sid = opts?.session_id ?? `ephemeral-${calls.length}`;
      const history = sessions.get(sid) ?? [];
      const reply = history.length ? `saw:${history.join("|")};now:${text}` : `first:${text}`;
      history.push(text);
      sessions.set(sid, history);
      return { stop_reason: "end", text: JSON.stringify({ say: reply, patch: null }) };
    },
  };
  const runTurn = overlordRunTurn(turns, "overlord");
  const r1 = await runTurn({ mission_id: "assist:assist-operate-m1", prompt: "remember alpha", attempt: 1 });
  const r2 = await runTurn({ mission_id: "assist:assist-operate-m1", prompt: "what did I say?", attempt: 1 });
  assert.equal(calls[0]!.agent, "overlord-assist");
  assert.equal(calls[0]!.opts?.session_id, "assist-operate-m1");
  assert.equal(calls[1]!.agent, "overlord-assist");
  assert.equal(calls[1]!.opts?.session_id, "assist-operate-m1");
  assert.match(r2.text, /saw:remember alpha/);

  // Non-assist planning turn still uses preferred overlord agent and no session_id.
  await runTurn({ mission_id: "m1", prompt: "plan", attempt: 1 });
  assert.equal(calls[2]!.agent, "overlord");
  assert.equal(calls[2]!.opts?.session_id, undefined);
});

test("D27: when the core has no agent account for overlord-assist, the assist turn never falls back to overlord (no terminal tools) and returns a plain not-ready reply", async () => {
  const calls: Array<{ agent: string; sid?: string }> = [];
  const turns: Pick<AuxTurns, "turn" | "listAgents"> = {
    async listAgents() {
      return ["overlord", "overlord-assist"];
    },
    async turn(agent, _text, opts) {
      calls.push({ agent, ...(opts?.session_id ? { sid: opts.session_id } : {}) });
      if (agent === "overlord-assist") throw Object.assign(new Error('proc: agent "overlord-assist" does not exist'), { code: "E_NOT_FOUND" });
      return { stop_reason: "end", text: "ok" };
    },
  };
  const runTurn = overlordRunTurn(turns, "overlord");
  const r1 = await runTurn({ mission_id: "assist:assist-operate-m1", prompt: "hi", attempt: 1 });
  assert.match(r1.text, /not ready/i);
  const r2 = await runTurn({ mission_id: "assist:assist-operate-m1", prompt: "again", attempt: 1 });
  assert.match(r2.text, /not ready/i);
  assert.deepEqual(calls, [
    { agent: "overlord-assist", sid: "assist-operate-m1" },
  ]);
  // Non-assist mission/planning turns still use overlord.
  const r3 = await runTurn({ mission_id: "m1", prompt: "plan", attempt: 1 });
  assert.equal(r3.text, "ok");
  assert.equal(calls[1]?.agent, "overlord");
});

test("D27: when overlord-assist is not in listAgents, assist turns never run on overlord", async () => {
  const calls: string[] = [];
  const turns: Pick<AuxTurns, "turn" | "listAgents"> = {
    async listAgents() {
      return ["overlord"];
    },
    async turn(agent) {
      calls.push(agent);
      return { stop_reason: "end", text: "ran-on-overlord" };
    },
  };
  const runTurn = overlordRunTurn(turns, "overlord");
  const r1 = await runTurn({ mission_id: "assist:assist-mission", prompt: "help me fill this in", attempt: 1 });
  assert.match(r1.text, /not ready/i);
  assert.deepEqual(calls, [], "must never invoke overlord for an assist turn");
});

test("D4: other turn errors are not hidden by the missing-agent guard", async () => {
  const turns: Pick<AuxTurns, "turn" | "listAgents"> = {
    async listAgents() {
      return ["overlord", "overlord-assist"];
    },
    async turn() {
      throw Object.assign(new Error("budget exceeded"), { code: "E_BUDGET" });
    },
  };
  await assert.rejects(overlordRunTurn(turns, "overlord")({ mission_id: "assist:x", prompt: "hi", attempt: 1 }), /budget exceeded/);
});

test("D27: missing overlord-assist account warns once, and the next assist turn does not warn again", async () => {
  const warnings: string[] = [];
  const turns: Pick<AuxTurns, "turn" | "listAgents"> = {
    async listAgents() {
      return ["overlord", "overlord-assist"];
    },
    async turn(agent) {
      if (agent === "overlord-assist") throw Object.assign(new Error('proc: agent "overlord-assist" does not exist'), { code: "E_NOT_FOUND" });
      return { text: "ok", stop_reason: "end" } as never;
    },
  };
  const run = overlordRunTurn(turns, undefined, (m) => warnings.push(m));
  await run({ mission_id: "assist:s1", prompt: "hi" } as never);
  await run({ mission_id: "assist:s1", prompt: "again" } as never);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /overlord-assist.*not ready|no core account/);
});

test("D32+D70: planning turns (profile overlord-plan) run only on overlord-plan and never fall back to overlord-assist or overlord", async () => {
  const calls: string[] = [];
  const mk = (names: string[]): Pick<AuxTurns, "turn" | "listAgents"> => ({
    async listAgents() { return names; },
    async turn(agent) { calls.push(agent); return { stop_reason: "end", text: "{}" }; },
  });
  const req = { mission_id: "m1", prompt: "plan", attempt: 1, profile: "overlord-plan" } as never;
  await overlordRunTurn(mk(["overlord", "overlord-plan", "overlord-assist"]), "overlord")(req);
  assert.deepEqual(calls, ["overlord-plan"]);
  await assert.rejects(overlordRunTurn(mk(["overlord", "overlord-assist"]), "overlord")(req), /planner is not ready/);
  await assert.rejects(overlordRunTurn(mk(["overlord"]), "overlord")(req), /planner is not ready/);
  assert.equal(calls.includes("overlord-assist"), false);
  assert.equal(calls.includes("overlord"), false);
});

test("D32+D70: a planner profile with no core account rejects with planner not ready, warns once, and never falls back to overlord-assist or overlord", async () => {
  const calls: string[] = [];
  const turns: Pick<AuxTurns, "turn" | "listAgents"> = {
    async listAgents() { return ["overlord", "overlord-plan", "overlord-assist"]; },
    async turn(agent) {
      calls.push(agent);
      if (agent === "overlord-plan") throw Object.assign(new Error('proc: agent "overlord-plan" does not exist'), { code: "E_NOT_FOUND" });
      return { stop_reason: "end", text: "{}" };
    },
  };
  const warnings: string[] = [];
  const run = overlordRunTurn(turns, "overlord", (m) => warnings.push(m));
  const req = { mission_id: "m1", prompt: "plan", attempt: 1, profile: "overlord-plan" } as never;
  await assert.rejects(run(req), /planner is not ready/);
  await assert.rejects(run(req), /planner is not ready/);
  assert.deepEqual(calls, ["overlord-plan"], "the missing planner is tried once, then skipped with no fallback");
  assert.equal(calls.includes("overlord-assist"), false);
  assert.equal(calls.includes("overlord"), false);
  assert.equal(warnings.length, 1);
});

test("CC2: 3 assist turns 30 s apart (fake clock) call listAgents once; a 'does not exist' turn lists again once and still answers ASSIST_NOT_READY", async () => {
  let now = 1_000;
  let listCalls = 0;
  let failNext = false;
  const turns: Pick<AuxTurns, "turn" | "listAgents"> = {
    async listAgents() {
      listCalls++;
      return ["overlord", "overlord-assist"];
    },
    async turn() {
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error('proc: agent "overlord-assist" does not exist'), { code: "E_NOT_FOUND" });
      }
      return { stop_reason: "end", text: JSON.stringify({ say: "ok", patch: null }) };
    },
  };
  const runTurn = overlordRunTurn(turns, "overlord", undefined, { now: () => now });
  const r1 = await runTurn({ mission_id: "assist:s1", prompt: "one", attempt: 1 });
  now += 30_000;
  const r2 = await runTurn({ mission_id: "assist:s1", prompt: "two", attempt: 1 });
  now += 30_000;
  const r3 = await runTurn({ mission_id: "assist:s1", prompt: "three", attempt: 1 });
  assert.equal(listCalls, 1, "3 assist turns 30 s apart should only call listAgents once");
  assert.equal(r1.timing?.agent_list_ms !== undefined, true);
  assert.equal(r2.timing?.agent_list_ms, 0);
  assert.equal(r3.timing?.agent_list_ms, 0);

  failNext = true;
  const r4 = await runTurn({ mission_id: "assist:s1", prompt: "four", attempt: 1 });
  assert.match(r4.text, /not ready/i);
  // After 'does not exist', listAgents.forget() was called, so the next turn lists again once.
  const r5 = await runTurn({ mission_id: "assist:s1", prompt: "five", attempt: 1 });
  assert.match(r5.text, /not ready/i);
  assert.equal(listCalls, 2, "a 'does not exist' turn should forget the cache so the next turn lists again once");
});
