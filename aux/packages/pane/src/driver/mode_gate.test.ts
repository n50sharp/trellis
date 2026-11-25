// T157: the driver hook: draft before any CDP call, confirm via the approval branch, allow skips it, BLOCKED stays.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PaneController } from "../controller/pane.ts";
import { fakeCore } from "../controller/fake.ts";
import type { ModeGate } from "./actions.ts";

async function pane(gate: ModeGate | null) {
  const core = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: core.api });
  const res = await ctl.open({ agentId: "a", url: "https://shop.example.test/orders" });
  const driver = ctl.get(res.pane.pane_id)!.actor.driver;
  driver.setModeGate(gate);
  const refs = (await driver.snapshot()).refs;
  return { core, ctl, driver, refs };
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
  test("BLOCKED stays blocked even when the gate allows", async () => {
    const { driver, refs } = await pane(g("allow"));
    const r = (await driver.act({ kind: "type", ref: refs.find((x) => x.sensitive)!.ref, text: "x" })) as { error?: { code: string } };
    assert.equal(r.error?.code, "action_blocked");
  });
});
