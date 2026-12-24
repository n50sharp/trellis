// Checkpoint listing (newest first) and atomic per-file rollback.
// Never invokes git or touches .git; uses node:fs and node:path only.
// Specification references:
// - docs/spec/01-prd.md story E04-S05 (rollback restores files, does not touch git)
// - specs/005-m1-agent-works-unattended/spec.md Scenario 5
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 8
// - schema/v1/events.json kind `checkpoint` (op: "restored")

import { randomBytes } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type { AppendCheckpointEventFn } from "./checkpointer.ts";
import type { Platform } from "./paths.ts";
import {
  CheckpointError,
  CheckpointStore,
  manifestTotalBytes,
  type CheckpointFileRecord,
  type CheckpointStoreOptions,
} from "./store.ts";

export interface RollbackOptions extends Partial<CheckpointStoreOptions> {
  store?: CheckpointStore;
  append?: AppendCheckpointEventFn;
}

export interface CheckpointSummary {
  id: string;
  turn_id: string;
  created: string;
  fileCount: number;
  bytes: number;
  files: CheckpointFileRecord[];
}

export interface RollbackResult {
  checkpointId: string;
  turnId: string;
  restored: string[];
  deleted: string[];
  skipped: string[];
  bytes: number;
}

function resolveStore(opts: RollbackOptions): CheckpointStore {
  if (opts.store) return opts.store;
  if (!opts.allowedRoots) {
    throw new CheckpointError("E_BAD_REQUEST", "allowedRoots or store is required");
  }
  return new CheckpointStore({
    checkpointsDir: opts.checkpointsDir,
    agentHome: opts.agentHome,
    allowedRoots: opts.allowedRoots,
    maxFilesPerCheckpoint: opts.maxFilesPerCheckpoint,
    maxFileBytes: opts.maxFileBytes,
    platform: opts.platform,
    now: opts.now,
  });
}

async function atomicRestoreFile(
  targetPath: string,
  data: Buffer,
  mode: number | null,
  platform: Platform,
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(targetPath)}.trellis-tmp-${randomBytes(6).toString("hex")}`);
  try {
    await fsp.writeFile(tmp, data);
    // Mode restore is a no-op on Windows.
    if (platform !== "win32" && typeof mode === "number") {
      await fsp.chmod(tmp, mode);
    }
    await fsp.rename(tmp, targetPath);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function unlinkIfExists(targetPath: string): Promise<boolean> {
  try {
    await fsp.unlink(targetPath);
    return true;
  } catch (err: any) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

export async function listCheckpoints(opts: RollbackOptions): Promise<CheckpointSummary[]> {
  const store = resolveStore(opts);
  const manifests = await store.listManifests();
  return manifests.map((m) => ({
    id: m.id,
    turn_id: m.turn_id,
    created: m.created,
    fileCount: m.files.length,
    bytes: manifestTotalBytes(m),
    files: m.files,
  }));
}

export async function rollbackCheckpoint(
  id: string,
  opts: RollbackOptions,
): Promise<RollbackResult> {
  const store = resolveStore(opts);
  const manifest = await store.readManifest(id);

  // Validate all target paths and pre-read stored snapshots before mutating any workspace files.
  const plan: Array<{
    record: CheckpointFileRecord;
    targetPath: string;
    data?: Buffer;
  }> = [];

  for (const record of manifest.files) {
    const targetPath = store.resolveAllowedPath(record.path);
    if (record.skipped_large) {
      plan.push({ record, targetPath });
      continue;
    }
    if (record.existed) {
      const data = await store.readStoredFile(id, record);
      plan.push({ record, targetPath, data });
    } else {
      plan.push({ record, targetPath });
    }
  }

  const restored: string[] = [];
  const deleted: string[] = [];
  const skipped: string[] = [];
  let restoredBytes = 0;

  for (const item of plan) {
    if (item.record.skipped_large) {
      skipped.push(item.targetPath);
      continue;
    }
    if (item.record.existed) {
      await atomicRestoreFile(
        item.targetPath,
        item.data!,
        item.record.mode,
        store.platform,
      );
      restored.push(item.targetPath);
      restoredBytes += item.data!.length;
    } else {
      await unlinkIfExists(item.targetPath);
      deleted.push(item.targetPath);
    }
  }

  if (opts.append) {
    await opts.append({
      kind: "checkpoint",
      turn_id: manifest.turn_id,
      sensitivity: "internal",
      payload: {
        checkpoint_id: manifest.id,
        op: "restored",
        files: manifest.files.length,
        ...(manifest.turn_id ? { turn_id: manifest.turn_id } : {}),
        bytes: restoredBytes,
      },
    });
  }

  return {
    checkpointId: manifest.id,
    turnId: manifest.turn_id,
    restored,
    deleted,
    skipped,
    bytes: restoredBytes,
  };
}

export class CheckpointRollback {
  private readonly opts: RollbackOptions;

  constructor(opts: RollbackOptions) {
    this.opts = opts;
  }

  list(): Promise<CheckpointSummary[]> {
    return listCheckpoints(this.opts);
  }

  rollback(id: string): Promise<RollbackResult> {
    return rollbackCheckpoint(id, this.opts);
  }
}
