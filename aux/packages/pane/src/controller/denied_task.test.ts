// Card t_e199a150: ONE Deny in Agent Chat is the owner's answer for that task. The real chain: PaneController -> PaneActor
// -> driver -> trust gate (operator confirm) -> approval card (onApprovalNotice) -> LocalDecisions.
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
  const open = async (task: string, stamp = true) => {
    const res = await ctl.open({ agentId: AGENT, sessionId: `s-${task}`, url: "https://shop.example/orders", ...(stamp ? { stamp: { mission_id: "m-1", task_id: task } } : {}) });
    const id = res.pane.pane_id;
    const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
    return { id, ref };
  };
  const waitCard = async (n: number) => {
    for (let i = 0; i < 100 && notices.filter((x) => x.state === "pending").length < n; i++) await new Promise((r) => setTimeout(r, 10));
    return notices.filter((x) => x.state === "pending");
  };
  return { core, ctl, notices, localDecisions, open, waitCard };
}

test("one Deny: the next click, navigate and batch of the task are refused at once, no second card", async () => {
  const { core, ctl, notices, localDecisions, open, waitCard } = await setup();
  const { id, ref } = await open("t-1");
  const first = ctl.act(id, AGENT, { kind: "click", ref });
  const [card] = await waitCard(1);
  assert.equal(localDecisions.decide(card!.request_id, "deny"), true);
  const out1 = await first;
  assert.equal(out1.error?.code, "approval_denied");
  assert.match(out1.error?.message ?? "", /do not retry/i);
  assert.match(out1.error?.message ?? "", /blocked/i);
  assert.equal(ctl.ownerDenied("t-1") !== undefined, true);

  const t0 = Date.now();
  const click = await ctl.act(id, AGENT, { kind: "click", ref });
  const nav = await ctl.act(id, AGENT, { kind: "navigate", url: "https://shop.example/agents" });
  const batch = await ctl.act(id, AGENT, { kind: "batch", actions: [{ kind: "click", ref }] });
  assert.ok(Date.now() - t0 < 1_000, "refused at once");
  for (const r of [click, nav, batch]) {
    assert.equal(r.ok, false);
    assert.match(r.error?.code ?? "", /owner_denied_earlier/, JSON.stringify(r));
    assert.match(r.error?.message ?? "", /do not retry/i);
    assert.match(r.error?.message ?? "", /no new pane/i);
  }
  assert.equal(notices.filter((n) => n.state === "pending").length, 1, "exactly one approval card");
  assert.ok(!core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), "no denied click ever ran");
});

test("a pane the agent opens itself in the same turn inherits the denial; a new task asks again", async () => {
  const { ctl, notices, localDecisions, open, waitCard } = await setup();
  const a = await open("t-1");
  const first = ctl.act(a.id, AGENT, { kind: "click", ref: a.ref });
  const [card] = await waitCard(1);
  localDecisions.decide(card!.request_id, "deny");
  await first;

  // agent-opened pane: same agent and session, no stamp
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-t-1", url: "https://shop.example/orders" });
  const ref = (await ctl.get(res.pane.pane_id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  const again = await ctl.act(res.pane.pane_id, AGENT, { kind: "click", ref });
  assert.match(again.error?.code ?? "", /owner_denied_earlier/);
  assert.equal(notices.filter((n) => n.state === "pending").length, 1);

  // a new task asks as normal
  const b = await open("t-2");
  const next = ctl.act(b.id, AGENT, { kind: "click", ref: b.ref });
  const cards = await waitCard(2);
  assert.equal(cards.length, 2, "task t-2 raised its own card");
  assert.equal(ctl.ownerDenied("t-2"), undefined);
  localDecisions.decide(cards[1]!.request_id, "approve");
  assert.equal((await next).ok, true);

  // the task ended: a new run of the same id asks again
  await ctl.closeForTask("t-1", "task_end");
  assert.equal(ctl.ownerDenied("t-1"), undefined);
});
