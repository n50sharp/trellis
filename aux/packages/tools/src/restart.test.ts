import assert from "node:assert/strict";
import { test } from "node:test";
import { Registry } from "./registry.ts";
import { trellisRestart, type RestartToolCore } from "./restart.ts";

function makeCtx(core?: RestartToolCore) {
  return {
    agentId: "overlord",
    sessionId: "s-restart",
    toolCallId: "tc-1",
    workspace: "/tmp/ws",
    core,
  };
}

function textOf(res: { content: Array<{ type: string; text?: string }> }): string {
  return res.content.map((c) => c.text ?? "").join("\n");
}

test("trellis_restart asks owner OK before restarting and executes on approve", async () => {
  const calls: Array<{ kind: string; payload: unknown }> = [];
  const reg = new Registry();
  reg.register(trellisRestart);

  const res = await reg.runTool(
    "trellis_restart",
    { target: "all" },
    makeCtx({
      approveExec: async (req) => {
        calls.push({ kind: "approve", payload: req.command });
        return { approved: true };
      },
      restart: async (req) => {
        calls.push({ kind: "restart", payload: req.target });
        return { ok: true, target: req.target, message: "Restarting Trellis (core + aux)." };
      },
    }),
  );

  assert.equal(res.details?.isError, false);
  assert.match(textOf(res), /Restarting Trellis/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].kind, "approve");
  assert.match(String(calls[0].payload), /stops running work/);
  assert.deepEqual(calls[1], { kind: "restart", payload: "all" });
});

test("trellis_restart does not restart when owner denies", async () => {
  let restarted = false;
  const reg = new Registry();
  reg.register(trellisRestart);

  const res = await reg.runTool(
    "trellis_restart",
    { target: "aux" },
    makeCtx({
      approveExec: async () => ({ approved: false, message: "the owner denied this restart" }),
      restart: async () => {
        restarted = true;
        return { ok: true, target: "aux" };
      },
    }),
  );

  assert.equal(res.details?.isError, true);
  assert.equal(restarted, false);
  assert.match(textOf(res), /denied/);
});

test("trellis_restart refuses when approveExec is unavailable or probation is active", async () => {
  const reg = new Registry();
  reg.register(trellisRestart);

  const noApprove = await reg.runTool("trellis_restart", { target: "aux" }, makeCtx({}));
  assert.equal(noApprove.details?.isError, true);
  assert.match(textOf(noApprove), /owner approval is required/);

  const probation = await reg.runTool(
    "trellis_restart",
    { target: "all" },
    makeCtx({
      approveExec: async () => ({ approved: true }),
      restart: async () => {
        throw new Error("restart refused: upgrade probation is active until 2026-11-28T06:00:00Z");
      },
    }),
  );
  assert.equal(probation.details?.isError, true);
  assert.match(textOf(probation), /probation is active/);
});
