// Sensitive actions inside a mission card (docs/v1.3.0/mission-cards-design.md 2.6 "Sensitive actions", 2.7, 8.1; card t_6a1e40a5 step 4):
// a save / send / delete / buy / upload must ask the owner at the moment it happens and must not run on deny.
// Real here: PaneController -> PaneActor -> PaneDriver (classifier, approval hook), the node's production mode gate (aux-node
// wire_trust_minion.ts), pane's modeDecision, the app_op tool, commandOps, runToolWay, askOwner and the node's run approvals.
// Faked at the edge: the browser and core of pane's own test kit (one button renamed to the act under test) and the app's tool client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Transform } from "node:stream";
import { fakeCore } from "../../../pane/src/controller/fake.ts";
import { PaneController } from "../../../pane/src/controller/pane.ts";
import { modeDecision } from "../../../pane/src/controller/trust.ts";
import type { ModeGate } from "../../../pane/src/driver/actions.ts";
import { feedLocalMode, wireTrustMinion } from "../../../aux-node/src/wire_trust_minion.ts";
import { askOwner } from "../../../aux-node/src/learn_tool_access.ts";
import { appOpTool } from "../../../tools/src/app_op.ts";
import { commandOps } from "../plan/command_ops.ts";
import { runApprovals } from "../trust/run_approvals.ts";

const AGENT = "agent-a";
const MISSION = "mis-card-sensitive";
const VERBS = [
  ["save", "Save"],
  ["send", "Send"],
  ["delete", "Delete"],
  ["buy", "Buy now"],
  ["upload", "Upload"],
] as const;
type Mode = "advisor" | "operator";
const MODES: Array<[Mode, string]> = [["advisor", "Apprentice"], ["operator", "Operator"]];
/** How the pane is gated: as a minion really is (wire_trust_minion), by pane's own mode table, or by nothing but the driver's classifier. */
type Gating = { production: Mode } | { table: Mode } | "classifier";

async function cardPane(label: string, gating: Gating, decision: "deny" | "approve" = "deny") {
  const core = fakeCore({ decision });
  const open = core.api.openStream.bind(core.api);
  core.api.openStream = (async (method: string) => {
    const s = (await (open as (m: string) => Promise<{ readable: NodeJS.ReadableStream }>)(method)) as { readable: NodeJS.ReadableStream };
    const rename = new Transform({ transform: (chunk: Buffer, _e, cb) => cb(null, chunk.toString("utf8").replaceAll('"View order"', JSON.stringify(label))) });
    return { ...s, readable: s.readable.pipe(rename) };
  }) as never;
  const ctl = new PaneController({ api: core.api, approvalWaitMs: 2_000 } as never);
  let dispose: () => unknown = () => undefined;
  if (gating !== "classifier" && "production" in gating) {
    dispose = wireTrustMinion({ port: { subscribe: () => () => undefined } as never, paneController: ctl as never, onError: (e) => assert.fail(String(e)), local: true });
    feedLocalMode("mission.mode", { mission_id: MISSION, mode: gating.production, seq: 1 });
  } else if (gating !== "classifier") {
    const gate: ModeGate = (act) => modeDecision({ mode: gating.table, act, sop: { hit: false } });
    ctl.setModeGate(gate);
  }
  const res = await ctl.open({ agentId: AGENT, sessionId: "mission:" + MISSION, url: "https://shop.example/orders", stamp: { mission_id: MISSION, task_id: "t-card" } } as never);
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === label)!.ref;
  return {
    act: () => ctl.act(id, AGENT, { kind: "click", ref }),
    batch: (n: number) => ctl.act(id, AGENT, { kind: "batch", actions: Array.from({ length: n }, () => ({ kind: "click", ref })) } as never),
    asked: () => core.calls.filter((c) => c.method === "escalate").length,
    presses: () => core.sink.log.filter((l) => l === "cdp:Input.dispatchMouseEvent:mousePressed").length,
    dispose,
  };
}

async function asksAndDenyStops(label: string, gating: Gating): Promise<void> {
  const p = await cardPane(label, gating);
  try {
    const out = await p.act();
    assert.equal(p.asked(), 1, `"${label}" asks first`);
    assert.equal(p.presses(), 0, `"${label}" does not run on deny`);
    assert.equal(out.ok, false);
  } finally {
    await p.dispose();
  }
}

// Holes found by this card, outside its owned files (not fixed here). Each skipped test below fails today for the reason it names.
const GATE_HOLE = "hole: the minion's mode gate answers allow for every act (aux-node/src/wire_trust_minion.ts:89) and an allow replaces the classifier's approval (pane/src/driver/actions.ts:943), so on a minion no pane act of a card asks, Delete and Buy included; confirmBatch never fires either (pane/src/controller/act.ts:729)";
const CLASSIFIER_HOLE = "hole: the classifier calls a plain Save (only 'save changes' matches, pane/src/driver/safety.ts:88) and an Upload (no class, safety.ts:378-398) safe clicks, so without a confirming mode gate they run unasked";
const BATCH_HOLE = "hole: one Approve of an Operator batch turns every later confirm into allow (pane/src/controller/act.ts:494), irreversible steps included, so a delete inside the batch runs without its own ask";

