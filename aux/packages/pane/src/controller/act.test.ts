// (1) run_skill: a learned skill by name in one act; (2) an approval that is not answered in time keeps the
// action waiting (it no longer gives up when the core request runs out) and the owner's Stop ends it; (4) the owner's own
// replay is ledgered as pane_action. The real chain: PaneController -> PaneActor -> driver -> trust gate -> LocalDecisions.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModeGate } from "../driver/actions.ts";
import { APPROVAL_HOLD_MS, APPROVAL_POLL_MS, APPROVAL_WAIT_MS, HELD_NOTE, setApprovalHoldMs, setSkillRunner, stopAllApprovals, stopApproval, type SkillRunner } from "./act.ts";
import { fakeCore } from "./fake.ts";
import { LocalDecisions } from "./local_decisions.ts";
import { type ApprovalNotice } from "./owner_turns.ts";
import { PaneController } from "./pane.ts";

const AGENT = "agent-a";
const gate: ModeGate = () => ({ decision: "confirm", rule: "operator_rule", mode: "operator" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(o: { waitMs?: number; holdMs?: number; local?: boolean } = {}) {
  setApprovalHoldMs(o.holdMs ?? null); // the controller passes no hold to its actors: the node-wide one is set here
  const core = fakeCore({ decision: "never" });
  const notices: ApprovalNotice[] = [];
  const localDecisions = new LocalDecisions();
  const ctl = new PaneController({
    api: core.api,
    ...(o.local === false ? {} : { localDecisions }),
    approvalWaitMs: o.waitMs ?? 250,
    onApprovalNotice: (_a, n) => notices.push(n),
  } as never);
  ctl.setModeGate(gate);
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" });
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  const waitCard = async () => {
    for (let i = 0; i < 100 && notices.filter((x) => x.state === "pending").length < 1; i++) await sleep(10);
    return notices.filter((x) => x.state === "pending")[0]!;
  };
  const clicked = () => core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed");
  return { core, ctl, notices, localDecisions, id, ref, waitCard, clicked };
}

test("D41: an approval answered after the core request ran out still lets the waiting action carry on", async () => {
  const { ctl, id, ref, waitCard, localDecisions, notices, clicked } = await setup({ waitMs: 250, holdMs: 5_000 });
  const act = ctl.act(id, AGENT, { kind: "click", ref });
  const card = await waitCard();
  await sleep(500); // past the 250 ms the core request lives
  let settled = false;
  void act.finally(() => (settled = true));
  await sleep(50);
  assert.equal(settled, false, "the action is still waiting after the core request ran out");
  assert.equal(clicked(), false, "nothing ran yet");
  assert.equal(localDecisions.decide(card.request_id, "approve"), true, "the owner's late Approve reaches the waiting action");
  const out = await act;
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.approval_state, "approved");
  assert.equal(clicked(), true);
  // the chat card never turned into a "gave up" ending: pending (twice: the wait, then the rolling wait), then approved
  assert.deepEqual(notices.map((n) => n.state), ["pending", "pending", "approved"]);
  assert.ok(notices[1]!.wait_ms > 0);
  // the rolling-wait card says plainly that the fleet page's Approve is too late now, the first card does not
  assert.ok(notices[1]!.summary.endsWith(HELD_NOTE), notices[1]!.summary);
  assert.ok(!notices[0]!.summary.includes("too late"), notices[0]!.summary);
  assert.ok(/too late to approve on the fleet page/.test(HELD_NOTE) && /own page/.test(HELD_NOTE) && /try again/.test(HELD_NOTE));
});

test("D41: a late Deny ends the wait as denied and runs nothing", async () => {
  const { ctl, id, ref, waitCard, localDecisions, clicked } = await setup({ waitMs: 200, holdMs: 5_000 });
  const act = ctl.act(id, AGENT, { kind: "click", ref });
  const card = await waitCard();
  await sleep(350);
  assert.equal(localDecisions.decide(card.request_id, "deny"), true);
  const out = await act;
  assert.equal(out.ok, false);
  assert.equal(out.error?.code, "approval_denied");
  assert.equal(clicked(), false);
});

test("D41: the owner's Stop closes the request and ends the wait at once, during the core wait and after it", async () => {
  for (const waitFor of [0, 400]) {
    const { ctl, id, ref, waitCard, notices, clicked } = await setup({ waitMs: 300, holdMs: 5_000 });
    const act = ctl.act(id, AGENT, { kind: "click", ref });
    const card = await waitCard();
    await sleep(waitFor);
    const t0 = Date.now();
    assert.equal(stopApproval(card.request_id), true);
    const out = await act;
    assert.ok(Date.now() - t0 < 500, "ended at once");
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "approval_stopped", JSON.stringify(out));
    assert.equal(clicked(), false, "a stopped approval never runs the action");
    assert.equal(notices.at(-1)!.state, "denied", "the card is closed");
    assert.equal(stopApproval(card.request_id), false, "nothing waits on it any more");
  }
});

