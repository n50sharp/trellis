import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CheckpointError } from "./errors.ts";
import { resolveInAllowedRoots } from "./paths.ts";
import { Checkpointer } from "./checkpointer.ts";
import { rollbackCheckpoint } from "./rollback.ts";

test("win32 path containment handles separators, case-insensitivity, and rejects unsafe Windows paths", () => {
  const roots = ["C:\\Agent\\Workspace"];

  assert.equal(
    resolveInAllowedRoots("C:\\Agent\\Workspace\\src\\main.ts", roots, { platform: "win32" }),
    "C:\\Agent\\Workspace\\src\\main.ts",
  );
  assert.equal(
    resolveInAllowedRoots("c:/agent/workspace/src/main.ts", roots, { platform: "win32" }),
    "c:\\agent\\workspace\\src\\main.ts",
  );
  assert.equal(
    resolveInAllowedRoots("sub\\file.txt", roots, { platform: "win32" }),
    "C:\\Agent\\Workspace\\sub\\file.txt",
  );

  const forbiddenCases = [
    "D:\\Agent\\Workspace\\a.txt",
    "C:\\Agent\\Workspace\\..\\Other\\a.txt",
    "\\\\server\\share\\file.txt",
    "\\\\?\\C:\\Agent\\Workspace\\file.txt",
    "C:relative.txt",
    "C:\\Agent\\Workspace\\file.txt:ads",
    "C:\\Agent\\Workspace\\CON",
    "C:\\Agent\\Workspace\\nul.txt",
  ];

  for (const bad of forbiddenCases) {
    assert.throws(
      () => resolveInAllowedRoots(bad, roots, { platform: "win32" }),
      (err: unknown) => err instanceof CheckpointError && err.code === "E_FORBIDDEN",
      `expected E_FORBIDDEN for ${bad}`,
    );
  }
});

test("mode capture and restore respects platform guard (no-op on Windows)", async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "trellis-cp-plat-"));
  try {
    const checkpointsDir = path.join(base, "checkpoints");
    const workspace = path.join(base, "workspace");
    await fsp.mkdir(workspace, { recursive: true });
    const file = path.join(workspace, "script.sh");
    await fsp.writeFile(file, "#!/bin/sh\necho hi\n", "utf8");

    if (process.platform === "win32") {
      const cp = new Checkpointer({
        checkpointsDir,
        allowedRoots: [workspace],
      });
      const r = await cp.beforeWrite({ turn_id: "turn-win", paths: [file] });
      const manifest = await cp.store.readManifest(r.checkpointId!);
      assert.equal(manifest.files[0]!.mode, null);
      await fsp.writeFile(file, "changed", "utf8");
      await rollbackCheckpoint(r.checkpointId!, {
        checkpointsDir,
        allowedRoots: [workspace],
      });
      assert.equal(await fsp.readFile(file, "utf8"), "#!/bin/sh\necho hi\n");
    } else {
      await fsp.chmod(file, 0o755);
      const cp = new Checkpointer({
        checkpointsDir,
        allowedRoots: [workspace],
      });
      const r = await cp.beforeWrite({ turn_id: "turn-posix", paths: [file] });
      const manifest = await cp.store.readManifest(r.checkpointId!);
      assert.equal(manifest.files[0]!.mode, 0o755);

      await fsp.writeFile(file, "changed", "utf8");
      await fsp.chmod(file, 0o600);
      await rollbackCheckpoint(r.checkpointId!, {
        checkpointsDir,
        allowedRoots: [workspace],
      });
      assert.equal(await fsp.readFile(file, "utf8"), "#!/bin/sh\necho hi\n");
      assert.equal((await fsp.stat(file)).mode & 0o7777, 0o755);

      // When manifest records mode: null (as produced on Windows), rollback is a no-op for file mode.
      const manifestPath = path.join(checkpointsDir, r.checkpointId!, "manifest.json");
      const m = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
      m.files[0].mode = null;
      await fsp.writeFile(manifestPath, JSON.stringify(m, null, 2) + "\n", "utf8");
      await fsp.chmod(file, 0o644);
      await rollbackCheckpoint(r.checkpointId!, {
        checkpointsDir,
        allowedRoots: [workspace],
      });
      assert.notEqual((await fsp.stat(file)).mode & 0o7777, 0o755);
    }
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
});
