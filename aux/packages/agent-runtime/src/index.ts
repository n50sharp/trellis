// @trellis/agent-runtime: trellis-agent process runtime built on pi-agent-core and pi-ai.
// Spec: docs/spec/03-architecture.md section 5.2 A3, schema/v1/aux-api.json.

export const PACKAGE = "@trellis/agent-runtime";

export { connectBus, JsonRpcPeer } from "./bus.ts";
export type { NotificationHandler, RequestHandler } from "./bus.ts";

export {
  classifyProviderError,
  classifyThrownError,
  DEFAULT_RETRY_BACKOFFS_MS,
  MAX_PROVIDER_RETRIES,
  parseRetryAfterMs,
} from "./errors.ts";
export type { ClassifiedOutcome, ClassifyOptions } from "./errors.ts";

export { egressPath, makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";

export { AgentRuntime } from "./loop.ts";
export type { AgentRuntimeOptions } from "./loop.ts";

export { busCall, busTools, formatHits } from "./bus-tools.ts";
export type { BusCaller, BusToolDeps, RecallHitWire } from "./bus-tools.ts";
export { makeLaneSummarize } from "./lane.ts";
export type { LaneOptions } from "./lane.ts";
export { effectiveToolsets, PROFILE_DEFAULTS, resolveProfile } from "./profile.ts";
export type { LaneConfig, ResolvedProfile } from "./profile.ts";

export { REDACTED, redactSecrets } from "./redact.ts";
export { isTrivialPrompt } from "./retrieval.ts";
export { fenceToolContent, fenceUntrusted, isFenced, UNTRUSTED_TOOLS } from "./untrusted.ts";

export { addTurnUsage, computeCallUsage, emptyTurnUsage, estimateMessagesChars } from "./usage.ts";
export type { UsageEventPayload } from "./usage.ts";

export { resolveCatalogModel, toPiModel } from "./types.ts";
export type {
  AgentCaps,
  AgentProfile,
  BusEventNotification,
  BusHelloParams,
  BusHelloResult,
  CatalogModel,
  CatalogModelCost,
  ModelSetParams,
  SupportedApi,
  TurnCancelParams,
  TurnRunParams,
  TurnRunResult,
  TurnStopReason,
  TurnUsageSummary,
} from "./types.ts";
