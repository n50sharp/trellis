// D42 (v0.11.1): the agent's pane.act call waits at least as long as the machine holds an action for the owner's OK
// (APPROVAL_HOLD_MS, 15 min), plus a margin, so the call does not give up while the owner is still deciding.
import assert from "node:assert/strict";
import { test } from "node:test";

import { APPROVAL_HOLD_MS } from "../../pane/src/controller/act.ts";
import { CorePaneHost, type PaneCore } from "./pane-host.ts";

test("D42: pane.act waits at least the approval hold plus a margin, taken from the one constant", async () => {
  const seen: Array<{ method: string; timeoutMs: number }> = [];
  const core: PaneCore = {
    async call<R>(method: string, _params: Record<string, unknown>, opts: { timeoutMs: number }): Promise<R> {
      seen.push({ method, timeoutMs: opts.timeoutMs });
      return {} as R;
    },
  };
  const host = new CorePaneHost(core);
  await host.act("pane-1", "agent-1", { kind: "click" });
  const act = seen.find((s) => s.method === "pane.act")!;
  assert.ok(act.timeoutMs >= APPROVAL_HOLD_MS + 10_000, `act timeout ${act.timeoutMs} must cover the ${APPROVAL_HOLD_MS} ms hold plus a margin`);
  assert.ok(act.timeoutMs <= APPROVAL_HOLD_MS + 120_000, "the margin stays small");
});
