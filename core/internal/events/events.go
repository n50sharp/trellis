// Package events defines the v1 ledger event kinds and payload field contracts
// as specified in docs/spec/05-design.md section 3.2 (schema/v1/events.json).
package events

// Kind is an alias for string representing a v1 ledger event kind.
type Kind = string

// Ledger event kinds (docs/spec/05-design.md section 3.2).
const (
	KindUserMsg                   = "user_msg"
	KindAssistantMsg              = "assistant_msg"
	KindToolCall                  = "tool_call"
	KindToolResult                = "tool_result"
	KindSteer                     = "steer"
	KindFollowUp                  = "follow_up"
	KindModelChange               = "model_change"
	KindUsage                     = "usage"
	KindCompaction                = "compaction"
	KindCapsuleCreated            = "capsule_created"
	KindMemoryWrite               = "memory_write"
	KindSkillWrite                = "skill_write"
	KindPolicyDecision            = "policy_decision"
	KindEscalation                = "escalation"
	KindGrantUsed                 = "grant_used"
	KindApprovalRequested         = "approval_requested"
	KindApprovalDecided           = "approval_decided"
	KindApprovalExpired           = "approval_expired"
	KindJoin                      = "join"
	KindRevoke                    = "revoke"
	KindScopeChange               = "scope_change"
	KindKeyRotated                = "key_rotated"
	KindPolicyPublished           = "policy_published"
	KindPolicyApplied             = "policy_applied"
	KindChangeProposed            = "change_proposed"
	KindChangeDecided             = "change_decided"
	KindMissionCapabilityGap      = "mission_capability_gap"
	KindMissionChange             = "mission_change"
	KindMissionModeSet            = "mission_mode_set"
	KindMissionRecommendation     = "mission_recommendation"
	KindMissionRecommendationDone = "mission_recommendation_done"
	KindPaneObserved              = "pane_observed"
	KindMemoryProposed            = "memory_proposed"
	KindMemoryDecided             = "memory_decided"
	KindGateReport                = "gate_report"
	KindReleaseStage              = "release_stage"
	KindRollback                  = "rollback"
	KindTaskAssigned              = "task_assigned"
	KindTaskClaimed               = "task_claimed"
	KindTaskProgress              = "task_progress"
	KindTaskResult                = "task_result"
	KindTaskBlocked               = "task_blocked"
	KindCronJob                   = "cron_job"
	KindCronRun                   = "cron_run"
	KindHookRule                  = "hook_rule"
	KindRuleFired                 = "rule_fired"
	KindPaneAction                = "pane_action"
	KindPaneOpened                = "pane_opened"
	KindPaneClosed                = "pane_closed"
	KindPaneReel                  = "pane_reel"
	KindBlobExpired               = "blob_expired"
	KindLeaseChange               = "lease_change"
	KindDegraded                  = "degraded"
	KindRecovered                 = "recovered"
	KindStopSet                   = "stop_set"
	KindStopCleared               = "stop_cleared"
	KindGuardNotice               = "guard_notice"
	KindTombstone                 = "tombstone"
	KindConfigChange              = "config_change"
	KindProcLaunched              = "proc.launched"
	KindProcExited                = "proc.exited"
	KindProcRestarted             = "proc.restarted"
	KindProcCrashloop             = "proc.crashloop"
	KindAgentCreated              = "agent.created"
	KindAgentRemoved              = "agent.removed"
	KindReleaseStaged             = "release.staged"
	KindReleaseActivated          = "release.activated"
	KindReleaseRolledBack         = "release.rolled_back"
	KindReleaseQuarantined        = "release.quarantined"
	KindReleasePromotedLkg        = "release.promoted_lkg"
	KindSecretUsed                = "secret.used"
	KindSecretChanged             = "secret.changed"
	KindProcSignaled              = "proc.signaled"
	KindCheckpoint                = "checkpoint"
	KindBudgetState               = "budget_state"
	KindFallback                  = "fallback"
	KindRealmCreated              = "realm_created"
	KindRoleChange                = "role_change"
	KindRealmConflict             = "realm_conflict"
	KindPeerRejected              = "peer_rejected"
	KindNodeHealth                = "node_health"
	// spec 009 O9b (overlord aux A9 mission store)
	KindMissionCreated     = "mission_created"
	KindMissionPlanned     = "mission_planned"
	KindMissionStateChange = "mission_state_change"
	KindMissionArchived    = "mission_archived"
	KindMissionUnarchived  = "mission_unarchived"
	KindMissionUpdated     = "mission_updated"
	KindUpdateOffered      = "update_offered"
	KindUpdateResult       = "update_result"
	KindBackupRun          = "backup_run"
	KindRestoreDone        = "restore_done"
	KindTerminalRequested  = "terminal_requested"
	KindTerminalDecided    = "terminal_decided"
	KindTerminalResult     = "terminal_result"
	// R75-2 Learn API (Apprentice only): counts and hashes, never a request or response body.
	KindLearnAPIStarted = "learn_api_started"
	KindLearnAPICapture = "learn_api_capture"
	KindLearnAPIStopped = "learn_api_stopped"
	// R75-3: the ops a Learn API session proposed, how each check replay went, and which ones the owner kept. Counts, names and
	// hashes only: never an address, a value the owner typed, or an answer.
	KindOpProposed = "op_proposed"
	KindOpVerified = "op_verified"
	KindOpSaved    = "op_saved"
	// R76: one JEV fast-path decision (route, monitor or slot). Ids, numbers and hashes only: never the words sent to JEV.
	KindFastDecision = "fast_decision"

	// C4 (v1.1.0 M2, docs/78-v110-design.md section 1 M2): one outcome record per agent turn, appended after turn_end.
	KindTurnOutcome = "turn_outcome"

	// C17 (v1.1.0, docs/78-v110-design.md 6.2): the background job queue. bg_job is written only for jobs no
	// other record implies (owner_change); bg_job_run is one record per try of a job (error masked, 300 chars).
	KindBgJob    = "bg_job"
	KindBgJobRun = "bg_job_run"

	// C12 (v1.1.0 M13, docs/78-v110-design.md 5.1-5.4): one skill_run per run of a skill (error text masked, 300
	// chars, input values never stored: inputs_hash only); skill_health_review is the background review's verdict
	// (C15); skill_hold_lifted lifts a same-failure hold (C14: owner "Try again" or the 7-day reopen).
	KindSkillRun          = "skill_run"
	KindSkillHealthReview = "skill_health_review"
	KindSkillHoldLifted   = "skill_hold_lifted"
)

