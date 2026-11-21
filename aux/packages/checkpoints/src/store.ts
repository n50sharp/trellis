// Checkpoint disk store (<agentHome>/checkpoints/<cp_id>/manifest.json + files/).
// Specification references:
// - docs/spec/01-prd.md story E04-S05 (per-turn file checkpoint before first write, rollback)
// - specs/005-m1-agent-works-unattended/spec.md Scenario 5
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 8 ($HOME/checkpoints/<id>/)

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { CheckpointError } from "./errors.ts";
import { nativePlatform, pathKey, resolveInAllowedRoots, type Platform } from "./paths.ts";
import { generateCheckpointId, isValidCheckpointId } from "./ulid.ts";

export { CheckpointError, type CheckpointErrorCode } from "./errors.ts";
export { generateCheckpointId, isValidCheckpointId } from "./ulid.ts";

export const DEFAULT_MAX_FILES_PER_CHECKPOINT = 200;
export const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const DEFAULT_MAX_CHECKPOINTS = 50;

export interface CheckpointFileRecord {
  path: string;
  existed: boolean;
  mode: number | null;
  size: number;
  sha256: string | null;
  stored: string | null;
  skipped_large?: boolean;
}

export interface CheckpointManifest {
  id: string;
  turn_id: string;
  created: string;
  files: CheckpointFileRecord[];
}

export interface CheckpointStoreOptions {
  /** Path to `<agentHome>/checkpoints/`. Required unless `agentHome` is given. */
  checkpointsDir?: string;
  /** Agent home directory; defaults `checkpointsDir` to `path.join(agentHome, "checkpoints")`. */
  agentHome?: string;
  /** Allowed root directories (normally `[workspace]`). Paths outside throw E_FORBIDDEN. */
  allowedRoots: readonly string[];
  /** Maximum files captured per checkpoint (default 200). */
  maxFilesPerCheckpoint?: number;
  /** Maximum file size in bytes to copy (default 5 MiB). Larger files are marked skipped_large. */
  maxFileBytes?: number;
  /** Platform override for path handling tests. */
  platform?: Platform;
  /** Clock override for deterministic tests. */
  now?: () => number;
}

export interface AddFilesResult {
  manifest: CheckpointManifest;
  added: CheckpointFileRecord[];
  skippedCap: string[];
  bytesAdded: number;
}

