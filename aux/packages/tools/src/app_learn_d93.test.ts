// D93: the agent's app_learn stop answers ok even when the node's answer is the short one of a Kheira explore (no endpoints, no session).
import assert from "node:assert/strict";
import { test } from "node:test";
import { appLearnTools, type AppLearnHost } from "./app_learn.ts";
import { Registry } from "./registry.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

test("D93: a short stop answer (no endpoints, no session) is a normal stop, not an internal error", async () => {
  const host = {
    async stop() {
      return { stopped: true, watch: { saved: [{ title: "Gods: Flights", name: "Flights", steps: 2 }], steps: 2, explore: true, refused: 0 }, message: "Thank you. Kheira now goes through every clickable feature you found." };
    },
  } as unknown as AppLearnHost;
  const reg = new Registry();
  for (const t of appLearnTools(() => host)) reg.register(t);
  const ws = tempDir();
  try {
    const r = await reg.runTool("app_learn", { action: "stop" }, { ...makeCtx(ws), toolCallId: "tc-1" });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /Kheira now goes through/);
    assert.match(text(r), /Flights/);
  } finally {
    rmrf(ws);
  }
});