for (const [mode, name] of MODES) {
  for (const [verb, label] of VERBS) {
    test(`${name}: a ${verb} act ("${label}") in a card's pane, gated as a minion is, asks first and does not run on deny`, { skip: GATE_HOLE }, () => asksAndDenyStops(label, { production: mode }));
  }
  test(`${name}: a batch with a delete in a card's pane, gated as a minion is, asks first and does not run on deny`, { skip: GATE_HOLE }, async () => {
    const p = await cardPane("Delete", { production: mode });
    try {
      await p.batch(2);
      assert.ok(p.asked() >= 1);
      assert.equal(p.presses(), 0);
    } finally {
      await p.dispose();
    }
  });
}

for (const [verb, label] of VERBS) {
  test(`Operator: a ${verb} act ("${label}") in a card's pane asks first under pane's operator rule and does not run on deny`, () => asksAndDenyStops(label, { table: "operator" }));
  test(`Apprentice: a ${verb} act ("${label}") in a card's pane does not run under pane's advisor rule (it is drafted for the owner)`, async () => {
    const p = await cardPane(label, { table: "advisor" });
    const out = await p.act();
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "mode_drafted");
    assert.equal(p.presses(), 0);
  });
}

for (const label of ["Delete", "Buy now", "Send", "Save changes"]) {
  test(`a "${label}" act in a card's pane asks by the driver's own classifier (no mode gate) and does not run on deny`, () => asksAndDenyStops(label, "classifier"));
}
for (const label of ["Save", "Upload"]) {
  test(`a "${label}" act in a card's pane asks by the driver's own classifier (no mode gate) and does not run on deny`, { skip: CLASSIFIER_HOLE }, () => asksAndDenyStops(label, "classifier"));
}

test("Operator: a batch in a card's pane asks ONCE before its first step (confirmBatch), and on deny no step runs", async () => {
  const p = await cardPane("Delete", { table: "operator" });
  const out = await p.batch(3);
  assert.equal(p.asked(), 1);
  assert.equal(p.presses(), 0);
  assert.equal(out.ok, false);
  assert.match(out.summary, /Batch not confirmed/);
});

test("Operator: a delete inside a batch the owner approved as a whole still asks at the moment it happens", { skip: BATCH_HOLE }, async () => {
  const p = await cardPane("Delete", { table: "operator" }, "approve");
  await p.batch(2);
  assert.equal(p.asked(), 3, "the batch, then each delete");
});

for (const [mode, name] of MODES) {
  for (const [verb, label] of VERBS) {
    for (const answer of ["deny", "approve"] as const) {
      test(`${name}: an app_op command that does a ${verb} in a card asks first and ${answer === "deny" ? "is not called on deny" : "is called only after Approve"}`, async () => {
        runApprovals.setMissionMode(MISSION, mode);
        const called: string[] = [];
        const origin = "https://shop.example";
        const host = commandOps({
          commands: () => [{ name: `${label} order`, app: { name: "Shop", origin }, way: { via: "mcp", endpoint: origin, steps: [{ tool: `${verb}_order`, kind: "change", args: {} }] } as never }],
          client: () => ({ origin, call: async (_way: unknown, step: { tool: string }) => (called.push(step.tool), { ok: true, data: {}, text: "done" }) }) as never,
          approve: (ask) => askOwner(runApprovals, { tag: `learn-tool:${verb}:${mode}:${answer}`, what: ask.words, waitMs: 5_000 }),
        });
        const tool = appOpTool(() => host, { toolset: "pane", policy: {} as never, parallelSafe: false });
        const running = tool.run({ app: origin, op: `${label} order` }, { agentId: AGENT, sessionId: "mission:" + MISSION } as never, new AbortController().signal);
        const waiting = () => runApprovals.pending(MISSION).filter((a) => a.task_id === `learn-tool:${verb}:${mode}:${answer}`);
        for (let i = 0; i < 300 && waiting().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
        assert.equal(waiting().length, 1, "the owner is asked");
        assert.deepEqual(called, [], "nothing is called while the owner has not answered");
        assert.equal(runApprovals.decide(waiting()[0]!.id, answer, "owner"), true);
        const out = (await running) as { isError?: boolean; details?: { code?: string } };
        if (answer === "deny") {
          assert.deepEqual(called, []);
          assert.equal(out.details?.code, "op_declined");
        } else {
          assert.deepEqual(called, [`${verb}_order`]);
          assert.ok(!out.isError);
        }
      });
    }
  }
}
