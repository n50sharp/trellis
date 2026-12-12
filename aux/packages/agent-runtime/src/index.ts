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
export { DEFAULT_AGENT_NAME, DEFAULT_RULES_TEXT, NEVER_FABRICATE_RULE, applyNamePrefix, isUneditedDefault, withBuiltInRules, ensureRulesFile, loadRules, readAgentName, renderRules, resolveRulesStateDir } from "./default_rules.ts";
export type { AgentRuntimeOptions } from "./loop.ts";

export { busCall, busTools, formatHits } from "./bus-tools.ts";
export type { BusCaller, BusToolDeps, RecallHitWire } from "./bus-tools.ts";
export { makeLaneSummarize } from "./lane.ts";
export type { LaneOptions } from "./lane.ts";
export { effectiveToolsets, PROFILE_DEFAULTS, resolveProfile } from "./profile.ts";
export type { LaneConfig, ResolvedProfile } from "./profile.ts";

export { REDACTED, redactSecrets } from "@trellis/aux-sdk";
export { isTrivialPrompt } from "./retrieval.ts";
export { buildProvenance, fenceToolContent, fenceUntrusted, isFenced, ProvenanceTable, UNTRUSTED_TOOLS } from "./untrusted.ts";
export type { ProvenanceEntry } from "./untrusted.ts";
export {
  brokerCoreFrom,
  capOutput,
  capProvenance,
  ESCALATE_DESCRIPTION,
  ESCALATION_OPS,
  ESCALATION_TOOLSET,
  escalationTools,
  formatTicket,
} from "./escalate.ts";
export type { BrokerCore, EscalateDeps, Ticket, TicketState } from "./escalate.ts";
export { checkpointedRegistry, FILE_MUTATING_TOOLS, sessionCheckpointer, withCheckpoint } from "./checkpoint-wiring.ts";
export type { BeforeWriteHook } from "./checkpoint-wiring.ts";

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

// R76 (v0.11.2) JEV fast decisions (docs/fast-decisions.md).
export {
  createFastDecider,
  createFastSettingsReader,
  DEFAULT_FAST_SETTINGS,
  FAST_DEFAULT_FLOOR,
  FAST_FLOORS,
  FAST_MIN_MARGIN,
  FAST_SETTINGS_FILE,
  FAST_SETTINGS_TTL_MS,
  FAST_TODAY_FILE,
  FAST_USD_PER_MTOK,
  readFastToday,
} from "./fast.ts";
export type {
  FastChooseInput,
  FastChoice,
  FastDecider,
  FastDeciderDeps,
  FastFallback,
  FastIds,
  FastMode,
  FastOption,
  FastProvider,
  FastSettings,
  FastSettingsReaderOptions,
  FastToday,
  FastUse,
  FastYesNo,
  FastYesNoInput,
} from "./fast.ts";
export { gateStrings, isSensitive, luhn, redact } from "./fast_privacy.ts";
export type { GateResult } from "./fast_privacy.ts";
