// Core API (core.v1) method contracts and Aux SDK interfaces.
// Specification references:
// - docs/spec/05-design.md section 2.2 (Core API core.v1 methods)
// - docs/spec/05-design.md section 3.1 & 3.2 (Ledger events and kinds)
// - docs/spec/05-design.md section 6.1 (Aux TypeScript interfaces in @trellis/aux-sdk)

import type { CoreClient } from "./client.ts";

export type Sensitivity = "public" | "internal" | "secret";

export type EventKind =
  | "user_msg"
  | "assistant_msg"
  | "tool_call"
  | "tool_result"
  | "steer"
  | "follow_up"
  | "model_change"
  | "usage"
  | "compaction"
  | "capsule_created"
  | "memory_write"
  | "skill_write"
  | "policy_decision"
  | "escalation"
  | "grant_used"
  | "approval_requested"
  | "approval_decided"
  | "approval_expired"
  | "join"
  | "revoke"
  | "scope_change"
  | "key_rotated"
  | "policy_published"
  | "policy_applied"
  | "update_offered"
  | "update_result"
  | "backup_run"
  | "restore_done"
  | "terminal_requested"
  | "terminal_decided"
  | "terminal_result"
  | "change_proposed"
  | "change_decided"
  | "mission_capability_gap"
  | "mission_change"
  | "mission_mode_set"
  | "mission_recommendation"
  | "mission_recommendation_done"
  | "pane_observed"
  | "memory_proposed"
  | "memory_decided"
  | "gate_report"
  | "release_stage"
  | "rollback"
  | "task_assigned"
  | "task_claimed"
  | "task_progress"
  | "task_result"
  | "task_blocked"
  | "cron_job"
  | "cron_run"
  | "hook_rule"
  | "rule_fired"
  | "pane_action"
  | "pane_opened"
  | "pane_closed"
  | "pane_reel"
  | "blob_expired"
  | "lease_change"
  | "degraded"
  | "recovered"
  | "stop_set"
  | "stop_cleared"
  | "guard_notice"
  | "tombstone"
  | "config_change"
  | "turn_outcome"
  | "bg_job"
  | "bg_job_run"
  | "skill_run"
  | "skill_health_review"
  | "skill_hold_lifted"
  | (string & {});

// --- The outcome record of one agent turn ---

/** How a turn ended, from its TurnStopReason (agent-runtime/src/outcome.ts resultOf). */
export type TurnOutcomeResult = "done" | "failed" | "stopped" | "capped" | "asked";

/** What the owner's next message said about the turn (set late, by an `update: true` record). */
export type OwnerSignal = "none" | "correction" | "thanks";

/** Payload of ledger kind `turn_outcome` (schema/v1/events.json). Appended after turn_end, never awaited by the reply. */
export interface TurnOutcomePayload {
  turn_id: string;
  session_id: string;
  agent_id: string;
  mission_id?: string;
  task_id?: string;
  /** The owner text head, masked (aux-sdk redact), at most 300 characters. */
  goal: string;
  result: TurnOutcomeResult;
  /** Tool calls made in the turn. */
  steps: number;
  tools_failed: number;
  /** Sums of the turn's `usage` events (every lane appended with this turn_id). */
  tokens_in: number;
  tokens_out: number;
  cache_read: number;
  cache_write: number;
  cost_usd: number;
  /** cache_read / (tokens_in + cache_read); 0 when the turn used no tokens. */
  cache_hit: number;
  /** What auto-recall injected into the turn. */
  recall_ids: string[];
  /** Skills really used: `/skill` and skill_view calls that worked; a skill only offered in the index is not counted. */
  skills_used: string[];
  owner_signal: OwnerSignal;
  /** Why the post-turn review should run (review.ts reviewReason); unset for a trivial, background or silent scheduled turn. */
  review?: string;
  ms: number;
  /** A later record for the same turn_id carrying the late owner_signal. */
  update?: boolean;
}

// --- The background job queue ---

/** Job kinds of the background agent (design 6.2). */
export type BgJobKind =
  | "review"
  | "outcome_signal"
  | "curator"
  | "handover"
  | "skill_health"
  | "health_rollback"
  | "health_sweep"
  | "failure_notes"
  | "usage_fold"
  | "migrate_profile"
  | "migrate_skill_format"
  | "owner_change";

