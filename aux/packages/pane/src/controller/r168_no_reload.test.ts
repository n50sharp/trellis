// R168b: during a mission step a reload of the app's pane (F5, Ctrl+R) is refused with a plain note; the owner's own chat turn and a pane with no mission are not touched.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeCore } from "./fake.ts";
import { PaneController } from "./pane.ts";
import { isReloadAction, missionReloadRefusal } from "./act.ts";

const AGENT = "agent-a";

test("R168b: key F5 and Ctrl+R on a mission pane are refused, nothing is sent to the page; other keys still work", async () => {
  const core = fakeCore({ decision: "never" });
  const ctl = new PaneController({ api: core.api });
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  for (const req of [{ kind: "key", key: "F5" }, { kind: "key", key: "r", modifiers: ["Control"] }, { kind: "key", key: "Ctrl+R" }] as const) {
    const out = await ctl.act(id, AGENT, req as never);
    assert.equal(out.ok, false, JSON.stringify(req));
    assert.equal(out.error?.code, "reload_refused");
    assert.match(out.error?.message ?? "", /not allowed during a mission step/i);
  }
  assert.ok(!core.sink.log.some((l) => /Page\.reload|F5/.test(l)), "no reload reached the page");
  const ok = await ctl.act(id, AGENT, { kind: "key", key: "Tab" } as never);
  assert.notEqual(ok.error?.code, "reload_refused");
});

test("R168b: a pane with no mission stamp may reload; the helper is generic", async () => {
  const core = fakeCore({ decision: "never" });
  const ctl = new PaneController({ api: core.api });
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-2", url: "https://shop.example/orders" });
  const out = await ctl.act(res.pane.pane_id, AGENT, { kind: "key", key: "F5" } as never);
  assert.notEqual(out.error?.code, "reload_refused");
  assert.equal(isReloadAction({ kind: "key", key: "F5" }), true);
  assert.equal(isReloadAction({ kind: "key", key: "r" }), false);
  assert.equal(missionReloadRefusal("m", true, { kind: "key", key: "F5" }), undefined, "owner chat turn");
  assert.equal(missionReloadRefusal(undefined, false, { kind: "key", key: "F5" }), undefined);
});
