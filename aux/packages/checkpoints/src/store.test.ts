import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { CheckpointStore, CheckpointError } from "./store.ts";

async function makeTempSandbox() {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-cp-store-"));
  const agentHome = path.join(base, "agent-home");
  const workspace = path.join(base, "workspace");
  const outside = path.join(base, "outside");
  await fsp.mkdir(agentHome, { recursive: true });
  await fsp.mkdir(workspace, { recursive: true });
  await fsp.mkdir(outside, { recursive: true });
  return {
    base,
    agentHome,
    checkpointsDir: path.join(agentHome, "checkpoints"),
    workspace,
    outside,
    cleanup: () => fsp.rm(base, { recursive: true, force: true }),
  };
}

test("store creates sortable cp_<ulid> directory and manifest for existing and absent files", async () => {
  const sb = await makeTempSandbox();
  try {
    const fileA = path.join(sb.workspace, "a.txt");
    const fileB = path.join(sb.workspace, "sub", "b.bin");
    const absentC = path.join(sb.workspace, "new-dir", "c.txt");
    await fsp.writeFile(fileA, "hello world\n", "utf8");
    if (process.platform !== "win32") {
      await fsp.chmod(fileA, 0o640);
    }
    await fsp.mkdir(path.dirname(fileB), { recursive: true });
    const binData = Buffer.from([0, 1, 2, 255, 128]);
    await fsp.writeFile(fileB, binData);

    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    const cp1 = await store.createCheckpoint("turn-1", [fileA, fileB, absentC]);
    assert.match(cp1.id, /^cp_[0-9a-z]{26}$/);
    assert.equal(cp1.turn_id, "turn-1");
    assert.ok(Date.parse(cp1.created) > 0);
    assert.equal(cp1.files.length, 3);

    const recA = cp1.files.find((f) => f.path.endsWith("a.txt"))!;
    assert.equal(recA.existed, true);
    assert.equal(recA.size, 12);
    assert.equal(recA.sha256, createHash("sha256").update("hello world\n").digest("hex"));
    assert.ok(recA.stored);
    if (process.platform !== "win32") {
      assert.equal(recA.mode, 0o640);
    }
    const storedBytesA = await fsp.readFile(path.join(sb.checkpointsDir, cp1.id, recA.stored!), "utf8");
    assert.equal(storedBytesA, "hello world\n");

    const recB = cp1.files.find((f) => f.path.endsWith("b.bin"))!;
    assert.equal(recB.existed, true);
    assert.equal(recB.size, 5);
    assert.deepEqual(await fsp.readFile(path.join(sb.checkpointsDir, cp1.id, recB.stored!)), binData);

    const recC = cp1.files.find((f) => f.path.endsWith("c.txt"))!;
    assert.equal(recC.existed, false);
    assert.equal(recC.size, 0);
    assert.equal(recC.sha256, null);
    assert.equal(recC.stored, null);
    assert.equal(recC.mode, null);

    // Manifest persisted on disk matches returned manifest
    const diskManifest = JSON.parse(
      await fsp.readFile(path.join(sb.checkpointsDir, cp1.id, "manifest.json"), "utf8"),
    );
    assert.deepEqual(diskManifest, cp1);

    // Sortable IDs across consecutive creations
    const cp2 = await store.createCheckpoint("turn-2", [fileA]);
    assert.ok(cp2.id > cp1.id, `expected ${cp2.id} > ${cp1.id}`);
  } finally {
    await sb.cleanup();
  }
});

test("store rejects paths outside allowedRoots with E_FORBIDDEN", async () => {
  const sb = await makeTempSandbox();
  try {
    const outsideFile = path.join(sb.outside, "secret.txt");
    await fsp.writeFile(outsideFile, "nope", "utf8");

    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    await assert.rejects(
      () => store.createCheckpoint("turn-1", [outsideFile]),
      (err: unknown) => err instanceof CheckpointError && err.code === "E_FORBIDDEN",
    );

    await assert.rejects(
      () => store.createCheckpoint("turn-1", [path.join(sb.workspace, "..", "outside", "secret.txt")]),
      (err: unknown) => err instanceof CheckpointError && err.code === "E_FORBIDDEN",
    );
  } finally {
    await sb.cleanup();
  }
});

test("store does not follow symlinks outside allowedRoots", async () => {
  const sb = await makeTempSandbox();
  try {
    const outsideFile = path.join(sb.outside, "target.txt");
    await fsp.writeFile(outsideFile, "secret", "utf8");

    const linkFile = path.join(sb.workspace, "escape-link.txt");
    const danglingLink = path.join(sb.workspace, "dangling-escape.txt");
    const linkDir = path.join(sb.workspace, "escape-dir");

    let symlinksSupported = true;
    try {
      await fsp.symlink(outsideFile, linkFile);
      await fsp.symlink(path.join(sb.outside, "future.txt"), danglingLink);
      await fsp.symlink(sb.outside, linkDir);
    } catch (err: any) {
      if (err?.code === "EPERM" || err?.code === "EACCES") {
        symlinksSupported = false;
      } else {
        throw err;
      }
    }

    if (!symlinksSupported) return;

    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    for (const p of [linkFile, danglingLink, path.join(linkDir, "inside.txt")]) {
      await assert.rejects(
        () => store.createCheckpoint("turn-1", [p]),
        (err: unknown) => err instanceof CheckpointError && err.code === "E_FORBIDDEN",
      );
    }
  } finally {
    await sb.cleanup();
  }
});

test("store rejects malformed checkpoint IDs and missing checkpoints", async () => {
  const sb = await makeTempSandbox();
  try {
    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    await assert.rejects(
      () => store.readManifest("../escape"),
      (err: unknown) => err instanceof CheckpointError && err.code === "E_FORBIDDEN",
    );

    await assert.rejects(
      () => store.readManifest("cp_01aaaaaaaaaaaaaaaaaaaaaaaa"),
      (err: unknown) => err instanceof CheckpointError && err.code === "E_NOT_FOUND",
    );
  } finally {
    await sb.cleanup();
  }
});
