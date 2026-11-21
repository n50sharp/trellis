// @trellis/context: context compiler with a stable prefix, deterministic prune, summary capsules with fallback,
// handover capsules. Spec: docs/spec/03-architecture.md A4 and ADR-005; docs/spec/05-design.md 3.3 (compaction,
// capsule_created), 3.4 (capsules), 6.1 (ContextCompiler), 8 (context.toml); docs/spec/research/
// 13-memory-context-selfmod.md section 2; stories E08-S02, E08-S03, E08-S05, E19-S04 (compaction input), E02-S02.
// Library only: everything from outside (summarize, append, redact, putBlob, token counter) is passed in.
export const PACKAGE = "@trellis/context";

export * from "./types.ts";
export { ContextCompiler, CONTEXT_DEFAULTS, budgetFor, liveTokens, makePrefix, serializePrefix, systemText } from "./view.ts";
export type { CompilerOptions, ContextState, PrefixSnapshot, ResolvedConfig } from "./view.ts";
export { HEAD_TOKENS, TAIL_TOKENS, blobMarker, digestOldToolResults, ledgerMarker, oneLineDigest, pruneToolResultText } from "./prune.ts";
export type { PruneOptions, PruneResult } from "./prune.ts";
export { EPOCH_IDLE_MS, SESSION_IDLE_MS, chooseCut, compact, decide } from "./compact.ts";
export type { CompactAction, CompactDeps, CompactionPayload, CompactionResult, Decision } from "./compact.ts";
export { CHILD_LEVEL, LEVEL_TOKENS, handover, startView } from "./handover.ts";
export type { HandoverDeps, HandoverLevel, HandoverResult, StartViewOptions } from "./handover.ts";
export {
  SummaryTimeout,
  capsuleMessageText,
  extractConstraints,
  extractIdentifiers,
  fitSections,
  parseModelSections,
  renderCapsuleText,
} from "./capsule.ts";
export * from "./prompts.ts";
export { canonicalJson, estimateTokens, sha256Hex } from "./tokens.ts";
