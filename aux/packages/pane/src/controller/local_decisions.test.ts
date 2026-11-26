// Card t_340f7b05: the owner's Approve / Deny made on this node (a minion's own Agent Chat page) ends the wait of the
// action at once, with no core decision (the aux principal may not call approvals.decide). The fake core here has no
// approvals.decide at all and never decides the escalation: only the local decision can release the action.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModeGate } from "../driver/actions.ts";
import { fakeCore } from "./fake.ts";
import { LocalDecisions } from "./local_decisions.ts";
import { type ApprovalNotice } from "./owner_turns.ts";
import { PaneController } from "./pane.ts";

const AGENT = "agent-a";
const gate: ModeGate = () => ({ decision: "confirm", rule: "operator_rule", mode: "operator" });

async function setup() {
  const core = fakeCore({ decision: "never" });
  const notices: ApprovalNotice[] = [];
  const localDecisions = new LocalDecisions();
  const ctl = new PaneController({ api: core.api, localDecisions, approvalWaitMs: 5_000, onApprovalNotice: (_a, n) => notices.push(n) });
  ctl.setModeGate(gate);
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  const pending = async () => {
    for (let i = 0; i < 100 && notices.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    return notices[0]!;
  };
  return { core, ctl, id, ref, notices, localDecisions, pending };
}

test("Approve on this node releases the waiting click within 1 s, without a core decision", async () => {
  const { core, ctl, id, ref, notices, localDecisions, pending } = await setup();
  const run = ctl.act(id, AGENT, { kind: "click", ref });
  const n = await pending();
  assert.equal(n.state, "pending");
  assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), "waits before the click");
  const t0 = Date.now();
  assert.equal(localDecisions.decide(n.request_id, "approve"), true);
  const out = await run;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(Date.now() - t0 < 1_000, "released at once");
  assert.deepEqual(notices.map((x) => x.state), ["pending", "approved"]);
  assert.ok(core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
  assert.ok(!core.calls.some((c) => c.method === "approvals.decide"), "no core admin call");
  assert.equal(localDecisions.decide(n.request_id, "approve"), false, "a decision is used once");
});

test("Deny on this node refuses the waiting click within 1 s: it never runs", async () => {
  const { core, ctl, id, ref, notices, localDecisions, pending } = await setup();
  const run = ctl.act(id, AGENT, { kind: "click", ref });
  const n = await pending();
  const t0 = Date.now();
  assert.equal(localDecisions.decide(n.request_id, "deny"), true);
  const out = await run;
  assert.equal(out.error?.code, "approval_denied");
  assert.ok(Date.now() - t0 < 1_000);
  assert.deepEqual(notices.map((x) => x.state), ["pending", "denied"]);
  assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
});

test("a decision for an id nothing waits on is refused", () => {
  assert.equal(new LocalDecisions().decide("req-x", "approve"), false);
});
