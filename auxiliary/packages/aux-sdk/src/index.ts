// Package @trellis/aux-sdk provides the TypeScript aux interfaces and core.v1 client.
// Specification references:
// - docs/spec/05-design.md section 2.1 (Transport and framing: Unix socket / Windows named pipe, JSON-RPC 2.0 LF-only)
// - docs/spec/05-design.md section 2.2 (core.v1 methods: hello, healthPing, ledgerAppend, ledgerRead, ledgerHead, ledgerVerify, policyDecide, policyStatus)
// - docs/spec/05-design.md section 5.1 & 5.2 (Shared error enum from schema/v1/errors.json, retry with same request_id)
// - docs/spec/05-design.md section 6.1 (Aux TypeScript interfaces and CoreClient)
// - docs/spec/03-architecture.md section 4.3 & 5.1 (Core API boundary)
// - docs/spec/01-prd.md stories E15-S05, E07-S01, E07-S02, E08-S01, E08-S04, E10-S01, E10-S03, E22-S03

export const SDK_VERSION = "0.0.0";

// The one atomic state-file write (temp + rename, retried on Windows EPERM/EACCES/EBUSY, in-place fallback).
export {
  atomicWriteFile,
  atomicWriteFileSync,
  atomicWriteJson,
  atomicWriteJsonSync,
  isTransientRenameError,
  renameWithRetry,
  renameWithRetrySync,
  TRANSIENT_RENAME_CODES,
} from "./atomic_file.ts";
export type { AtomicIo, AtomicJsonOptions, AtomicRetry, AtomicWriteOptions } from "./atomic_file.ts";

export {
  CoreClient,
  createCoreClient,
  DEFAULT_CLIENT_VERSION,
  isWindowsNamedPipePath,
} from "./client.ts";
export type {
  CallOptions,
  CallOptionsOrSignal,
  CoreClientOptions,
} from "./client.ts";

export {
  CoreError,
  ERROR_CODES,
  ERROR_SPECS,
  ErrorCodes,
  isValidErrorCode,
} from "./errors.ts";
export type {
  CoreErrorDetail,
  CoreErrorInit,
  ErrorCode,
  ErrorSpec,
  ProviderErrorClass,
} from "./errors.ts";

export {
  generateUuidV7,
  UuidV7Generator,
} from "./uuidv7.ts";

export { missionSessionId } from "./mission_session_id.ts"; // R205-A

export { isWindowsReservedName, windowsReservedNameMessage } from "./winname.ts";

export {
  createJsonRpcPeer,
  DEFAULT_MAX_LINE_BYTES,
  JsonRpcCodes,
  JsonRpcPeer,
} from "./jsonrpc.ts";
export type {
  JsonRpcAnyNotificationHandler,
  JsonRpcAnyRequestHandler,
  JsonRpcCallOptions,
  JsonRpcId,
  JsonRpcNotificationHandler,
  JsonRpcPeerOptions,
  JsonRpcRequestContext,
  JsonRpcRequestHandler,
} from "./jsonrpc.ts";

// Exported so memory, skills and tools import them by package name. A relative import into another package
// ("../../aux-sdk/src/...") works in the repo but breaks in the installed bundle (~/trellis-demo/check-linked-imports.sh).
export {
  failureFingerprint,
  FP_TEXT_MAX,
  hash12,
  inputsHash,
  normaliseErrorText,
  pageSig,
  skillHash,
} from "./fingerprint.ts";
export type { FailureKey } from "./fingerprint.ts";
// v1.1.0 R1: the fleet redaction pass (one module, card t_aa1a14ce K2), re-exported by @trellis/memory by package name.
// v1.2.0 N11: redactSecrets (compaction, handover and fallback reasons) too, so agent-runtime imports it by package name.
export { REDACTED, redactForFleet, redactSecrets, redactSensitiveText } from "./redact.ts";
export type { Redacted } from "./redact.ts";

// These live here (@trellis/skills re-exports them unchanged) so @trellis/tools can use them without a
// tools -> skills -> tools cycle.
export { parseYaml, splitFrontmatter, YamlError } from "./yaml.ts";
export type { SplitFile, YamlValue } from "./yaml.ts";
export {
  formatScanReport,
  INSTALL_POLICY,
  SCAN_RULES,
  scanPackage,
  scanText,
  shouldAllowInstall,
} from "./scan.ts";
export type {
  Finding,
  FindingCategory,
  PackageScanResult,
  ScanResult,
  Severity,
  TrustLevel,
  Verdict,
} from "./scan.ts";
export { isYamlMap, KHEIRA_KEYS, liftMetadata } from "./skill_meta.ts";
export type { FrontMatter } from "./skill_meta.ts";
export {
  DEFAULT_MAX_WARN_GROUPS,
  extractWarningKey,
  groupWarnings,
  isWarningLevel,
  maskWarningSample,
  WarnGroups,
  warningFingerprint,
} from "./warn_groups.ts";
export type { WarningGroup, WarningKey, WarningLevel } from "./warn_groups.ts";

export type {
  Caps,
  CapsuleRef,
  CompactionResult,
  CompactionTrigger,
  ContextCompiler,
  EventKind,
  EventRange,
  ExportFilter,
  GenerationInfo,
  HealthPingParams,
  HealthPingResult,
  HelloParams,
  HelloResult,
  HookEvent,
  Interceptor,
  JsonSchema,
  LedgerAppendEventInput,
  LedgerAppendParams,
  LedgerAppendReceipt,
  LedgerEvent,
  LedgerHeadParams,
  LedgerHeadResult,
  LedgerReadFilter,
  LedgerReadParams,
  LedgerReadResult,
  LedgerVerifyParams,
  LedgerVerifyResult,
  LlmRequestView,
  MemCtx,
  MemoryInput,
  MemoryItem,
  MemoryItemRef,
  MemoryProvider,
  Observer,
  PolicyContext,
  PolicyDecideParams,
  PolicyDecideResult,
  PolicyDecisionEffect,
  PolicyResource,
  PolicySource,
  PolicyStatusParams,
  PolicyStatusResult,
  RecallHit,
  RecallQuery,
  Scope,
  Sensitivity,
  SessionRef,
  SpawnSpec,
  ToolCtx,
  ToolSpec,
  TrellisEvent,
  TurnInput,
  VectorIndex,
} from "./types.ts";
