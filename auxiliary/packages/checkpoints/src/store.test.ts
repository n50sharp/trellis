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

// --- Pinning tests for the manifest save path ------------------------------
// These pin the externally visible behaviour of store.ts's own save helper
// (atomicWriteFile, store.ts:63-74) so that swapping it for the shared
// @trellis/aux-sdk atomicWriteFile cannot change any observable outcome:
//  - manifest text is exactly JSON.stringify(manifest, null, 2) + "\n" (one trailing newline)
//  - the save writes a temp file in the checkpoint dir and renames it over the target,
//    so no temp file survives and manifest.json is never truncated in place
//  - addFiles rewrites manifest.json only when at least one file was added
//  - a failed create leaves no checkpoint directory behind

async function listDirOrEmpty(dir: string): Promise<string[]> {
  try {
    return await fsp.readdir(dir);
  } catch (err: any) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
}

test("pinning: createCheckpoint saves manifest.json as 2-space JSON with one trailing newline and no temp file", async () => {
  const sb = await makeTempSandbox();
  try {
    const fileA = path.join(sb.workspace, "a.txt");
    await fsp.writeFile(fileA, "alpha\n", "utf8");
    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    const manifest = await store.createCheckpoint("turn-pin", [fileA]);
    const cpDir = path.join(sb.checkpointsDir, manifest.id);

    const raw = await fsp.readFile(path.join(cpDir, "manifest.json"), "utf8");
    assert.equal(raw, JSON.stringify(manifest, null, 2) + "\n");
    assert.ok(raw.includes('\n  "id": '), "manifest keeps 2-space indent and manifest field order");
    assert.ok(raw.endsWith("\n"), "manifest ends with a newline");
    assert.ok(!raw.endsWith("\n\n"), "manifest ends with exactly one newline");

    const entries = (await fsp.readdir(cpDir)).sort();
    assert.deepEqual(entries, ["files", "manifest.json"]);
    assert.equal(
      entries.filter((n: string) => n.includes(".tmp") || n.includes("trellis-tmp")).length,
      0,
      "the temp file used by the save must not survive it",
    );

    assert.deepEqual(await store.readManifest(manifest.id), manifest);
  } finally {
    await sb.cleanup();
  }
});

test("pinning: addFiles rewrites manifest.json atomically in the same format and leaves stored blobs untouched", async () => {
  const sb = await makeTempSandbox();
  try {
    const fileA = path.join(sb.workspace, "a.txt");
    const fileB = path.join(sb.workspace, "b.txt");
    await fsp.writeFile(fileA, "alpha\n", "utf8");
    await fsp.writeFile(fileB, "beta\n", "utf8");
    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    const first = await store.createCheckpoint("turn-pin", [fileA]);
    const cpDir = path.join(sb.checkpointsDir, first.id);
    const manifestPath = path.join(cpDir, "manifest.json");
    const rawBefore = await fsp.readFile(manifestPath, "utf8");
    const blobPath = path.join(cpDir, first.files[0].stored!);
    const blobBefore = await fsp.readFile(blobPath);
    const blobStatBefore = await fsp.stat(blobPath);

    const result = await store.addFiles(first.id, [fileB]);
    assert.equal(result.added.length, 1);
    assert.equal(result.added[0].path.endsWith("b.txt"), true);

    const rawAfter = await fsp.readFile(manifestPath, "utf8");
    assert.notEqual(rawAfter, rawBefore);
    assert.equal(rawAfter, JSON.stringify(result.manifest, null, 2) + "\n");
    assert.ok(rawAfter.endsWith("\n") && !rawAfter.endsWith("\n\n"));

    const entries = (await fsp.readdir(cpDir)).sort();
    assert.deepEqual(entries, ["files", "manifest.json"]);

    assert.deepEqual(await fsp.readFile(blobPath), blobBefore, "rewriting the manifest must not touch captured blobs");
    assert.equal((await fsp.stat(blobPath)).mtimeMs, blobStatBefore.mtimeMs);

    assert.deepEqual(await store.readManifest(first.id), result.manifest);
  } finally {
    await sb.cleanup();
  }
});

test("pinning: addFiles leaves manifest.json untouched when nothing new is added", async () => {
  const sb = await makeTempSandbox();
  try {
    const fileA = path.join(sb.workspace, "a.txt");
    await fsp.writeFile(fileA, "alpha\n", "utf8");
    const cpStore = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    const first = await cpStore.createCheckpoint("turn-pin", [fileA]);
    const manifestPath = path.join(sb.checkpointsDir, first.id, "manifest.json");
    const rawBefore = await fsp.readFile(manifestPath, "utf8");
    const statBefore = await fsp.stat(manifestPath);

    // Same file twice: deduped inside addFiles, so nothing is added and nothing is saved.
    const result = await cpStore.addFiles(first.id, [fileA, fileA]);
    assert.equal(result.added.length, 0);
    assert.deepEqual(result.skippedCap, []);

    assert.equal(await fsp.readFile(manifestPath, "utf8"), rawBefore);
    const statAfter = await fsp.stat(manifestPath);
    assert.equal(statAfter.size, statBefore.size);
    assert.equal(statAfter.mtimeMs, statBefore.mtimeMs, "manifest must not be rewritten when addFiles adds nothing");
    if (process.platform !== "win32") {
      // The save renames a temp file over the target, which swaps the inode; no rename means no save.
      assert.equal(statAfter.ino, statBefore.ino, "manifest inode must not change when addFiles adds nothing");
    }
  } finally {
    await sb.cleanup();
  }
});

test("pinning: a failed capture leaves no checkpoint directory and no manifest behind", async () => {
  const sb = await makeTempSandbox();
  try {
    const okFile = path.join(sb.workspace, "ok.txt");
    const dirPath = path.join(sb.workspace, "a-directory");
    await fsp.writeFile(okFile, "ok\n", "utf8");
    await fsp.mkdir(dirPath, { recursive: true });

    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });

    await assert.rejects(
      () => store.createCheckpoint("turn-pin", [okFile, dirPath]),
      (err: unknown) => err instanceof CheckpointError && err.code === "E_BAD_REQUEST",
    );

    assert.deepEqual(await listDirOrEmpty(sb.checkpointsDir), [], "failed create must remove its checkpoint dir");
  } finally {
    await sb.cleanup();
  }
});

test("pinning: addFiles on a missing checkpoint reports E_NOT_FOUND and creates no directory", async () => {
  const sb = await makeTempSandbox();
  try {
    const store = new CheckpointStore({
      checkpointsDir: sb.checkpointsDir,
      allowedRoots: [sb.workspace],
    });
    const missingId = "cp_01aaaaaaaaaaaaaaaaaaaaaaaa";

    await assert.rejects(
      () => store.addFiles(missingId, []),
      (err: unknown) => err instanceof CheckpointError && err.code === "E_NOT_FOUND",
    );

    assert.equal((await listDirOrEmpty(sb.checkpointsDir)).includes(missingId), false);
  } finally {
    await sb.cleanup();
  }
});