// Unprefixed aliases for convenience.
const (
	UserMsg            = KindUserMsg
	AssistantMsg       = KindAssistantMsg
	ToolCall           = KindToolCall
	ToolResult         = KindToolResult
	Steer              = KindSteer
	FollowUp           = KindFollowUp
	ModelChange        = KindModelChange
	Usage              = KindUsage
	Compaction         = KindCompaction
	CapsuleCreated     = KindCapsuleCreated
	MemoryWrite        = KindMemoryWrite
	SkillWrite         = KindSkillWrite
	PolicyDecision     = KindPolicyDecision
	Escalation         = KindEscalation
	GrantUsed          = KindGrantUsed
	ApprovalRequested  = KindApprovalRequested
	ApprovalDecided    = KindApprovalDecided
	ApprovalExpired    = KindApprovalExpired
	Join               = KindJoin
	Revoke             = KindRevoke
	ScopeChange        = KindScopeChange
	KeyRotated         = KindKeyRotated
	PolicyPublished    = KindPolicyPublished
	PolicyApplied      = KindPolicyApplied
	ChangeProposed     = KindChangeProposed
	ChangeDecided      = KindChangeDecided
	ReleaseStage       = KindReleaseStage
	Rollback           = KindRollback
	TaskAssigned       = KindTaskAssigned
	TaskClaimed        = KindTaskClaimed
	TaskProgress       = KindTaskProgress
	TaskResult         = KindTaskResult
	TaskBlocked        = KindTaskBlocked
	CronJob            = KindCronJob
	CronRun            = KindCronRun
	HookRule           = KindHookRule
	RuleFired          = KindRuleFired
	PaneAction         = KindPaneAction
	PaneOpened         = KindPaneOpened
	PaneClosed         = KindPaneClosed
	PaneReel           = KindPaneReel
	BlobExpired        = KindBlobExpired
	LeaseChange        = KindLeaseChange
	Degraded           = KindDegraded
	Recovered          = KindRecovered
	StopSet            = KindStopSet
	StopCleared        = KindStopCleared
	GuardNotice        = KindGuardNotice
	Tombstone          = KindTombstone
	ConfigChange       = KindConfigChange
	ProcLaunched       = KindProcLaunched
	ProcExited         = KindProcExited
	ProcRestarted      = KindProcRestarted
	ProcCrashloop      = KindProcCrashloop
	AgentCreated       = KindAgentCreated
	AgentRemoved       = KindAgentRemoved
	ReleaseStaged      = KindReleaseStaged
	ReleaseActivated   = KindReleaseActivated
	ReleaseRolledBack  = KindReleaseRolledBack
	ReleaseQuarantined = KindReleaseQuarantined
	ReleasePromotedLkg = KindReleasePromotedLkg
	SecretUsed         = KindSecretUsed
	SecretChanged      = KindSecretChanged
	ProcSignaled       = KindProcSignaled
	Checkpoint         = KindCheckpoint
	BudgetState        = KindBudgetState
	Fallback           = KindFallback
	RealmCreated       = KindRealmCreated
	RoleChange         = KindRoleChange
	RealmConflict      = KindRealmConflict
	PeerRejected       = KindPeerRejected
	NodeHealth         = KindNodeHealth
	MissionCreated     = KindMissionCreated
	MissionPlanned     = KindMissionPlanned
	MissionStateChange = KindMissionStateChange
	MissionArchived    = KindMissionArchived
	MissionUnarchived  = KindMissionUnarchived
	MissionUpdated     = KindMissionUpdated
	TurnOutcome        = KindTurnOutcome
	BgJob              = KindBgJob
	BgJobRun           = KindBgJobRun
	SkillRun           = KindSkillRun
	SkillHealthReview  = KindSkillHealthReview
	SkillHoldLifted    = KindSkillHoldLifted
)

