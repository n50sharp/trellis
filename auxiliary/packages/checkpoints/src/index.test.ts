import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as checkpoints from "./index.ts";

test("public API exports expected symbols and no tool definitions", () => {
  assert.equal(checkpoints.PACKAGE, "@trellis/checkpoints");
  assert.equal(checkpoints.DEFAULT_MAX_FILES_PER_CHECKPOINT, 200);
  assert.equal(checkpoints.DEFAULT_MAX_FILE_BYTES, 5 * 1024 * 1024);
  assert.equal(checkpoints.DEFAULT_MAX_CHECKPOINTS, 50);
  assert.equal(typeof checkpoints.CheckpointStore, "function");
  assert.equal(typeof checkpoints.Checkpointer, "function");
  assert.equal(typeof checkpoints.CheckpointRollback, "function");
  assert.equal(typeof checkpoints.CheckpointError, "function");
  assert.equal(typeof checkpoints.listCheckpoints, "function");
  assert.equal(typeof checkpoints.rollbackCheckpoint, "function");
  assert.equal(typeof checkpoints.generateCheckpointId, "function");
  assert.equal(typeof checkpoints.isValidCheckpointId, "function");
  assert.equal(typeof checkpoints.resolveInAllowedRoots, "function");

  for (const [name, val] of Object.entries(checkpoints)) {
    if (val && typeof val === "object") {
      const candidate = val as Record<string, unknown>;
      const isTool =
        typeof candidate.name === "string" &&
        typeof candidate.toolset === "string" &&
        typeof candidate.run === "function";
      assert.equal(isTool, false, `must not export tool-like object: ${name}`);
    }
  }
});

test("end-to-end Checkpointer + listCheckpoints + rollbackCheckpoint via public index", async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-cp-e2e-"));
  try {
    const agentHome = path.join(base, "home");
    const workspace = path.join(base, "ws");
    await fsp.mkdir(agentHome, { recursive: true });
    await fsp.mkdir(workspace, { recursive: true });

    const a = path.join(workspace, "a.txt");
    const b = path.join(workspace, "b.txt");
    await fsp.writeFile(a, "before-a", "utf8");

    const events: checkpoints.CheckpointAppendEvent[] = [];
    const cp = new checkpoints.Checkpointer({
      agentHome,
      allowedRoots: [workspace],
      append: (ev) => {
        events.push(ev);
      },
    });

    const bw1 = await cp.beforeWrite({ turn_id: "t1", paths: [a] });
    await fsp.writeFile(a, "after-a", "utf8");
    const bw2 = await cp.beforeWrite({ turn_id: "t1", paths: [a, b] });
    await fsp.writeFile(b, "created-b", "utf8");

    assert.equal(bw1.created, true);
    assert.equal(bw2.created, false);
    assert.equal(bw1.checkpointId, bw2.checkpointId);

    const listed = await checkpoints.listCheckpoints({
      agentHome,
      allowedRoots: [workspace],
    });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.id, bw1.checkpointId);
    assert.equal(listed[0]!.fileCount, 2);

    const rb = new checkpoints.CheckpointRollback({
      agentHome,
      allowedRoots: [workspace],
      append: (ev) => {
        events.push(ev);
      },
    });
    const res = await rb.rollback(listed[0]!.id);
    assert.equal(res.restored.length, 1);
    assert.equal(res.deleted.length, 1);
    assert.equal(await fsp.readFile(a, "utf8"), "before-a");
    await assert.rejects(() => fsp.stat(b), { code: "ENOENT" });

    assert.deepEqual(
      events.map((e) => e.payload.op),
      ["created", "restored"],
    );
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
});
