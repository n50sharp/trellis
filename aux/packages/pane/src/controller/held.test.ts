// card D109d: when a pane is not the agent's, the refusal says in plain words who has it (the owner who pressed Take
// over) or that it is paused and nobody holds it.
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { fakeCore } from "./fake.ts";
import { PaneController } from "./pane.ts";

const AGENT = "agent-a";
const controllers: PaneController[] = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.closeAll("stop");
});

async function setup() {
  const core = fakeCore();
  const ctl = new PaneController({ api: core.api });
  controllers.push(ctl);
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders" });
  return { ctl, id: res.pane.pane_id };
}

async function takenOver() {
  const s = await setup();
  const reply = await s.ctl.applyLease({ pane_id: s.id, op: "take_over", role: "owner", login: "ana" });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return s;
}

async function paused() {
  const s = await setup();
  const lease = await s.ctl.yieldLease(s.id, AGENT);
  assert.equal(lease.state, "paused");
  return s;
}

const OWNER = { code: "E_FORBIDDEN", message: /held by the owner, ana, who pressed Take over/ };
const PAUSED = { code: "E_FORBIDDEN", message: /is paused and nobody holds it/ };

describe("the refusal on a pane the agent does not hold (D109d)", () => {
  test("snapshot after the owner's take over names the owner", async () => {
    const { ctl, id } = await takenOver();
    await assert.rejects(ctl.snapshot(id, AGENT), OWNER);
  });

  test("act after the owner's take over names the owner", async () => {
    const { ctl, id } = await takenOver();
    await assert.rejects(ctl.act(id, AGENT, { kind: "screenshot" }), OWNER);
  });

  test("snapshot on a paused pane says nobody holds it", async () => {
    const { ctl, id } = await paused();
    await assert.rejects(ctl.snapshot(id, AGENT), PAUSED);
  });

  test("act on a paused pane says nobody holds it", async () => {
    const { ctl, id } = await paused();
    await assert.rejects(ctl.act(id, AGENT, { kind: "screenshot" }), PAUSED);
  });
});
