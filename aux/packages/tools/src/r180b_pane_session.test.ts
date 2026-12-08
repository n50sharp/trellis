// R180 part B review (card t_4275cac2, item 4): pane_act and pane_snapshot hand the agent's chat session id to the pane host.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Registry } from "./registry.ts";
import { paneTools, type PaneToolHost } from "./pane.ts";
import { makeCtx, rmrf, tempDir } from "./testutil.ts";

test("pane_act and pane_snapshot pass ctx.sessionId to the host", async () => {
  const seen: Array<{ m: string; opts: Record<string, unknown> | undefined }> = [];
  const host = {
    async snapshot(_id: string, _a: string, opts?: Record<string, unknown>) {
      seen.push({ m: "snapshot", opts });
      return { text: "[e1] button Go", url: "https://shop.example/" };
    },
    async act(_id: string, _a: string, _req: unknown, opts?: Record<string, unknown>) {
      seen.push({ m: "act", opts });
      return { ok: true, step: 1, kind: "click", summary: "Clicked" };
    },
    list: () => [],
  } as unknown as PaneToolHost;
  const reg = new Registry();
  for (const t of paneTools(() => host)) reg.register(t);
  const ws = tempDir();
  try {
    const ctx = makeCtx(ws);
    await reg.runTool("pane_act", { pane_id: "p-1", kind: "click", ref: "e1" }, { ...ctx, toolCallId: "tc-1" });
    await reg.runTool("pane_snapshot", { pane_id: "p-1" }, { ...ctx, toolCallId: "tc-2" });
    assert.equal(seen.find((s) => s.m === "act")?.opts?.["sessionId"], ctx.sessionId);
    assert.equal(seen.find((s) => s.m === "snapshot")?.opts?.["sessionId"], ctx.sessionId);
  } finally {
    rmrf(ws);
  }
});
