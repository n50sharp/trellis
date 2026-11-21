// Per-turn checkpoint policy: at most one checkpoint per turn before the first write,
// idempotent within the turn, caps enforced, and `checkpoint` ledger event emitted on creation.
// Exports NO tool definitions and produces NO model-visible output.
// Specification references:
// - docs/spec/01-prd.md story E04-S05
// - specs/005-m1-agent-works-unattended/spec.md Scenario 5
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 8
// - schema/v1/events.json kind `checkpoint`

import {
  CheckpointError,
  CheckpointStore,
  DEFAULT_MAX_CHECKPOINTS,
  manifestTotalBytes,
  type CheckpointFileRecord,
  type CheckpointStoreOptions,
} from "./store.ts";

export { DEFAULT_MAX_CHECKPOINTS };

export interface CheckpointEventPayload {
  checkpoint_id: string;
  op: "created" | "restored";
  files: number;
  turn_id?: string;
  bytes?: number;
}

export interface CheckpointAppendEvent {
  kind: "checkpoint";
  turn_id?: string | null;
  sensitivity: "internal";
  payload: CheckpointEventPayload;
}

export type AppendCheckpointEventFn = (
  event: CheckpointAppendEvent,
) => Promise<unknown> | unknown;

export interface CheckpointerOptions extends Partial<CheckpointStoreOptions> {
  store?: CheckpointStore;
  /** Maximum checkpoints retained; oldest are pruned first (default 50). */
  maxCheckpoints?: number;
  /** Callback invoked when a checkpoint is created (or restored). */
  append?: AppendCheckpointEventFn;
}

export interface BeforeWriteInput {
  turn_id: string;
  paths: readonly string[];
}

export interface BeforeWriteResult {
  checkpointId: string | null;
  created: boolean;
  added: CheckpointFileRecord[];
  skippedLarge: string[];
  skippedCap: string[];
}

export class Checkpointer {
  readonly store: CheckpointStore;
  readonly maxCheckpoints: number;
  private readonly append?: AppendCheckpointEventFn;
  private readonly turnCheckpoints = new Map<string, string>();
  private readonly turnLocks = new Map<string, Promise<unknown>>();

  constructor(opts: CheckpointerOptions) {
    if (opts.store) {
      this.store = opts.store;
    } else {
      if (!opts.allowedRoots) {
        throw new CheckpointError("E_BAD_REQUEST", "allowedRoots or store is required");
      }
      this.store = new CheckpointStore({
        checkpointsDir: opts.checkpointsDir,
        agentHome: opts.agentHome,
        allowedRoots: opts.allowedRoots,
        maxFilesPerCheckpoint: opts.maxFilesPerCheckpoint,
        maxFileBytes: opts.maxFileBytes,
        platform: opts.platform,
        now: opts.now,
      });
    }
    this.maxCheckpoints = opts.maxCheckpoints ?? DEFAULT_MAX_CHECKPOINTS;
    if (this.maxCheckpoints < 1 || !Number.isInteger(this.maxCheckpoints)) {
      throw new CheckpointError("E_BAD_REQUEST", "maxCheckpoints must be a positive integer");
    }
    this.append = opts.append;
  }

  /**
   * Captures snapshots of `paths` before they are written during `turn_id`.
   * At most one checkpoint is created per turn; subsequent calls in the same turn
   * append only paths not yet captured. Idempotent for repeated paths.
   */
  beforeWrite(input: BeforeWriteInput): Promise<BeforeWriteResult> {
    if (!input || typeof input.turn_id !== "string" || input.turn_id.length === 0) {
      return Promise.reject(
        new CheckpointError("E_BAD_REQUEST", "beforeWrite requires a non-empty turn_id"),
      );
    }
    if (!Array.isArray(input.paths)) {
      return Promise.reject(
        new CheckpointError("E_BAD_REQUEST", "beforeWrite requires a paths array"),
      );
    }

    const prev = this.turnLocks.get(input.turn_id) ?? Promise.resolve();
    const next = prev.then(
      () => this.runBeforeWrite(input.turn_id, input.paths),
      () => this.runBeforeWrite(input.turn_id, input.paths),
    );
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.turnLocks.set(input.turn_id, settled);
    settled.finally(() => {
      if (this.turnLocks.get(input.turn_id) === settled) {
        this.turnLocks.delete(input.turn_id);
      }
    });
    return next;
  }

  private async runBeforeWrite(
    turnId: string,
    paths: readonly string[],
  ): Promise<BeforeWriteResult> {
    const existingId = await this.findTurnCheckpointId(turnId);

    if (paths.length === 0) {
      return {
        checkpointId: existingId ?? null,
        created: false,
        added: [],
        skippedLarge: [],
        skippedCap: [],
      };
    }

    if (existingId) {
      const { added, skippedCap } = await this.store.addFiles(existingId, paths);
      return {
        checkpointId: existingId,
        created: false,
        added,
        skippedLarge: added.filter((r) => r.skipped_large).map((r) => r.path),
        skippedCap,
      };
    }

    // First write of this turn: validate and capture up to maxFilesPerCheckpoint.
    const manifest = await this.store.createCheckpoint(turnId, paths);
    this.turnCheckpoints.set(turnId, manifest.id);

    const capturedKeys = new Set(manifest.files.map((f) => f.path));
    const skippedCapSet = new Set<string>();
    for (const p of paths) {
      const resolved = this.store.resolveAllowedPath(p);
      if (!capturedKeys.has(resolved)) {
        skippedCapSet.add(resolved);
      }
    }
    const skippedCap = [...skippedCapSet];

    await this.store.pruneOldest(this.maxCheckpoints);

    if (this.append) {
      await this.append({
        kind: "checkpoint",
        turn_id: turnId,
        sensitivity: "internal",
        payload: {
          checkpoint_id: manifest.id,
          op: "created",
          files: manifest.files.length,
          turn_id: turnId,
          bytes: manifestTotalBytes(manifest),
        },
      });
    }

    return {
      checkpointId: manifest.id,
      created: true,
      added: manifest.files,
      skippedLarge: manifest.files.filter((r) => r.skipped_large).map((r) => r.path),
      skippedCap,
    };
  }

  private async findTurnCheckpointId(turnId: string): Promise<string | undefined> {
    const cached = this.turnCheckpoints.get(turnId);
    if (cached) {
      try {
        await this.store.readManifest(cached);
        return cached;
      } catch (err) {
        if (err instanceof CheckpointError && err.code === "E_NOT_FOUND") {
          this.turnCheckpoints.delete(turnId);
        } else {
          throw err;
        }
      }
    }

    const manifests = await this.store.listManifests();
    const match = manifests.find((m) => m.turn_id === turnId);
    if (match) {
      this.turnCheckpoints.set(turnId, match.id);
      return match.id;
    }
    return undefined;
  }
}