async function atomicWriteFile(absPath: string, data: string | Buffer): Promise<void> {
  const dir = path.dirname(absPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(absPath)}.tmp-${randomBytes(6).toString("hex")}`);
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, absPath);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function manifestTotalBytes(manifest: CheckpointManifest): number {
  let total = 0;
  for (const f of manifest.files) {
    if (f.existed && !f.skipped_large && f.stored) {
      total += f.size;
    }
  }
  return total;
}

export class CheckpointStore {
  readonly checkpointsDir: string;
  readonly allowedRoots: readonly string[];
  readonly maxFilesPerCheckpoint: number;
  readonly maxFileBytes: number;
  readonly platform: Platform;
  private readonly now: () => number;

  constructor(opts: CheckpointStoreOptions) {
    const dir =
      opts.checkpointsDir ??
      (opts.agentHome ? path.join(opts.agentHome, "checkpoints") : undefined);
    if (!dir) {
      throw new CheckpointError("E_BAD_REQUEST", "checkpointsDir or agentHome is required");
    }
    this.checkpointsDir = path.resolve(dir);
    this.allowedRoots = [...opts.allowedRoots];
    this.maxFilesPerCheckpoint = opts.maxFilesPerCheckpoint ?? DEFAULT_MAX_FILES_PER_CHECKPOINT;
    this.maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.platform = opts.platform ?? nativePlatform();
    this.now = opts.now ?? (() => Date.now());
    if (this.maxFilesPerCheckpoint < 1 || !Number.isInteger(this.maxFilesPerCheckpoint)) {
      throw new CheckpointError("E_BAD_REQUEST", "maxFilesPerCheckpoint must be a positive integer");
    }
    if (this.maxFileBytes < 0 || !Number.isFinite(this.maxFileBytes)) {
      throw new CheckpointError("E_BAD_REQUEST", "maxFileBytes must be non-negative");
    }
  }

  checkpointDir(id: string): string {
    if (!isValidCheckpointId(id)) {
      throw new CheckpointError("E_FORBIDDEN", `invalid checkpoint id: ${id}`);
    }
    return path.join(this.checkpointsDir, id);
  }

  resolveAllowedPath(targetPath: string): string {
    return resolveInAllowedRoots(targetPath, this.allowedRoots, { platform: this.platform });
  }

  /**
   * Creates a new checkpoint directory, captures the given file paths, and persists manifest.json.
   */
  async createCheckpoint(turnId: string, paths: readonly string[]): Promise<CheckpointManifest> {
    if (typeof turnId !== "string" || turnId.length === 0) {
      throw new CheckpointError("E_BAD_REQUEST", "turn_id must be a non-empty string");
    }
    const resolved = this.resolveAndDedupePaths(paths);
    const nowMs = this.now();
    const id = generateCheckpointId(nowMs);
    const cpDir = this.checkpointDir(id);
    const manifest: CheckpointManifest = {
      id,
      turn_id: turnId,
      created: new Date(nowMs).toISOString(),
      files: [],
    };
    await fsp.mkdir(cpDir, { recursive: true });
    try {
      await this.captureIntoManifest(cpDir, manifest, resolved);
      await atomicWriteFile(path.join(cpDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
      return manifest;
    } catch (err) {
      await fsp.rm(cpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  /**
   * Appends files not yet captured into an existing checkpoint.
   */
  async addFiles(id: string, paths: readonly string[]): Promise<AddFilesResult> {
    const manifest = await this.readManifest(id);
    const cpDir = this.checkpointDir(id);
    const resolved = this.resolveAndDedupePaths(paths);
    const { added, skippedCap, bytesAdded } = await this.captureIntoManifest(cpDir, manifest, resolved);
    if (added.length > 0) {
      await atomicWriteFile(path.join(cpDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    }
    return { manifest, added, skippedCap, bytesAdded };
  }

  async readManifest(id: string): Promise<CheckpointManifest> {
    const cpDir = this.checkpointDir(id);
    const manifestPath = path.join(cpDir, "manifest.json");
    let raw: string;
    try {
      raw = await fsp.readFile(manifestPath, "utf8");
    } catch (err: any) {
      if (err?.code === "ENOENT") {
        throw new CheckpointError("E_NOT_FOUND", `checkpoint not found: ${id}`);
      }
      throw err;
    }
    let parsed: CheckpointManifest;
    try {
      parsed = JSON.parse(raw) as CheckpointManifest;
    } catch (err) {
      throw new CheckpointError("E_INTERNAL", `corrupt manifest for checkpoint ${id}`, { cause: err });
    }
    if (!parsed || parsed.id !== id || !Array.isArray(parsed.files)) {
      throw new CheckpointError("E_INTERNAL", `invalid manifest structure for checkpoint ${id}`);
    }
    return parsed;
  }

  async listManifests(): Promise<CheckpointManifest[]> {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(this.checkpointsDir, { withFileTypes: true });
    } catch (err: any) {
      if (err?.code === "ENOENT") return [];
      throw err;
    }
    const manifests: CheckpointManifest[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!isValidCheckpointId(entry.name)) continue;
      try {
        manifests.push(await this.readManifest(entry.name));
      } catch (err) {
        if (err instanceof CheckpointError && err.code === "E_NOT_FOUND") continue;
        throw err;
      }
    }
    // Newest first: created descending, then id descending for deterministic tie-breaking.
    manifests.sort((a, b) => {
      if (a.created !== b.created) return a.created > b.created ? -1 : 1;
      if (a.id !== b.id) return a.id > b.id ? -1 : 1;
      return 0;
    });
    return manifests;
  }

  async deleteCheckpoint(id: string): Promise<void> {
    const cpDir = this.checkpointDir(id);
    await fsp.rm(cpDir, { recursive: true, force: true });
  }

  async pruneOldest(maxKeep: number): Promise<string[]> {
    if (maxKeep < 0 || !Number.isInteger(maxKeep)) {
      throw new CheckpointError("E_BAD_REQUEST", "maxKeep must be a non-negative integer");
    }
    const manifests = await this.listManifests();
    if (manifests.length <= maxKeep) return [];
    // manifests is newest-first; tail entries are oldest.
    const toDelete = manifests.slice(maxKeep);
    const pruned: string[] = [];
    for (const m of toDelete) {
      await this.deleteCheckpoint(m.id);
      pruned.push(m.id);
    }
    return pruned;
  }

  async readStoredFile(id: string, record: CheckpointFileRecord): Promise<Buffer> {
    if (!record.stored) {
      throw new CheckpointError("E_BAD_REQUEST", `no stored blob for ${record.path}`, { path: record.path });
    }
    const cpDir = this.checkpointDir(id);
    const storedAbs = path.resolve(cpDir, record.stored);
    const rel = path.relative(cpDir, storedAbs);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new CheckpointError("E_FORBIDDEN", `invalid stored path: ${record.stored}`, { path: record.stored });
    }
    let buf: Buffer;
    try {
      buf = await fsp.readFile(storedAbs);
    } catch (err: any) {
      if (err?.code === "ENOENT") {
        throw new CheckpointError("E_NOT_FOUND", `stored snapshot missing for ${record.path}`, { path: record.path });
      }
      throw err;
    }
    if (record.sha256) {
      const actual = createHash("sha256").update(buf).digest("hex");
      if (actual !== record.sha256) {
        throw new CheckpointError("E_CONFLICT", `checksum mismatch for ${record.path}`, { path: record.path });
      }
    }
    return buf;
  }

  private resolveAndDedupePaths(paths: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of paths) {
      const canonical = this.resolveAllowedPath(p);
      const key = pathKey(canonical, this.platform);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(canonical);
      }
    }
    return out;
  }

  private async captureIntoManifest(
    cpDir: string,
    manifest: CheckpointManifest,
    resolvedPaths: readonly string[],
  ): Promise<{ added: CheckpointFileRecord[]; skippedCap: string[]; bytesAdded: number }> {
    const existingKeys = new Set<string>(
      manifest.files.map((f) => pathKey(f.path, this.platform)),
    );
    const added: CheckpointFileRecord[] = [];
    const skippedCap: string[] = [];
    let bytesAdded = 0;

    for (const filePath of resolvedPaths) {
      const key = pathKey(filePath, this.platform);
      if (existingKeys.has(key)) continue;
      if (manifest.files.length >= this.maxFilesPerCheckpoint) {
        skippedCap.push(filePath);
        continue;
      }

      const record = await this.snapshotOneFile(cpDir, manifest.files.length, filePath);
      manifest.files.push(record);
      existingKeys.add(key);
      added.push(record);
      if (record.existed && !record.skipped_large && record.stored) {
        bytesAdded += record.size;
      }
    }

    return { added, skippedCap, bytesAdded };
  }

  private async snapshotOneFile(
    cpDir: string,
    index: number,
    canonicalPath: string,
  ): Promise<CheckpointFileRecord> {
    let st: fs.Stats;
    try {
      st = await fsp.lstat(canonicalPath);
    } catch (err: any) {
      if (err?.code === "ENOENT") {
        return {
          path: canonicalPath,
          existed: false,
          mode: null,
          size: 0,
          sha256: null,
          stored: null,
        };
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      // Re-resolve and verify still inside allowedRoots (defense against race after initial check).
      const targetReal = this.resolveAllowedPath(canonicalPath);
      st = await fsp.lstat(targetReal);
    }

    if (st.isDirectory()) {
      throw new CheckpointError("E_BAD_REQUEST", `cannot checkpoint directory: ${canonicalPath}`, {
        path: canonicalPath,
      });
    }

    const mode = this.platform === "win32" ? null : st.mode & 0o7777;

    if (st.size > this.maxFileBytes) {
      return {
        path: canonicalPath,
        existed: true,
        mode,
        size: st.size,
        sha256: null,
        stored: null,
        skipped_large: true,
      };
    }

    const data = await fsp.readFile(canonicalPath);
    const sha256 = createHash("sha256").update(data).digest("hex");
    const relStored = `files/${String(index).padStart(4, "0")}`;
    const storedAbs = path.join(cpDir, relStored);
    await fsp.mkdir(path.dirname(storedAbs), { recursive: true });
    await fsp.writeFile(storedAbs, data);

    return {
      path: canonicalPath,
      existed: true,
      mode,
      size: data.length,
      sha256,
      stored: relStored,
    };
  }
}