test("D41: stopAllApprovals wakes every waiting action on the node", async () => {
  const a = await setup({ waitMs: 300, holdMs: 5_000 });
  // a second pane of the same node (one fake core, so its request ids differ)
  const b2 = await a.ctl.open({ agentId: AGENT, sessionId: "s-2", url: "https://shop.example/orders" });
  const b = { id: b2.pane.pane_id, ref: (await a.ctl.get(b2.pane.pane_id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref };
  const actA = a.ctl.act(a.id, AGENT, { kind: "click", ref: a.ref });
  const actB = a.ctl.act(b.id, AGENT, { kind: "click", ref: b.ref });
  for (let i = 0; i < 100 && a.notices.filter((x) => x.state === "pending").length < 2; i++) await sleep(10);
  assert.equal(stopAllApprovals(), 2);
  assert.equal((await actA).error?.code, "approval_stopped");
  assert.equal((await actB).error?.code, "approval_stopped");
  assert.equal(stopAllApprovals(), 0);
});

test("D41: with no decision at all the action gives up when the hold runs out (approval_timeout), not before", async () => {
  const { ctl, id, ref, notices } = await setup({ waitMs: 150, holdMs: 500 });
  const t0 = Date.now();
  const out = await ctl.act(id, AGENT, { kind: "click", ref });
  const took = Date.now() - t0;
  assert.equal(out.ok, false);
  assert.equal(out.error?.code, "approval_timeout");
  assert.ok(took >= 450, `waited the whole hold (${took} ms)`);
  assert.equal(notices.at(-1)!.state, "timeout");
  // The agent is told in plain words that the approval ran out of time (not a "no"); the click was not done
  assert.match(out.error?.message ?? "", /ran out of time/);
  assert.match(out.error?.message ?? "", /not a no/);
});

test("D41: where this node has no local decisions the action still gives up when the core request runs out", async () => {
  const { ctl, id, ref } = await setup({ waitMs: 200, holdMs: 5_000, local: false });
  const t0 = Date.now();
  const out = await ctl.act(id, AGENT, { kind: "click", ref });
  assert.equal(out.error?.code, "approval_timeout");
  assert.ok(Date.now() - t0 < 1_500);
});

test("D41 run_skill: one act runs the skill; every step goes through the actor's step path (ledger, gate) and the page is looked at again for each", async () => {
  const core = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: core.api } as never);
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" });
  const id = res.pane.pane_id;
  const seen: string[] = [];
  const runner: SkillRunner = async (io) => {
    seen.push(`${io.pane_id}:${io.name}`);
    const view = await io.view();
    const ref = view.refs.find((r) => r.name === "View order")!.ref;
    const r = await io.step({ kind: "click", ref });
    return { status: r.ok ? "done" : "failed", title: "Orders: open order", message: `Ran 1 step of Orders: open order.`, steps: [{ index: 0, kind: "click", ok: r.ok, via: "role+name" }] };
  };
  setSkillRunner(runner);
  try {
    const out = await ctl.act(id, AGENT, { kind: "run_skill", name: "  open   order " } as never);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.kind, "run_skill");
    assert.equal(out.steps?.length, 1);
    assert.equal(out.steps?.[0]?.kind, "click");
    assert.deepEqual(seen, [`${id}:open order`], "the name reaches the runner cleaned up");
    const actions = core.sink.events.filter((e) => e.kind === "pane_action");
    assert.ok(actions.length >= 1 && actions.every((e) => e.payload.actor === "agent"), "the steps are ledgered as the agent's pane_action");
    assert.ok(core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
  } finally {
    setSkillRunner(null);
  }
});

test("D41 run_skill: no name, no runner, a failing runner and a failed result each answer with a clear code", async () => {
  const core = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: core.api } as never);
  const id = (await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" })).pane.pane_id;
  setSkillRunner(null);
  assert.equal((await ctl.act(id, AGENT, { kind: "run_skill", name: "x" } as never)).error?.code, "skills_unavailable");
  setSkillRunner(async () => ({ status: "done", title: "t", message: "m", steps: [] }));
  try {
    assert.equal((await ctl.act(id, AGENT, { kind: "run_skill", name: "  " } as never)).error?.code, "invalid_skill");
    setSkillRunner(async () => {
      throw Object.assign(new Error('no learned skill called "zzz"'), { code: "E_NOT_FOUND" });
    });
    const nf = await ctl.act(id, AGENT, { kind: "run_skill", name: "zzz" } as never);
    assert.equal(nf.ok, false);
    assert.equal(nf.error?.code, "E_NOT_FOUND");
    assert.match(nf.error?.message ?? "", /zzz/);
    setSkillRunner(async () => ({ status: "needs_input", title: "t", message: "Step 2 types a secret, which was never stored.", steps: [] }));
    const ni = await ctl.act(id, AGENT, { kind: "run_skill", name: "login" } as never);
    assert.equal(ni.ok, false);
    assert.equal(ni.error?.code, "needs_input");
    assert.match(ni.error?.message ?? "", /secret/);
  } finally {
    setSkillRunner(null);
  }
});

