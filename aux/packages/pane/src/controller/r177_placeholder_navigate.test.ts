// R177 (Changi run on Ryzen v1.0.16, 8 Dec 03:39): the agent's "different way" was pane_act {kind: "navigate", url: "http://p11w.placeholder.invalid/",
// intent: "placeholder"}; it ran ("-> ok"), the app's pane showed a DNS error page and the map was lost until a second navigate. A navigate to a
// placeholder or reserved (.invalid) address is refused with a plain note and never reaches the page; real addresses still go.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeCore } from "./fake.ts";
import { PaneController } from "./pane.ts";
import { placeholderNavigateRefusal } from "./act.ts";

const AGENT = "agent-a";
const RUN_CALL = { kind: "navigate", url: "http://p11w.placeholder.invalid/" };

test("R177: the run's own navigate to http://p11w.placeholder.invalid/ is refused with a plain note; nothing is sent to the page", async () => {
  const core = fakeCore({ decision: "never" });
  const ctl = new PaneController({ api: core.api });
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  const before = core.sink.log.length;
  const out = await ctl.act(id, AGENT, RUN_CALL as never, { intent: "placeholder" });
  assert.equal(out.ok, false);
  assert.equal(out.error?.code, "placeholder_address");
  assert.match(out.error?.message ?? "", /placeholder address, not a real page/);
  assert.match(out.error?.message ?? "", /Stay on the page the pane shows/);
  assert.ok(!core.sink.log.slice(before).some((l) => /Page\.navigate|placeholder\.invalid/.test(l)), core.sink.log.slice(before).join("\n"));
  // in a batch too: the batch stops at the refused step
  const batch = await ctl.act(id, AGENT, { kind: "batch", actions: [RUN_CALL] } as never);
  assert.equal(batch.ok, false);
  assert.ok(!core.sink.log.slice(before).some((l) => /placeholder\.invalid/.test(l)));
  // a real address still goes
  const real = await ctl.act(id, AGENT, { kind: "navigate", url: "https://shop.example/cart" } as never);
  assert.notEqual(real.error?.code, "placeholder_address");
});

test("R177: placeholderNavigateRefusal: .invalid hosts and placeholder names, never a real host or another action", () => {
  for (const url of ["http://p11w.placeholder.invalid/", "https://example.invalid/x", "http://placeholder/", "http://my-placeholder.local:8080/", "http://P11W.PLACEHOLDER.INVALID./"]) {
    assert.match(placeholderNavigateRefusal({ kind: "navigate", url }) ?? "", /placeholder address/, url);
  }
  for (const url of ["http://127.0.0.1:42003/#v=2&lat=1.3644&lon=103.9915", "https://shop.example/orders", "http://maps.test:8080/world?place=Changi", "not a url"]) {
    assert.equal(placeholderNavigateRefusal({ kind: "navigate", url }), undefined, url);
  }
  assert.equal(placeholderNavigateRefusal({ kind: "click", url: "http://p11w.placeholder.invalid/" }), undefined);
  assert.equal(placeholderNavigateRefusal(undefined), undefined);
});
