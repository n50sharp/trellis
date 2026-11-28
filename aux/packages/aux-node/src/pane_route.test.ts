// Card t_9ecd4077: an assist pane action reaches the local pane controller, or a minion over the fleet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPaneRouter, createPaneOpMinion, paneOpCarrier, type PaneOpPanes } from "./pane_route.ts";
import { createAssist } from "../../mission/src/assist/index.ts";

function fakePanes() {
  const calls: unknown[][] = [];
  const panes: PaneOpPanes = {
    async snapshot(...a) { calls.push(["snapshot", ...a]); return { text: "[e1] button Missions" }; },
    async act(...a) { calls.push(["act", ...a]); return { ok: true, step: 3, kind: "click", summary: "clicked e1" }; },
  };
  return { panes, calls };
}

test("an assist click on an overlord pane reaches the local pane controller (not the fleet)", async () => {
  const f = fakePanes();
  const remote: unknown[] = [];
  const paneAct = createPaneRouter({ local: () => f.panes, isSelf: (n) => n === "overlord" || n === "n_ryzen", remote: async (n, o) => (remote.push([n, o]), { text: "x" }) });
  const reply = JSON.stringify({ say: "Clicking.", patch: null, pane_act: { node: "n_ryzen", pane_id: "p1", kind: "click", ref: "e1", intent: "open missions" } });
  const replies = [reply, JSON.stringify({ say: "Clicked.", patch: null })]; // the loop hands the result back; the agent then answers plainly
  const a = createAssist({ runTurn: async () => replies.shift() ?? "", paneAct });
  const r = await a.ask({ screen: "operate", text: "click Missions", mission_id: "m1" });
  assert.deepEqual(f.calls, [["act", "p1", "overlord", { kind: "click", ref: "e1" }, { intent: "open missions" }], ["snapshot", "p1", "overlord"]]); // D12: one fresh read after the step
  assert.deepEqual(remote, []);
  assert.match(r.say, /Done: click on n_ryzen\. step 3 click: clicked e1/);
});

test("a minion pane goes over the fleet; the answer or the error comes back to the owner", async () => {
  const sent: unknown[] = [];
  const paneAct = createPaneRouter({ local: () => null, isSelf: () => false, remote: async (n, o) => (sent.push([n, o.kind]), n === "n_bad" ? { error: { code: "E_FORBIDDEN", message: "a human holds the pane" } } : { text: "ok" }) });
  assert.equal(await paneAct({ node: "n_min", pane_id: "p", kind: "snapshot" }), "ok");
  await assert.rejects(paneAct({ node: "n_bad", pane_id: "p", kind: "click" }), /E_FORBIDDEN: a human holds the pane/);
  assert.deepEqual(sent, [["n_min", "snapshot"], ["n_bad", "click"]]);
});

test("the main machine without a pane controller says so", async () => {
  const paneAct = createPaneRouter({ local: () => null, isSelf: () => true, remote: async () => ({ text: "" }) });
  await assert.rejects(paneAct({ node: "overlord", pane_id: "p", kind: "click" }), /no browser pane controller/);
});

test("minion side: terminal.run with pane_op acts on its controller as its agent and answers terminal.out once", async () => {
  const f = fakePanes();
  const out: Array<[string, Record<string, unknown>]> = [];
  const m = createPaneOpMinion({ panes: () => f.panes, agent: async () => "worker", send: async (k, p) => void out.push([k, p]), onError: (e) => { throw e; } });
  const carrier = paneOpCarrier("r1", { node: "n_min", pane_id: "p9", kind: "type", text: "hello", submit: true });
  assert.equal(m.handles(carrier), true);
  assert.equal(m.handles({ request_id: "x", command: "ls" }), false);
  await m.handle(carrier);
  await m.handle(carrier);
  assert.deepEqual(f.calls, [["act", "p9", "worker", { kind: "type", text: "hello", submit: true }, undefined]]);
  assert.equal(out.length, 1);
  assert.equal(out[0]![0], "terminal.out");
  assert.deepEqual(out[0]![1].pane_op_result, { text: "step 3 click: clicked e1" });
  assert.equal(out[0]![1].decision, "permit");
});

test("minion side: no controller or no agent answers an error, never silence", async () => {
  const out: Array<Record<string, unknown>> = [];
  const send = async (_k: string, p: Record<string, unknown>) => void out.push(p);
  await createPaneOpMinion({ panes: () => null, agent: async () => "w", send, onError: () => {} }).handle(paneOpCarrier("a", { node: "n", pane_id: "p", kind: "click" }));
  await createPaneOpMinion({ panes: () => fakePanes().panes, agent: async () => undefined, send, onError: () => {} }).handle(paneOpCarrier("b", { node: "n", pane_id: "p", kind: "click" }));
  assert.deepEqual(out.map((o) => (o.pane_op_result as { error: { code: string } }).error.code), ["E_UNAVAILABLE", "E_UNAVAILABLE"]);
  assert.deepEqual(out.map((o) => o.decision), ["stopped", "stopped"]);
});
