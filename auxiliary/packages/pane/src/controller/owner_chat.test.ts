// Agent control from Agent Chat: an action the owner asked for in Agent Chat passes the trust-mode
// gate in every mode and is audited as owner_chat_request; any other approval is announced (pending / decided /
// timeout) so the chat can show Approve / Deny; the chat gets a report of what the agent did.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ModeGate } from "../driver/actions.ts";
import { type Decision, fakeCore } from "./fake.ts";
import { PaneController } from "./pane.ts";
import { type ApprovalNotice, OWNER_CHAT_RULE, OwnerTurns } from "./owner_turns.ts";

const AGENT = "agent-a";
const gateOf = (mode: "advisor" | "operator" | "supervisor", decision: "draft" | "confirm" | "allow"): ModeGate => () => ({ decision, rule: `${mode}_rule`, mode });

async function setup(opts: { decision?: Decision; approvalWaitMs?: number; gate?: ModeGate; stamp?: boolean } = {}) {
  const core = fakeCore({ decision: opts.decision ?? "never" });
  const notices: ApprovalNotice[] = [];
  const ownerTurns = new OwnerTurns();
  const ctl = new PaneController({ api: core.api, ownerTurns, approvalWaitMs: opts.approvalWaitMs ?? 150, onApprovalNotice: (a, n) => (assert.equal(a, AGENT), notices.push(n)) });
  if (opts.gate) ctl.setModeGate(opts.gate);
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders", ...(opts.stamp === false ? {} : { stamp: { mission_id: "m-1", task_id: "t-1" } }) });
  const id = res.pane.pane_id;
  const refOf = async (name: string) => (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === name)!.ref;
  return { core, ctl, id, refOf, notices, ownerTurns };
}

const actions = (core: ReturnType<typeof fakeCore>) => core.sink.events.filter((e) => e.kind === "pane_action");

describe("owner chat request is the owner's confirmation", () => {
  for (const [mode, decision] of [["advisor", "draft"], ["operator", "confirm"], ["supervisor", "confirm"]] as const) {
    test(`${mode}: a click the owner asked for in Agent Chat runs without an approval and is audited owner_chat_request`, async () => {
      const { core, ctl, id, refOf, notices, ownerTurns } = await setup({ gate: gateOf(mode, decision) });
      const ref = await refOf("View order");
      const turn = ownerTurns.begin(AGENT);
      const out = await ctl.act(id, AGENT, { kind: "click", ref });
      turn.end();
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.ok(!core.sink.log.includes("api:escalate"), "no approval asked");
      assert.equal(notices.length, 0);
      const first = actions(core)[0]!;
      assert.equal(first.payload.mode_rule, OWNER_CHAT_RULE);
      assert.equal(first.payload.mode, mode);
      assert.equal(first.payload.result, "ok");
      assert.ok(core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
    });

    test(`${mode}: a Delete click during an owner turn still asks, and a deny stops it`, async () => {
      const { core, ctl, id, refOf, ownerTurns } = await setup({ gate: gateOf(mode, decision), decision: "deny", approvalWaitMs: 2_000 });
      const ref = await refOf("Delete order");
      const turn = ownerTurns.begin(AGENT);
      const out = await ctl.act(id, AGENT, { kind: "click", ref });
      turn.end();
      assert.equal(out.error?.code, "approval_denied", JSON.stringify(out));
      assert.equal(core.calls.filter((c) => c.method === "escalate").length, 1);
      assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
    });
  }

  test("the same click without an owner turn still waits for an approval (operator confirm) and then times out in the chat", async () => {
    const { core, ctl, id, refOf, notices } = await setup({ gate: gateOf("operator", "confirm"), approvalWaitMs: 120 });
    const ref = await refOf("View order");
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(out.error?.code, "approval_timeout");
    assert.deepEqual(notices.map((n) => n.state), ["pending", "timeout"]);
    assert.equal(notices[0]!.wait_ms, 120);
    assert.match(notices[0]!.label, /View order/);
    assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
  });

  test("an owner turn that ended no longer lets actions through", async () => {
    const { ctl, id, refOf, notices, ownerTurns } = await setup({ gate: gateOf("operator", "confirm"), approvalWaitMs: 100 });
    const ref = await refOf("View order");
    ownerTurns.begin(AGENT).end();
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(out.error?.code, "approval_timeout");
    assert.equal(notices[0]?.state, "pending");
  });

  test("another agent's owner turn does not count", async () => {
    const { ctl, id, refOf, notices, ownerTurns } = await setup({ gate: gateOf("operator", "confirm"), approvalWaitMs: 100 });
    const ref = await refOf("View order");
    ownerTurns.begin("agent-b");
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    assert.equal(out.error?.code, "approval_timeout");
    assert.equal(notices[0]?.state, "pending");
  });
});

describe("approval in the chat", () => {
  test("an Operator mission click announces a pending approval; Approve releases it at once", async () => {
    const { core, ctl, id, refOf, notices } = await setup({ gate: gateOf("operator", "confirm"), approvalWaitMs: 5_000 });
    const ref = await refOf("View order");
    const run = ctl.act(id, AGENT, { kind: "click", ref }, { intent: "Open order 1042" });
    for (let i = 0; i < 100 && notices.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(notices[0]?.state, "pending");
    assert.equal(notices[0]?.request_id, "req-1");
    assert.equal(notices[0]?.summary, "Open order 1042");
    assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), "waits before the click");
    const t0 = Date.now();
    core.state.decision = "approve"; // the owner pressed Approve in Plan & approvals (core canvas route, human:<login>)
    const out = await run;
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.ok(Date.now() - t0 < 2_000, "released at once, not after the wait window");
    assert.deepEqual(notices.map((n) => n.state), ["pending", "approved"]);
    assert.ok(core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
  });

  test("Deny: the click never runs and the chat is told denied", async () => {
    const { core, ctl, id, refOf, notices } = await setup({ gate: gateOf("operator", "confirm"), approvalWaitMs: 5_000 });
    const ref = await refOf("View order");
    const run = ctl.act(id, AGENT, { kind: "click", ref });
    for (let i = 0; i < 100 && notices.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    core.state.decision = "deny";
    const out = await run;
    assert.equal(out.error?.code, "approval_denied");
    assert.deepEqual(notices.map((n) => n.state), ["pending", "denied"]);
    assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
  });
});

describe("what the agent did", () => {
  test("a step of an owner chat turn is reported with its summary and the page it left", async () => {
    const { ctl, id, refOf, ownerTurns } = await setup({ decision: "approve" });
    const ref = await refOf("View order");
    const turn = ownerTurns.begin(AGENT);
    const out = await ctl.act(id, AGENT, { kind: "click", ref });
    turn.end();
    assert.equal(out.ok, true);
    assert.equal(turn.reports.length, 1);
    const r = turn.reports[0]!;
    assert.equal(r.kind, "click");
    assert.equal(r.ok, true);
    assert.match(r.summary, /Clicked/);
    assert.match(r.summary, /View order/);
    assert.equal(r.url, out.snapshot?.url);
    assert.equal(r.title, out.snapshot?.title);
  });

  test("no owner turn, no report", async () => {
    const { ctl, id, refOf, ownerTurns } = await setup({ decision: "approve" });
    const ref = await refOf("View order");
    await ctl.act(id, AGENT, { kind: "click", ref });
    const turn = ownerTurns.begin(AGENT);
    assert.equal(turn.reports.length, 0);
  });
});