/** Payload of ledger kind `bg_job`: only for a job no other record implies (owner_change). */
export interface BgJobPayload {
  job_id: string;
  kind: BgJobKind | (string & {});
  for_agent?: string;
  ref: string;
  /** ISO time before which the job is not handed out. */
  not_before?: string;
  /** A newer job with the same key replaces a waiting one. */
  dedupe_key: string;
}

export type BgJobRunStatus = "started" | "stopped" | "done" | "failed" | "gave_up" | "skipped";

/** Payload of ledger kind `bg_job_run`: one try of a background job (agent_id = "background"). */
export interface BgJobRunPayload {
  job_id: string;
  kind?: BgJobKind | (string & {});
  for_agent?: string;
  status: BgJobRunStatus;
  /** 1 for the first try; a stopped try does not count. */
  attempt: number;
  ms?: number;
  model_calls?: number;
  cost_usd?: number;
  /** What the job changed, one plain line each ("saved fact item:3f2a"). */
  changes?: string[];
  /** Masked (aux-sdk redact), at most 300 characters. */
  error?: string;
}

// --- Skill run record and skill health ---

/** "fast_route" is legacy: the quick route (JEV) was removed in v1.3.2, but ledgers on disk still hold runs written with it, so it stays readable. Nothing writes it any more. */
export type SkillRunVia = "agent" | "owner" | "test" | "checkup" | "mission" | "fast_route" | "share_test" | "turn";
/** needs_agent counts as failed; needs_input, untested and already_past count as neither good nor bad; held = refused. */
export type SkillRunResult = "worked" | "failed" | "needs_input" | "needs_agent" | "untested" | "already_past" | "held";

/** Payload of ledger kind `skill_run`: one run of a skill. Written after the run, never awaited by its result. */
export interface SkillRunPayload {
  run_id: string;
  /** ISO time of the run; the event ts when absent. */
  at?: string;
  skill: string;
  skill_kind?: "learned" | "text";
  steps_version?: number;
  /** aux-sdk fingerprint.ts skillHash: 12 hex, status lines and the JSON test field left out. */
  skill_hash?: string;
  via?: SkillRunVia;
  result: SkillRunResult;
  failed_step?: { index: number; text?: string };
  error_code?: string;
  /** Masked (aux-sdk redact), at most 300 characters. */
  error_text?: string;
  /** 12 hex over the sorted role+name list of the page (a good run: its end page). */
  page_sig?: string;
  /** The failed step's target is not on the page. */
  missing_target?: boolean;
  app?: { name?: string; origin?: string; mcp_server?: string };
  /** Only when known, never guessed. */
  app_version?: string;
  kheira_version?: string;
  machine?: string;
  agent_id?: string;
  turn_id?: string;
  model?: string;
  mission_id?: string;
  task_id?: string;
  /** 12 hex over sorted input names and values; the values are never stored. */
  inputs_hash?: string;
  ms?: number;
  /** aux-sdk fingerprint.ts failureFingerprint; empty for a good run. */
  fp?: string;
}

export type SkillHealthAction = "repair" | "rollback" | "relearn" | "retire" | "wait" | "needs_attention";

/** Payload of ledger kind `skill_health_review`: the background review of one first bad run. */
export interface SkillHealthReviewPayload {
  skill: string;
  first_bad_run: string;
  /** Plain words, at most 200 characters. */
  cause: string;
  action: SkillHealthAction;
  why?: string;
  by: "rules" | "model";
}

export type SkillHoldLiftReason = "owner_try_again" | "expired" | "skill_changed" | "test_worked" | "app_changed";

/** Payload of ledger kind `skill_hold_lifted`: a same-failure hold lifted for a reason the runs do not show. */
export interface SkillHoldLiftedPayload {
  skill: string;
  fp?: string;
  reason: SkillHoldLiftReason;
  by?: string;
}

// --- Section 2.2: core.hello ---

export interface HelloParams {
  client_version?: string;
  clientVersion?: string;
  api?: string[];
  signal?: AbortSignal;
}

export interface HelloResult {
  core_version: string;
  api_versions: string[];
  node_id: string;
  role: string;
  principal: string;
}

