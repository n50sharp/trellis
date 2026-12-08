// R180 part B review (card t_4275cac2, item 4): CorePaneHost.act carries the chat session id inside the request to the core.
import assert from "node:assert/strict";
import { test } from "node:test";

import { CorePaneHost, type PaneCore } from "./pane-host.ts";

function host() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const core = { call: async (method: string, params: Record<string, unknown>) => (calls.push({ method, params }), { ok: true, step: 1, kind: "click", summary: "x" }) } as unknown as PaneCore;
  return { h: new CorePaneHost(core), calls };
}

test("act with a sessionId sends request.session_id; the caller's request object is not changed", async () => {
  const { h, calls } = host();
  const req = { kind: "click", ref: "e1" };
  await h.act("p1", "coder", req, { sessionId: "s1" });
  assert.equal((calls[0]!.params["request"] as Record<string, unknown>)["session_id"], "s1");
  assert.deepEqual(req, { kind: "click", ref: "e1" });
});

test("act without a sessionId sends no session_id key", async () => {
  const { h, calls } = host();
  await h.act("p1", "coder", { kind: "click", ref: "e1" });
  assert.equal("session_id" in (calls[0]!.params["request"] as Record<string, unknown>), false);
});
