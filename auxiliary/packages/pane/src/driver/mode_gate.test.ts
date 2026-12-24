// The driver hook: draft before any CDP call, confirm via the approval branch, allow skips it, BLOCKED stays.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PaneController } from "../controller/pane.ts";
import { type Decision, fakeCore } from "../controller/fake.ts";
import type { ModeGate } from "./actions.ts";

async function pane(gate: ModeGate | null, decision: Decision = "approve") {
  const core = fakeCore({ decision });
  const ctl = new PaneController({ api: core.api });
  const res = await ctl.open({ agentId: "a", url: "https://shop.example.test/orders" });
  const driver = ctl.get(res.pane.pane_id)!.actor.driver;
  driver.setModeGate(gate);
  const refs = (await driver.snapshot()).refs;
  return { core, ctl, id: res.pane.pane_id, driver, refs };
}
const g = (decision: "allow" | "confirm" | "draft"): ModeGate => () => ({ decision, rule: "t" });

describe("PaneDriver mode gate", () => {
  test("draft: mode_drafted and no CDP input", async () => {
    const { core, driver, refs } = await pane(g("draft"));
    const start = core.sink.log.length;
    const r = (await driver.act({ kind: "click", ref: refs.find((x) => x.name === "View order")!.ref })) as { ok: boolean; error?: { code: string } };
    assert.equal(r.error?.code, "mode_drafted");
    assert.ok(!core.sink.log.slice(start).some((l) => l.startsWith("cdp:Input.")));
  });
  test("confirm without an approval handler is denied; ActInfo reaches the gate", async () => {
    const seen: unknown[] = [];
    const { driver, refs } = await pane((a) => (seen.push(a), { decision: "confirm", rule: "t" }));
    const r = (await driver.act({ kind: "click", ref: refs.find((x) => x.name === "View order")!.ref })) as { error?: { code: string } };
    assert.equal(r.error?.code, "approval_denied");
    const a = seen[0] as { kind: string; state_changing: boolean; origin: string; irreversible: boolean; label?: string };
    assert.deepEqual([a.kind, a.state_changing, a.origin, a.irreversible], ["click", true, "https://shop.example.test", false]);
    // the accessible name, which SOP labels glob on, not the display label 'button "View order"'
    assert.equal(a.label, "View order");
  });
  // through ctl.act: the actor's approval hook only escalates while a step is in progress
  for (const decision of ["approve", "deny"] as const) {
    test(`allow: a click on "Delete order" still asks the owner (${decision})`, async () => {
      const { core, ctl, id, refs } = await pane(g("allow"), decision);
      const out = await ctl.act(id, "a", { kind: "click", ref: refs.find((x) => x.name === "Delete order")!.ref });
      assert.equal(core.calls.filter((c) => c.method === "escalate").length, 1);
      assert.equal(out.error?.code, decision === "deny" ? "approval_denied" : undefined);
      assert.equal(core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), decision === "approve");
    });
  }
  test('allow: a click on "View order" and a raw x/y click run without an ask', async () => {
    const { core, ctl, id, refs } = await pane(g("allow"), "deny");
    for (const a of [{ kind: "click", ref: refs.find((x) => x.name === "View order")!.ref }, { kind: "click", x: 5, y: 5 }] as const) {
      const out = await ctl.act(id, "a", a);
      assert.equal(out.ok, true, JSON.stringify(out));
    }
    assert.equal(core.calls.filter((c) => c.method === "escalate").length, 0);
    assert.equal(core.sink.log.filter((l) => l === "cdp:Input.dispatchMouseEvent:mousePressed").length, 2);
  });
  test("BLOCKED stays blocked even when the gate allows", async () => {
    const { driver, refs } = await pane(g("allow"));
    const r = (await driver.act({ kind: "type", ref: refs.find((x) => x.sensitive)!.ref, text: "x" })) as { error?: { code: string } };
    assert.equal(r.error?.code, "action_blocked");
  });
});
