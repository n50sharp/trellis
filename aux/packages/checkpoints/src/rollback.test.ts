import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Checkpointer, type CheckpointAppendEvent } from "./checkpointer.ts";
import { listCheckpoints, rollbackCheckpoint } from "./rollback.ts";

async function makeTempSandbox() {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-cp-rollback-"));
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

async function snapshotTreeHashes(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  async function walk(cur: string) {
    const entries = (await fsp.readdir(cur, { withFileTypes: true })).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const e of entries) {
      const full = path.join(cur, e.name);
      const rel = path.relative(dir, full);
      if (e.isDirectory()) {
        out.set(rel + "/", "<dir>");
        await walk(full);
      } else if (e.isFile()) {
        const buf = await fsp.readFile(full);
        out.set(rel, createHash("sha256").update(buf).digest("hex"));
      }
    }
  }
  await walk(dir);
  return out;
}

test("list returns newest first and rollback restores 3 files byte-for-byte including deleting created file", async () => {
  const sb = await makeTempSandbox();
  try {
    const file1 = path.join(sb.workspace, "one.txt");
    const file2 = path.join(sb.workspace, "nested", "two.bin");
    const file3CreatedAfter = path.join(sb.workspace, "nested", "three-new.txt");
    const unrelatedFile = path.join(sb.workspace, "unrelated.txt");

    const orig1 = Buffer.from("original text content\nline 2\n", "utf8");
    const orig2 = Buffer.from([0x00, 0xfe, 0xed, 0xbe, 0xef, 0x0a, 0xff]);

    await fsp.writeFile(file1, orig1);
    await fsp.mkdir(path.dirname(file2), { recursive: true });
    await fsp.writeFile(file2, orig2);
    await fsp.writeFile(unrelatedFile, "stay intact", "utf8");

    if (process.platform !== "win32") {
      await fsp.chmod(file1, 0o750);
      await fsp.chmod(file2, 0o600);
    }

    let clock = 1_700_000_000_000;
    const events: CheckpointAppendEvent[] = [];
    const append = (ev: CheckpointAppendEvent) => {
      events.push(ev);
    };

    const cp = new Checkpointer({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
      append,
      now: () => (clock += 1000),
    });

    const first = await cp.beforeWrite({
      turn_id: "turn-1",
      paths: [file1, file2, file3CreatedAfter],
    });
    assert.ok(first.checkpointId);

    // Simulate agent writes during turn-1
    await fsp.writeFile(file1, "corrupted overwrite", "utf8");
    await fsp.rm(file2); // even deleted!
    await fsp.writeFile(file3CreatedAfter, "created in turn-1", "utf8");
    await fsp.writeFile(unrelatedFile, "unrelated modified later", "utf8");
    if (process.platform !== "win32") {
      await fsp.chmod(file1, 0o644);
    }

    // Second turn creates a newer checkpoint
    const second = await cp.beforeWrite({
      turn_id: "turn-2",
      paths: [file1],
    });
    assert.ok(second.checkpointId);

    // list() returns newest first
    const listed = await listCheckpoints({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });
    assert.equal(listed.length, 2);
    assert.equal(listed[0]!.id, second.checkpointId);
    assert.equal(listed[1]!.id, first.checkpointId);
    assert.equal(listed[1]!.fileCount, 3);
    assert.equal(listed[1]!.bytes, orig1.length + orig2.length);

    // Rollback to first checkpoint
    const res = await rollbackCheckpoint(first.checkpointId!, {
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
      append,
    });
    assert.equal(res.checkpointId, first.checkpointId);
    assert.equal(res.turnId, "turn-1");
    assert.equal(res.restored.length, 2);
    assert.equal(res.deleted.length, 1);
    assert.equal(res.skipped.length, 0);

    // Byte-for-byte verification
    assert.deepEqual(await fsp.readFile(file1), orig1);
    assert.deepEqual(await fsp.readFile(file2), orig2);
    await assert.rejects(() => fsp.stat(file3CreatedAfter), { code: "ENOENT" });
    // Unrelated file was NOT recorded in checkpoint, so rollback must not revert or delete it
    assert.equal(await fsp.readFile(unrelatedFile, "utf8"), "unrelated modified later");

    // Mode verification (no-op on Windows)
    if (process.platform !== "win32") {
      assert.equal((await fsp.stat(file1)).mode & 0o7777, 0o750);
      assert.equal((await fsp.stat(file2)).mode & 0o7777, 0o600);
    }

    // Restored event emitted
    const restoredEvents = events.filter((e) => e.payload.op === "restored");
    assert.equal(restoredEvents.length, 1);
    assert.deepEqual(restoredEvents[0], {
      kind: "checkpoint",
      turn_id: "turn-1",
      sensitivity: "internal",
      payload: {
        checkpoint_id: first.checkpointId,
        op: "restored",
        files: 3,
        turn_id: "turn-1",
        bytes: orig1.length + orig2.length,
      },
    });
  } finally {
    await sb.cleanup();
  }
});

test("rollback leaves skipped_large files untouched", async () => {
  const sb = await makeTempSandbox();
  try {
    const big = path.join(sb.workspace, "big.bin");
    await fsp.writeFile(big, Buffer.alloc(100, 1));
    const cp = new Checkpointer({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
      maxFileBytes: 10,
    });
    const r = await cp.beforeWrite({ turn_id: "turn-big", paths: [big] });
    await fsp.writeFile(big, Buffer.alloc(100, 2));

    const res = await rollbackCheckpoint(r.checkpointId!, {
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });
    assert.equal(res.skipped.length, 1);
    assert.deepEqual(await fsp.readFile(big), Buffer.alloc(100, 2));
  } finally {
    await sb.cleanup();
  }
});

test("checkpointing and rollback never touch .git or change git status", async () => {
  const sb = await makeTempSandbox();
  try {
    execFileSync("git", ["init", "-q"], { cwd: sb.workspace });
    execFileSync("git", ["config", "user.email", "test@trellis.local"], { cwd: sb.workspace });
    execFileSync("git", ["config", "user.name", "Trellis Test"], { cwd: sb.workspace });

    const tracked = path.join(sb.workspace, "tracked.txt");
    const createdLater = path.join(sb.workspace, "untracked-new.txt");
    await fsp.writeFile(tracked, "committed\n", "utf8");
    execFileSync("git", ["add", "tracked.txt"], { cwd: sb.workspace });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: sb.workspace });

    const gitBefore = await snapshotTreeHashes(path.join(sb.workspace, ".git"));
    const statusBefore = execFileSync("git", ["status", "--porcelain"], {
      cwd: sb.workspace,
      encoding: "utf8",
    });

    const cp = new Checkpointer({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });
    const snap = await cp.beforeWrite({
      turn_id: "turn-git",
      paths: [tracked, createdLater],
    });

    await fsp.writeFile(tracked, "dirty change\n", "utf8");
    await fsp.writeFile(createdLater, "new untracked\n", "utf8");

    await rollbackCheckpoint(snap.checkpointId!, {
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    const gitAfter = await snapshotTreeHashes(path.join(sb.workspace, ".git"));
    const statusAfter = execFileSync("git", ["status", "--porcelain"], {
      cwd: sb.workspace,
      encoding: "utf8",
    });

    assert.equal(statusAfter, statusBefore);
    assert.deepEqual(gitAfter, gitBefore);
    assert.equal(await fsp.readFile(tracked, "utf8"), "committed\n");
  } finally {
    await sb.cleanup();
  }
});
