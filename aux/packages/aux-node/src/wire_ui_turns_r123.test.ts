// R123: the aux socket calls behind /steer, /stop and /btw (wire_turns.ts createAuxTurns + assistControlFromTurns).
import assert from "node:assert/strict";
import { test } from "node:test";
import { assistControlFromTurns } from "../../mission/src/assist/control.ts";
import { agentControlOf, createAuxTurns, type AuxRpc } from "./wire_turns.ts";

function rpc() {
  const calls: Array<{ method: string; params: any }> = [];
  const r: AuxRpc = {
    async call(method: string, params?: unknown) {
      calls.push({ method, params });
      if (method === "chat.steer") return { ok: true, queued: (params as any).session_id === "idle" ? "follow_up" : "steer" } as never;
      if (method === "chat.btw") return { ok: true, text: "side answer" } as never;
      return {} as never;
    },
    onNotification() {},
  };
  return { r, calls };
}

test("AuxTurns.btw asks chat.btw and returns the answer; steer returns where the text went; cancel is chat.cancel", async () => {
  const { r, calls } = rpc();
  const t = await createAuxTurns(r);
  assert.equal(await t.btw("overlord-assist", "s1", "what now?"), "side answer");
  assert.deepEqual(calls.find((c) => c.method === "chat.btw")!.params, { agent: "overlord-assist", session_id: "s1", text: "what now?" });
  assert.deepEqual(await t.steer("a", "s1", "go blue", "alice"), { ok: true, queued: "steer" });
  await t.cancel("a", "s1");
  assert.ok(calls.some((c) => c.method === "chat.cancel" && c.params.session_id === "s1"));
});

test("assistControlFromTurns: cancel/steer/btw go to the overlord-assist agent in the chat's own session; steer says steer or follow_up", async () => {
  const { r, calls } = rpc();
  const c = assistControlFromTurns(agentControlOf(await createAuxTurns(r)), "overlord-assist");
  assert.equal(await c.cancel("s2"), true);
  assert.equal(await c.steer("s2", "x", "alice"), "steer");
  assert.equal(await c.steer("idle", "y", "alice"), "follow_up");
  assert.equal(await c.btw("s2", "q"), "side answer");
  for (const m of ["chat.cancel", "chat.steer", "chat.btw"]) assert.ok(calls.some((x) => x.method === m && x.params.agent === "overlord-assist"), m);
});