// --- Section 2.2: health.ping ---

export interface HealthPingParams {
  loop_seq: number;
  status: string;
  signal?: AbortSignal;
}

export interface HealthPingResult {
  ok: boolean;
}

// --- Section 2.2: ledger.append ---

export interface LedgerAppendEventInput {
  kind: EventKind;
  session_id?: string | null;
  turn_id?: string | null;
  agent_id?: string | null;
  payload?: unknown;
  blob_ref?: string | null;
  payload_hash?: string;
  sensitivity: Sensitivity;
}

export interface LedgerAppendParams {
  events: ReadonlyArray<LedgerAppendEventInput>;
  signal?: AbortSignal;
}

export interface LedgerAppendReceipt {
  event_id: string;
  seq: number;
  hash: string;
  ts?: string;
  prev_hash?: string;
}

// --- Section 2.2: ledger.read ---

export interface LedgerReadFilter {
  kinds?: ReadonlyArray<string>;
  session_id?: string;
  agent_id?: string;
  /** Events replicated from that node (a minion's fleet id), by its own seq. */
  node_id?: string;
  /** Every replicated (imported) event in arrival order; from_seq applies to import_seq. */
  imported?: boolean;
}

export interface LedgerReadParams {
  from_seq?: number;
  limit?: number;
  filter?: LedgerReadFilter;
  signal?: AbortSignal;
}

export interface LedgerEvent {
  seq: number;
  event_id: string;
  node_id: string;
  ts: string;
  agent_id?: string | null;
  session_id?: string | null;
  turn_id?: string | null;
  kind: EventKind;
  principal: string;
  sensitivity: Sensitivity;
  key_id?: string | null;
  payload?: unknown;
  payload_ct?: unknown;
  blob_ref?: string | null;
  payload_hash: string;
  prev_hash: string;
  hash: string;
  imported?: number;
  /** Arrival order of an imported event (filter.imported). */
  import_seq?: number;
}

export interface LedgerReadResult {
  events: LedgerEvent[];
}

// --- Section 2.2: ledger.head ---

export interface LedgerHeadParams {
  signal?: AbortSignal;
}

export interface LedgerHeadResult {
  seq: number;
  hash: string;
}

// --- Section 2.2: ledger.verify ---

export interface LedgerVerifyParams {
  from_seq?: number;
  signal?: AbortSignal;
}

export interface LedgerVerifyResult {
  ok: boolean;
  first_bad_seq?: number;
}

// --- Section 2.2: policy.decide ---

export interface PolicyResource {
  type?: string;
  id?: string;
  path?: string;
  host?: string;
  attrs?: Record<string, string>;
}

export interface PolicyContext {
  risk?: number;
  workspace_root?: string;
  [key: string]: unknown;
}

export interface PolicyDecideParams {
  principal: string | { type?: string; kind?: string; id?: string };
  action: string;
  resource: PolicyResource;
  context?: PolicyContext;
  signal?: AbortSignal;
}

export type PolicyDecisionEffect = "permit" | "forbid" | "ask";

export interface PolicyDecideResult {
  decision: PolicyDecisionEffect;
  policy_ids: string[];
  bundle_version: string;
  reasons?: string[];
  errors?: string[];
}

// --- Section 2.2: policy.status ---

export interface PolicyStatusParams {
  signal?: AbortSignal;
}

export type PolicySource = "fleet" | "none";

export interface PolicyStatusResult {
  bundle_version: string;
  bundle_hash: string;
  source: PolicySource;
  overrides: unknown;
}

// --- Section 6.1: Aux TypeScript interfaces (@trellis/aux-sdk/v1) ---

export type JsonSchema = Record<string, unknown>;
export type Scope = "node" | "project" | "fleet";

export interface TrellisEvent {
  type: string;
  [key: string]: unknown;
}

export interface ToolSpec<A = unknown, R = unknown> {
  name: string;
  description: string;
  params: JsonSchema;
  toolset: string;
  exposure: "direct" | "deferred" | "hidden";
  executionMode?: "parallel" | "sequential";
  replay: "safe" | "unsafe";
  resultCapTokens?: number;
  timeoutMs?: number;
  annotations?: { readOnly?: boolean; destructive?: boolean };
  available(ctx: ToolCtx): Promise<boolean>;
  run(args: A, ctx: ToolCtx, signal: AbortSignal): Promise<R>;
}