test("D41: recordOwnerStep ledgers the owner's replay step as pane_action (actor human:<login>, never the typed text)", async () => {
  const core = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: core.api } as never);
  const id = (await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" })).pane.pane_id;
  const actor = ctl.get(id)!.actor;
  const before = actor.nextStep;
  const e1 = await actor.recordOwnerStep({ actor: "human:owner", kind: "click", summary: "Replayed show cloud layer: click Layers", ok: true, label: "button \"Layers\"", point: { x: 60, y: 35 }, extra: { skill: "learned-x", skill_step: 1, skill_steps: 2, via: "learned_skill" } });
  const e2 = await actor.recordOwnerStep({ actor: "human:owner", kind: "type", summary: "Replayed show cloud layer: type 5 characters", ok: false, chars: 5, extra: { skill: "learned-x", skill_step: 2, skill_steps: 2, via: "learned_skill" } });
  assert.ok(e1 && e2 && e1 !== e2);
  assert.equal(actor.nextStep, before + 2, "owner steps share the pane's step numbering");
  const rows = core.sink.events.filter((e) => e.kind === "pane_action" && e.payload.actor === "human:owner");
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.payload.result, "ok");
  assert.equal(rows[0]!.payload.skill, "learned-x");
  assert.deepEqual(rows[0]!.payload.point, { x: 60, y: 35 });
  assert.equal(rows[1]!.payload.result, "failed");
  assert.equal(rows[1]!.payload.chars, 5);
  assert.equal(JSON.stringify(rows).includes("text_preview"), false);
  assert.equal(rows[0]!.payload.irreversible, false);
});

test("D42: the wait constants line up: core request, machine hold and the 15 min the owner has", () => {
  assert.equal(APPROVAL_WAIT_MS, 15 * 60_000);
  assert.equal(APPROVAL_WAIT_MS, APPROVAL_HOLD_MS, "the core request lives as long as the machine holds the action");
  assert.ok(APPROVAL_POLL_MS <= 120_000, "one long poll stays under the core's 120 s cap on escalation.status");
  assert.ok(APPROVAL_POLL_MS < APPROVAL_WAIT_MS);
});

test("D42: with the default wait the core is asked for 15 min and each status poll stays within 120 s", async () => {
  const { ctl, id, ref, waitCard, core, localDecisions } = await (async () => {
    setApprovalHoldMs(null);
    const core = fakeCore({ decision: "never" });
    const notices: ApprovalNotice[] = [];
    const localDecisions = new LocalDecisions();
    const ctl = new PaneController({ api: core.api, localDecisions, onApprovalNotice: (_a: string, n: ApprovalNotice) => notices.push(n) } as never);
    ctl.setModeGate(gate);
    const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" });
    const id = res.pane.pane_id;
    const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
    const waitCard = async () => {
      for (let i = 0; i < 100 && notices.filter((x) => x.state === "pending").length < 1; i++) await sleep(10);
      return notices.filter((x) => x.state === "pending")[0]!;
    };
    return { ctl, id, ref, waitCard, core, localDecisions };
  })();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const orig = core.api.call.bind(core.api);
  (core.api as { call: unknown }).call = (method: string, params: Record<string, unknown>, o?: unknown) => {
    calls.push({ method, params });
    return (orig as (...a: unknown[]) => unknown)(method, params, o);
  };
  const act = ctl.act(id, AGENT, { kind: "click", ref });
  const card = await waitCard();
  localDecisions.decide(card.request_id, "deny");
  await act;
  const esc = calls.find((c) => c.method === "escalate")!;
  assert.equal(esc.params.ttl_s, 900, "the core is asked to keep the request 15 min");
  for (const c of calls.filter((x) => x.method === "escalation.status")) assert.ok(Number(c.params.wait_ms) <= 120_000, String(c.params.wait_ms));
});

for (const [label, asks] of [["Delete order", 3], ["View order", 1]] as const) {
  test(`Operator: an approved batch of two "${label}" clicks makes ${asks} ask${asks === 1 ? " (the batch only)" : "s (the batch, then each Delete)"}`, async () => {
    setApprovalHoldMs(null);
    const core = fakeCore({ decision: "approve" });
    const ctl = new PaneController({ api: core.api, approvalWaitMs: 2_000 } as never);
    ctl.setModeGate(gate);
    const id = (await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" })).pane.pane_id;
    const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === label)!.ref;
    const out = await ctl.act(id, AGENT, { kind: "batch", actions: [{ kind: "click", ref }, { kind: "click", ref }] } as never);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(core.sink.log.filter((l) => l === "cdp:Input.dispatchMouseEvent:mousePressed").length, 2);
    assert.equal(core.calls.filter((c) => c.method === "escalate").length, asks);
    if (label === "Delete order") assert.ok(!core.sink.events.some((e) => e.kind === "pane_action" && e.payload.mode_rule === "operator_batch_confirmed"));
  });
}