var orderedKinds = []string{
	KindUserMsg,
	KindAssistantMsg,
	KindToolCall,
	KindToolResult,
	KindSteer,
	KindFollowUp,
	KindModelChange,
	KindUsage,
	KindCompaction,
	KindCapsuleCreated,
	KindMemoryWrite,
	KindSkillWrite,
	KindPolicyDecision,
	KindEscalation,
	KindGrantUsed,
	KindApprovalRequested,
	KindApprovalDecided,
	KindApprovalExpired,
	KindJoin,
	KindRevoke,
	KindScopeChange,
	KindKeyRotated,
	KindPolicyPublished,
	KindPolicyApplied,
	KindChangeProposed,
	KindChangeDecided,
	KindMissionCapabilityGap,
	KindMissionChange,
	KindMissionModeSet,
	KindMissionRecommendation,
	KindMissionRecommendationDone,
	KindPaneObserved,
	KindMemoryProposed,
	KindMemoryDecided,
	KindGateReport,
	KindReleaseStage,
	KindRollback,
	KindTaskAssigned,
	KindTaskClaimed,
	KindTaskProgress,
	KindTaskResult,
	KindTaskBlocked,
	KindCronJob,
	KindCronRun,
	KindHookRule,
	KindRuleFired,
	KindPaneAction,
	KindPaneOpened,
	KindPaneClosed,
	KindPaneReel,
	KindBlobExpired,
	KindLeaseChange,
	KindDegraded,
	KindRecovered,
	KindStopSet,
	KindStopCleared,
	KindGuardNotice,
	KindTombstone,
	KindConfigChange,
	KindProcLaunched,
	KindProcExited,
	KindProcRestarted,
	KindProcCrashloop,
	KindAgentCreated,
	KindAgentRemoved,
	KindReleaseStaged,
	KindReleaseActivated,
	KindReleaseRolledBack,
	KindReleaseQuarantined,
	KindReleasePromotedLkg,
	KindSecretUsed,
	KindSecretChanged,
	KindProcSignaled,
	KindCheckpoint,
	KindBudgetState,
	KindFallback,
	KindRealmCreated,
	KindRoleChange,
	KindRealmConflict,
	KindPeerRejected,
	KindNodeHealth,
	KindMissionCreated,
	KindMissionPlanned,
	KindMissionStateChange,
	KindMissionArchived,
	KindMissionUnarchived,
	KindMissionUpdated,
	KindUpdateOffered,
	KindUpdateResult,
	KindBackupRun,
	KindRestoreDone,
	KindTerminalRequested,
	KindTerminalDecided,
	KindTerminalResult,
	KindLearnAPIStarted,
	KindLearnAPICapture,
	KindLearnAPIStopped,
	KindOpProposed,
	KindOpVerified,
	KindOpSaved,
	KindFastDecision,
	KindTurnOutcome,
	KindBgJob,
	KindBgJobRun,
	KindSkillRun,
	KindSkillHealthReview,
	KindSkillHoldLifted,
}