export interface ToolCtx {
  agentId: string;
  sessionId: string;
  turnId: string;
  toolCallId: string;
  workspace: string;
  core: CoreClient;
  emit(e: TrellisEvent): void;
}

export interface MemoryInput {
  scope: Scope;
  project?: string;
  sensitivity: Sensitivity;
  text: string;
  confidence?: number;
  importance?: number;
  validFrom?: string;
  validTo?: string;
  supersedes?: string;
  sourceEventIds: string[];
}

export interface MemoryItemRef {
  itemId: string;
}

export interface MemoryItem extends MemoryInput {
  itemId: string;
  agentId?: string;
  fleetVersion?: number;
}

export interface RecallQuery {
  text: string;
  scopes: Scope[];
  k: number;
  since?: string;
  until?: string;
}

export interface RecallHit {
  itemId: string;
  text: string;
  score: number;
  scope: Scope;
  sourceEventIds: string[];
}

export interface EventRange {
  fromSeq: number;
  toSeq: number;
}

export interface ExportFilter {
  scopes?: Scope[];
  since?: string;
  until?: string;
}

export interface MemCtx {
  agentId: string;
  sessionId?: string;
  core: CoreClient;
}

export interface MemoryProvider {
  id: string;
  retain(items: MemoryInput[], ctx: MemCtx): Promise<MemoryItemRef[]>;
  recall(q: RecallQuery, ctx: MemCtx): Promise<RecallHit[]>;
  reflect?(window: EventRange, ctx: MemCtx): Promise<MemoryInput[]>;
  forget(ref: MemoryItemRef, reason: string, ctx: MemCtx): Promise<void>;
  export(filter: ExportFilter, ctx: MemCtx): AsyncIterable<MemoryItem>;
}

export interface GenerationInfo {
  generation: number;
  modelId: string;
  dim: number;
  quantizer: string;
  state: "building" | "complete";
  licence: string;
}

export interface VectorIndex {
  generation(): Promise<GenerationInfo>;
  upsert(rows: { id: string; vector: Int8Array | Float32Array }[]): Promise<void>;
  search(
    vector: Float32Array,
    k: number,
    filter?: { ids?: string[] },
  ): Promise<{ id: string; score: number }[]>;
  delete(ids: string[]): Promise<void>;
}

export interface SessionRef {
  sessionId: string;
  agentId: string;
}

export interface TurnInput {
  turnId: string;
  messages: unknown[];
}

export interface LlmRequestView {
  prefix: unknown[];
  suffix: unknown[];
}

export type CompactionTrigger = "threshold" | "manual" | "background";

export interface CompactionResult {
  capsuleId: string;
  covers: [string, string];
  tokensBefore: number;
  tokensAfter: number;
  coverageOk: boolean;
}

export interface CapsuleRef {
  capsuleId: string;
  level: "segment" | "session" | "day" | "week";
}

export interface ContextCompiler {
  build(session: SessionRef, turn: TurnInput): Promise<LlmRequestView>;
  maybeCompact(session: SessionRef, trigger: CompactionTrigger): Promise<CompactionResult | null>;
  handover(agentId: string, level: "day" | "week"): Promise<CapsuleRef>;
}

export interface HookEvent {
  schemaVersion: number;
  event: string;
  payload: unknown;
}

export type Observer = (e: HookEvent) => void | Promise<void>;

export interface Interceptor {
  event: "pre_tool_use" | "pre_compact" | "pre_promote";
  deadlineMs: number;
  failMode: "open" | "closed";
  handle(
    e: HookEvent,
  ): Promise<{ action: "allow" | "deny" | "modify"; patch?: unknown; reason?: string }>;
}

export interface Caps {
  turns?: number;
  toolCalls?: number;
  inputTokens?: number;
  wallS?: number;
}

export interface SpawnSpec {
  goal: string;
  context?: string;
  toolsets: string[];
  role: "leaf" | "orchestrator";
  maxDepth?: number;
  budget?: Caps;
  outputSchema?: JsonSchema;
  target?: { minion: string };
}
