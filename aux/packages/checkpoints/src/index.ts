// @trellis/checkpoints: per-turn pre-write file snapshots, caps, listing, and atomic rollback.
// Specification references:
// - docs/spec/01-prd.md story E04-S05 (automatic per-turn checkpoint before first write, invisible to model; rollback without touching git)
// - specs/005-m1-agent-works-unattended/spec.md Scenario 5
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 8
// - schema/v1/events.json kind `checkpoint`

export const PACKAGE = "@trellis/checkpoints";

export { CheckpointError, type CheckpointErrorCode } from "./errors.ts";
export { generateCheckpointId, isValidCheckpointId } from "./ulid.ts";
export {
  isInsideRoot,
  resolveInAllowedRoots,
  type Platform,
  type ResolveAllowedOptions,
} from "./paths.ts";
export {
  CheckpointStore,
  DEFAULT_MAX_CHECKPOINTS,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES_PER_CHECKPOINT,
  manifestTotalBytes,
  type AddFilesResult,
  type CheckpointFileRecord,
  type CheckpointManifest,
  type CheckpointStoreOptions,
} from "./store.ts";
export {
  Checkpointer,
  type AppendCheckpointEventFn,
  type BeforeWriteInput,
  type BeforeWriteResult,
  type CheckpointAppendEvent,
  type CheckpointEventPayload,
  type CheckpointerOptions,
} from "./checkpointer.ts";
export {
  CheckpointRollback,
  listCheckpoints,
  rollbackCheckpoint,
  type CheckpointSummary,
  type RollbackOptions,
  type RollbackResult,
} from "./rollback.ts";