var payloadFieldsByKind = map[string][]string{
	KindUserMsg:                   {"content", "model", "usage"},
	KindAssistantMsg:              {"content", "model", "usage"},
	KindToolCall:                  {"tool_call_id", "tool", "args"},
	KindToolResult:                {"tool_call_id", "ok", "content", "blob_ref", "truncated", "duration_ms"},
	KindSteer:                     {"text", "by"},
	KindFollowUp:                  {"text", "by"},
	KindModelChange:               {"scope", "from", "to"},
	KindUsage:                     {"provider", "model", "lane", "input", "output", "cache_read", "cache_write", "cost", "billed"},
	KindCompaction:                {"covers", "capsule_id", "trigger", "tokens_before", "tokens_after", "coverage_ok"},
	KindCapsuleCreated:            {"capsule_id", "level", "covers", "fields", "model", "prompt_version"},
	KindMemoryWrite:               {"item_id", "op", "scope", "sensitivity", "text", "valid_from", "valid_to", "source_event_ids"},
	KindSkillWrite:                {"skill", "op", "diff_ref", "version"},
	KindPolicyDecision:            {"action", "resource", "decision", "policy_ids", "bundle_version"},
	KindEscalation:                {"escalation_id", "op", "digest", "justification", "state"},
	KindGrantUsed:                 {"grant_id", "digest", "os_user", "pid", "exe", "exit_code", "transcript_ref"},
	KindApprovalRequested:         {"request_id", "digest", "risk", "approver", "reason", "expires_at"},
	KindApprovalDecided:           {"request_id", "digest", "risk", "approver", "reason"},
	KindApprovalExpired:           {"request_id", "digest", "risk", "approver", "reason"},
	KindJoin:                      {"node_id", "outcome", "reason", "by"},
	KindRevoke:                    {"node_id", "outcome", "reason", "by"},
	KindScopeChange:               {"node_id", "outcome", "reason", "by"},
	KindKeyRotated:                {"node_id", "old_pub", "new_pub", "grace_until"},
	KindPolicyPublished:           {"version", "hash", "by", "parent", "note", "rollback_of", "golden", "files"},
	KindPolicyApplied:             {"version", "hash", "by", "parent", "result", "error"},
	KindChangeProposed:            {"proposal_id", "tier", "hash", "ring", "metrics", "reason", "mission_id", "task_id", "rationale", "diff_ref", "source_event_ids", "gate_report_ref", "summary"},
	KindChangeDecided:             {"proposal_id", "tier", "hash", "ring", "metrics", "reason", "mission_id", "task_id", "rationale", "diff_ref", "source_event_ids", "gate_report_ref", "summary", "decision", "decided_by", "note"},
	KindMissionCapabilityGap:      {"mission_id", "task_id", "need", "source", "minion"},
	KindMissionModeSet:            {"mission_id", "scope", "minion", "from", "to", "sops", "by", "at"},
	KindMissionRecommendation:     {"rec_id", "mission_id", "task_id", "minion", "pane_id", "kind", "label", "origin", "text", "why", "source"},
	KindMissionRecommendationDone: {"rec_id", "mission_id", "outcome", "by", "note"},
	KindPaneObserved:              {"pane_id", "kind", "origin", "frame_hash", "nodes", "mission_id", "task_id"},
	KindMissionChange:             {"mission_id", "proposal_id", "tier", "decision", "approved_by", "note", "version"},
	KindMemoryProposed:            {"proposal_id", "item_id", "text", "sensitivity", "source_event_ids"},
	KindMemoryDecided:             {"proposal_id", "decision", "reason", "version"},
	KindGateReport:                {"run_id", "kind", "candidate_hash", "result", "checks"},
	KindReleaseStage:              {"proposal_id", "tier", "hash", "ring", "metrics", "reason"},
	KindRollback:                  {"proposal_id", "tier", "hash", "ring", "metrics", "reason"},
	KindTaskAssigned:              {"task_id", "run_id", "lease_expires", "result_ref", "block_reason"},
	KindTaskClaimed:               {"task_id", "run_id", "lease_expires", "result_ref", "block_reason"},
	KindTaskProgress:              {"task_id", "run_id", "lease_expires", "result_ref", "block_reason"},
	KindTaskResult:                {"task_id", "run_id", "lease_expires", "result_ref", "block_reason"},
	KindTaskBlocked:               {"task_id", "run_id", "lease_expires", "result_ref", "block_reason"},
	KindCronJob:                   {"job_id", "spec", "next_run_at", "outcome", "run_id", "started_at", "finished_at", "agent_id", "session_id", "model", "trigger"},
	KindCronRun:                   {"job_id", "spec", "next_run_at", "outcome", "run_id", "started_at", "finished_at", "agent_id", "session_id", "model", "trigger"},
	KindHookRule:                  {"rule_id", "pattern", "action", "event_id"},
	KindRuleFired:                 {"rule_id", "pattern", "action", "event_id"},
	KindPaneAction:                {"pane_id", "tier", "target_ref", "before_hash", "after_hash", "actor", "screenshot_ref", "step", "t_ms", "kind", "point", "box", "label", "summary", "text_preview", "chars", "secret", "irreversible", "approval_request_id", "result", "frame_refs", "scroll", "approval_state", "update_of", "mission_id", "task_id", "mode", "mode_rule"},
	KindPaneOpened:                {"pane_id", "agent_id", "app", "source", "reason", "mission_id", "task_id"},
	KindPaneClosed:                {"pane_id", "agent_id", "app", "source", "reason"},
	KindPaneReel:                  {"pane_id", "segment", "from_t_ms", "to_t_ms", "manifest_ref", "frames", "bytes", "retain_until"},
	KindBlobExpired:               {"sha256s", "reason", "manifest_refs"},
	KindLeaseChange:               {"pane_id", "session_id", "from", "to", "by", "lease_id", "note", "mission_id", "task_id"},
	KindDegraded:                  {"what", "since", "detail"},
	KindRecovered:                 {"what", "since", "detail"},
	KindStopSet:                   {"scope", "by", "kill_inflight"},
	KindStopCleared:               {"scope", "by", "kill_inflight"},
	KindGuardNotice:               {"kind", "detail"},
	KindTombstone:                 {"target_event_id", "reason", "by"},
	KindConfigChange:              {"file", "key", "old_hash", "new_hash", "by"},
	KindProcLaunched:              {"launch_id", "principal", "kind", "os_user", "pid", "exe", "caps"},
	KindProcExited:                {"launch_id", "principal", "pid", "exit_code", "signal", "reason"},
	KindProcRestarted:             {"launch_id", "prev_launch_id", "principal", "attempt", "backoff_ms", "reason"},
	KindProcCrashloop:             {"launch_id", "principal", "crashes", "window_s", "reason"},
	KindAgentCreated:              {"agent", "os_user", "uid", "gid", "home", "workspace", "by"},
	KindAgentRemoved:              {"agent", "os_user", "home", "workspace", "archived", "archive_path", "by"},
	KindReleaseStaged:             {"slot", "version", "bundle_hash", "previous_version"},
	KindReleaseActivated:          {"slot", "version", "bundle_hash", "previous_slot", "probation_until"},
	KindReleaseRolledBack:         {"from_slot", "to_slot", "from_version", "to_version", "bundle_hash", "reason", "manual"},
	KindReleaseQuarantined:        {"slot", "version", "bundle_hash", "reason"},
	KindReleasePromotedLkg:        {"slot", "version", "bundle_hash"},
	KindSecretUsed:                {"name", "scope", "principal", "purpose", "profile"},
	KindSecretChanged:             {"name", "scope", "op", "by"},
	KindProcSignaled:              {"launch_id", "principal", "signal", "by"},
	KindCheckpoint:                {"checkpoint_id", "op", "files", "turn_id", "bytes"},
	KindBudgetState:               {"agent_id", "period", "spent_usd", "limit_usd", "state"},
	KindFallback:                  {"lane", "from", "to", "class", "credential", "reason", "until"},
	KindRealmCreated:              {"realm_id", "epoch", "pubkey_fp", "node_id"},
	KindRoleChange:                {"from", "to", "by", "reason"},
	KindRealmConflict:             {"what", "realm_id", "epoch", "other_node", "other_realm", "other_epoch", "detail"},
	KindPeerRejected:              {"reason", "sender", "kind", "msg_id", "realm_id", "epoch", "peer_addr", "detail"},
	KindNodeHealth:                {"node_id", "state", "missed", "last_seen", "detail"},
	KindMissionCreated:            {"mission_id", "text", "name", "objective", "success_criteria", "scope", "area_asset", "apps", "time_window", "constraints", "interests", "sub_objectives", "roles", "by"},
	KindMissionPlanned:            {"mission_id", "revision", "steps", "planned_by", "by"},
	KindMissionStateChange:        {"mission_id", "from", "to", "reason", "by"},
	KindMissionArchived:           {"mission_id", "by", "at", "reason"},
	KindMissionUnarchived:         {"mission_id", "by", "at"},
	KindMissionUpdated:            {"mission_id", "name", "text", "objective", "success_criteria", "scope", "apps", "time_window", "constraints", "interests", "sub_objectives", "roles", "plan_error", "by", "at"},
	KindUpdateOffered:             {"offer_id", "version", "node", "targets", "by"},
	KindUpdateResult:              {"offer_id", "version", "phase", "kind", "error", "drained_tasks"},
	KindBackupRun:                 {"backup_id", "ok", "target", "files", "bytes", "duration_ms", "integrity", "error", "by"},
	KindRestoreDone:               {"backup_id", "epoch_from", "epoch_to", "by"},
	KindTerminalRequested:         {"request_id", "node", "command", "by"},
	KindTerminalDecided:           {"request_id", "decision", "by"},
	KindTerminalResult:            {"request_id", "node", "exit_code", "duration_ms", "bytes", "truncated", "output_sha256", "decision", "error"},
	KindLearnAPIStarted:           {"session_id", "pane_id", "app", "cap_s", "mode"},
	KindLearnAPICapture:           {"session_id", "pane_id", "count", "total", "calls"},
	KindLearnAPIStopped:           {"session_id", "pane_id", "app", "reason", "duration_ms", "seen", "calls", "writes", "dropped", "linked", "capture_ref", "capture_sha256", "expires_at", "error"},
	KindOpProposed:                {"session_id", "review_id", "pane_id", "op", "endpoint_sha256", "slots", "calls"},
	KindOpVerified:                {"session_id", "review_id", "op", "result", "status", "duration_ms"},
	KindOpSaved:                   {"session_id", "review_id", "op", "skill", "version", "via", "proposal_id"},
	KindFastDecision:              {"use", "decided", "confidence", "margin", "floor", "jev_model", "latency_ms", "input_tokens", "cost_usd", "outcome", "fallback_reason", "state_sha256", "mission_id", "task_id", "job_id", "agree"},
	KindTurnOutcome:               {"turn_id", "session_id", "agent_id", "mission_id", "task_id", "goal", "result", "steps", "tools_failed", "tokens_in", "tokens_out", "cache_read", "cache_write", "cost_usd", "cache_hit", "recall_ids", "skills_used", "owner_signal", "review", "ms", "update"},
	KindBgJob:                     {"job_id", "kind", "for_agent", "ref", "not_before", "dedupe_key"},
	KindBgJobRun:                  {"job_id", "kind", "for_agent", "status", "attempt", "ms", "model_calls", "cost_usd", "changes", "error"},
	KindSkillRun:                  {"run_id", "at", "skill", "skill_kind", "steps_version", "skill_hash", "via", "result", "failed_step", "error_code", "error_text", "page_sig", "missing_target", "app", "app_version", "kheira_version", "machine", "agent_id", "turn_id", "model", "mission_id", "task_id", "inputs_hash", "ms", "fp"},
	KindSkillHealthReview:         {"skill", "first_bad_run", "cause", "action", "why", "by"},
	KindSkillHoldLifted:           {"skill", "fp", "reason", "by"},
}

// AllKinds returns all v1 event kinds in specification order.
func AllKinds() []string {
	out := make([]string, len(orderedKinds))
	copy(out, orderedKinds)
	return out
}

// Valid reports whether kind is a known v1 event kind.
func Valid(kind string) bool {
	_, ok := payloadFieldsByKind[kind]
	return ok
}

// IsValidKind reports whether kind is a known v1 event kind.
func IsValidKind(kind string) bool {
	return Valid(kind)
}

// PayloadFields returns the expected payload field names for a v1 event kind.
func PayloadFields(kind string) []string {
	fields := payloadFieldsByKind[kind]
	out := make([]string, len(fields))
	copy(out, fields)
	return out
}
