import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  Checkpointer,
  DEFAULT_MAX_CHECKPOINTS,
  type CheckpointAppendEvent,
} from "./checkpointer.ts";
import {
  CheckpointStore,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES_PER_CHECKPOINT,
} from "./store.ts";

async function makeTempSandbox() {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-cp-policy-"));
  const agentHome = path.join(base, "agent-home");
  const workspace = path.join(base, "workspace");
  await fsp.mkdir(agentHome, { recursive: true });
  await fsp.mkdir(workspace, { recursive: true });
  return {
    base,
    agentHome,
    checkpointsDir: path.join(agentHome, "checkpoints"),
    workspace,
    cleanup: () => fsp.rm(base, { recursive: true, force: true }),
  };
}

test("beforeWrite creates at most one checkpoint per turn and appends files idempotently", async () => {
  const sb = await makeTempSandbox();
  try {
    const f1 = path.join(sb.workspace, "one.txt");
    const f2 = path.join(sb.workspace, "two.txt");
    const f3 = path.join(sb.workspace, "three.txt");
    await fsp.writeFile(f1, "v1-one", "utf8");
    await fsp.writeFile(f2, "v1-two", "utf8");

    const events: CheckpointAppendEvent[] = [];
    const cp = new Checkpointer({
      agentHome: sb.agentHome,
      allowedRoots: [sb.workspace],
      append: (ev) => {
        events.push(ev);
      },
    });

    // Empty call does nothing
    const empty = await cp.beforeWrite({ turn_id: "turn-1", paths: [] });
    assert.equal(empty.checkpointId, null);
    assert.equal(empty.created, false);
    assert.equal(events.length, 0);

    // First write call in turn-1 creates the checkpoint and emits checkpoint created event
    const r1 = await cp.beforeWrite({ turn_id: "turn-1", paths: [f1] });
    assert.ok(r1.checkpointId);
    assert.equal(r1.created, true);
    assert.equal(r1.added.length, 1);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      kind: "checkpoint",
      turn_id: "turn-1",
      sensitivity: "internal",
      payload: {
        checkpoint_id: r1.checkpointId,
        op: "created",
        files: 1,
        turn_id: "turn-1",
        bytes: 6,
      },
    });

    // Mutate f1 on disk, then call beforeWrite again in the same turn with f1, f2, f3 (absent)
    await fsp.writeFile(f1, "v2-one-modified", "utf8");
    const r2 = await cp.beforeWrite({ turn_id: "turn-1", paths: [f1, f2, f3, f2] });
    assert.equal(r2.checkpointId, r1.checkpointId);
    assert.equal(r2.created, false);
    // Only f2 and f3 are added; f1 was already captured before first write!
    assert.equal(r2.added.length, 2);
    // Still only 1 created event for the turn
    assert.equal(events.length, 1);

    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });
    const manifest = await store.readManifest(r1.checkpointId!);
    assert.equal(manifest.files.length, 3);
    const rec1 = manifest.files.find((f) => f.path.endsWith("one.txt"))!;
    const snap1 = await store.readStoredFile(r1.checkpointId!, rec1);
    assert.equal(snap1.toString("utf8"), "v1-one");
    const rec3 = manifest.files.find((f) => f.path.endsWith("three.txt"))!;
    assert.equal(rec3.existed, false);
  } finally {
    await sb.cleanup();
  }
});

test("checkpointer enforces default and configured caps (files, bytes, maxCheckpoints)", async () => {
  assert.equal(DEFAULT_MAX_FILES_PER_CHECKPOINT, 200);
  assert.equal(DEFAULT_MAX_FILE_BYTES, 5 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_CHECKPOINTS, 50);

  const sb = await makeTempSandbox();
  try {
    const smallFile = path.join(sb.workspace, "small.txt");
    const largeFile = path.join(sb.workspace, "large.bin");
    const extra1 = path.join(sb.workspace, "extra1.txt");
    const extra2 = path.join(sb.workspace, "extra2.txt");
    await fsp.writeFile(smallFile, "ok", "utf8");
    await fsp.writeFile(largeFile, Buffer.alloc(128, 7));
    await fsp.writeFile(extra1, "e1", "utf8");
    await fsp.writeFile(extra2, "e2", "utf8");

    let clock = 1_700_000_000_000;
    const cp = new Checkpointer({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
      maxFilesPerCheckpoint: 2,
      maxFileBytes: 64,
      maxCheckpoints: 2,
      now: () => (clock += 1000),
    });

    const r1 = await cp.beforeWrite({
      turn_id: "turn-a",
      paths: [smallFile, largeFile, extra1, extra2],
    });
    assert.equal(r1.added.length, 2);
    assert.equal(r1.skippedLarge.length, 1);
    assert.ok(r1.skippedLarge[0]!.endsWith("large.bin"));
    assert.equal(r1.skippedCap.length, 2);

    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });
    const m1 = await store.readManifest(r1.checkpointId!);
    assert.equal(m1.files.length, 2);
    const largeRec = m1.files.find((f) => f.path.endsWith("large.bin"))!;
    assert.equal(largeRec.skipped_large, true);
    assert.equal(largeRec.stored, null);
    assert.equal(largeRec.sha256, null);
    assert.equal(largeRec.size, 128);

    // Create 2 more checkpoints; maxCheckpoints=2 should prune the oldest (r1)
    const r2 = await cp.beforeWrite({ turn_id: "turn-b", paths: [smallFile] });
    const r3 = await cp.beforeWrite({ turn_id: "turn-c", paths: [smallFile] });

    const remaining = await store.listManifests();
    assert.deepEqual(
      remaining.map((m) => m.id),
      [r3.checkpointId, r2.checkpointId],
    );
  } finally {
    await sb.cleanup();
  }
});

test("checkpointer module exports no tool definitions importable by tool registry", async () => {
  const mod = await import("./checkpointer.ts");
  const storeMod = await import("./store.ts");
  for (const [name, val] of [...Object.entries(mod), ...Object.entries(storeMod)]) {
    if (val && typeof val === "object") {
      const candidate = val as Record<string, unknown>;
      const looksLikeTool =
        typeof candidate.name === "string" &&
        typeof candidate.toolset === "string" &&
        typeof candidate.run === "function";
      assert.equal(looksLikeTool, false, `unexpected tool-like export: ${name}`);
    }
  }
});
