// Package events defines the v1 ledger event kinds as specified in
// docs/spec/05-design.md section 3.2 (E08-S01, E22-S01).
package events

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/testkit"
)

type schemaEventsFile struct {
	Schema        string   `json:"$schema"`
	SchemaVersion int      `json:"schema_version"`
	Enum          []string `json:"enum"`
	Kinds         map[string]struct {
		SchemaVersion int                        `json:"schema_version"`
		Type          string                     `json:"type"`
		Producer      string                     `json:"producer"`
		Required      []string                   `json:"required"`
		Properties    map[string]json.RawMessage `json:"properties"`
	} `json:"kinds"`
	Defs struct {
		EventKind struct {
			Enum []string `json:"enum"`
		} `json:"EventKind"`
	} `json:"$defs"`
}

type schemaEnvelopeFile struct {
	Schema        string                     `json:"$schema"`
	SchemaVersion int                        `json:"schema_version"`
	Type          string                     `json:"type"`
	Required      []string                   `json:"required"`
	Properties    map[string]json.RawMessage `json:"properties"`
	OneOf         []json.RawMessage          `json:"oneOf"`
}

func TestEventsSchemaConformance(t *testing.T) {
	schemaPath := filepath.Join("..", "..", "..", "schema", "v1", "events.json")
	raw, err := os.ReadFile(schemaPath)
	if err != nil {
		t.Fatalf("read %s: %v", schemaPath, err)
	}

	var parsed schemaEventsFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal %s: %v", schemaPath, err)
	}

	if parsed.Schema != "https://json-schema.org/draft/2020-12/schema" {
		t.Errorf("$schema = %q, want 2020-12", parsed.Schema)
	}
	if parsed.SchemaVersion != 1 {
		t.Errorf("schema_version = %d, want 1", parsed.SchemaVersion)
	}
	if len(parsed.Kinds) == 0 {
		t.Fatal("schema kinds map is empty")
	}
	if len(parsed.Enum) != len(parsed.Kinds) {
		t.Errorf("top-level enum len (%d) != kinds len (%d)", len(parsed.Enum), len(parsed.Kinds))
	}
	if len(parsed.Defs.EventKind.Enum) != len(parsed.Kinds) {
		t.Errorf("$defs.EventKind.enum len (%d) != kinds len (%d)", len(parsed.Defs.EventKind.Enum), len(parsed.Kinds))
	}

	for i, k := range parsed.Enum {
		if i < len(parsed.Defs.EventKind.Enum) && parsed.Defs.EventKind.Enum[i] != k {
			t.Errorf("enum[%d] = %q != $defs.EventKind.enum[%d] = %q", i, k, i, parsed.Defs.EventKind.Enum[i])
		}
		if _, ok := parsed.Kinds[k]; !ok {
			t.Errorf("kind %q in enum but missing from kinds map", k)
		}
	}

	exportedConsts := []string{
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
		KindReleaseFoldersMoved,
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
		KindMissionCapabilityGap,
		KindMissionChange,
		KindMissionModeSet,
		KindMissionRecommendation,
		KindMissionRecommendationDone,
		KindPaneObserved,
		KindMemoryProposed,
		KindMemoryDecided,
		KindGateReport,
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
		KindTurnOutcome,
		KindBgJob,
		KindBgJobRun,
		KindSkillRun,
		KindSkillHealthReview,
		KindSkillHoldLifted,
	}

	goKinds := append([]string(nil), orderedKinds...)
	if m, e := testkit.DiffSets(goKinds, exportedConsts); len(m) > 0 || len(e) > 0 {
		t.Fatalf("orderedKinds vs exported constants mismatch: missing=%v extra=%v", m, e)
	}

	jsonKinds := make([]string, 0, len(parsed.Kinds))
	for k := range parsed.Kinds {
		jsonKinds = append(jsonKinds, k)
	}

	missingInGo, extraInGo := testkit.DiffSets(goKinds, jsonKinds)
	if len(missingInGo) > 0 {
		t.Errorf("kinds in %s missing from Go events package: %v", schemaPath, missingInGo)
	}
	if len(extraInGo) > 0 {
		t.Errorf("kinds in Go events package missing from %s: %v", schemaPath, extraInGo)
	}

	for k, spec := range parsed.Kinds {
		if spec.SchemaVersion != 1 {
			t.Errorf("kind %q schema_version = %d, want 1", k, spec.SchemaVersion)
		}
		if spec.Type != "object" {
			t.Errorf("kind %q type = %q, want \"object\"", k, spec.Type)
		}
		if len(spec.Properties) == 0 {
			t.Errorf("kind %q has no payload properties in %s", k, schemaPath)
		}
		for _, req := range spec.Required {
			if _, ok := spec.Properties[req]; !ok {
				t.Errorf("kind %q required field %q missing from properties", k, req)
			}
		}
		jsonProps := make([]string, 0, len(spec.Properties))
		for prop := range spec.Properties {
			jsonProps = append(jsonProps, prop)
		}
		if m, e := testkit.DiffSets(PayloadFields(k), jsonProps); len(m) > 0 || len(e) > 0 {
			t.Errorf("kind %q PayloadFields() vs schema properties mismatch: missing=%v extra=%v", k, m, e)
		}
		if !Valid(k) {
			t.Errorf("Valid(%q) = false, want true", k)
		}
	}

	if Valid("nonexistent_kind") {
		t.Error("Valid(\"nonexistent_kind\") = true, want false")
	}

	// Verify two-way diff detects divergence in either direction.
	if m, _ := testkit.DiffSets(goKinds[:len(goKinds)-1], jsonKinds); len(m) != 1 {
		t.Errorf("diffKindSets failed to detect missing Go kind: got %v", m)
	}
	if _, e := testkit.DiffSets(append(append([]string{}, goKinds...), "extra_kind"), jsonKinds); len(e) != 1 {
		t.Errorf("diffKindSets failed to detect extra Go kind: got %v", e)
	}
}

func TestEnvelopeSchemaConformance(t *testing.T) {
	schemaPath := filepath.Join("..", "..", "..", "schema", "v1", "envelope.json")
	raw, err := os.ReadFile(schemaPath)
	if err != nil {
		t.Fatalf("read %s: %v", schemaPath, err)
	}

	var parsed schemaEnvelopeFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal %s: %v", schemaPath, err)
	}

	if parsed.Schema != "https://json-schema.org/draft/2020-12/schema" {
		t.Errorf("$schema = %q, want 2020-12", parsed.Schema)
	}
	if parsed.SchemaVersion != 1 {
		t.Errorf("schema_version = %d, want 1", parsed.SchemaVersion)
	}
	if parsed.Type != "object" {
		t.Errorf("type = %q, want \"object\"", parsed.Type)
	}

	wantProps := []string{
		"v", "realm", "epoch", "msg_id", "sender", "seq", "ts", "kind", "origin",
		"corr_id", "ttl_s", "payload", "payload_ref", "sig",
	}
	for _, prop := range wantProps {
		if _, ok := parsed.Properties[prop]; !ok {
			t.Errorf("envelope.json missing property %q", prop)
		}
	}

	wantReq := []string{"v", "realm", "epoch", "msg_id", "sender", "seq", "ts", "kind", "origin", "sig"}
	if m, e := testkit.DiffSets(parsed.Required, wantReq); len(m) > 0 || len(e) > 0 {
		t.Errorf("envelope.json required fields mismatch: missing=%v extra=%v", m, e)
	}

	if len(parsed.OneOf) != 2 {
		t.Errorf("envelope.json oneOf len = %d, want 2 (payload vs payload_ref)", len(parsed.OneOf))
	}
}

// v1.3.2 jv4 (owner order 17 Dec): the quick-decision kind was removed. Nothing may register or write it again, but a
// ledger written by an older Kheira still holds events of that kind: it must open, verify, read back and answer a query.
// The kind is not in core any more, so the test spells the old name and one old payload out.
const removedKind = "fast_decision"

func TestRemovedKindIsNotRegistered(t *testing.T) {
	if Valid(removedKind) {
		t.Fatalf("%s is registered again: it was removed in v1.3.2", removedKind)
	}
	if got := PayloadFields(removedKind); len(got) != 0 {
		t.Fatalf("%s still has payload fields %v", removedKind, got)
	}
	for _, k := range orderedKinds {
		if k == removedKind {
			t.Fatalf("%s is still in orderedKinds", removedKind)
		}
	}
}

func TestOldLedgerWithRemovedKindStillVerifiesAndReads(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	w, err := ledger.Open(dbPath, "n-old")
	if err != nil {
		t.Fatal(err)
	}
	old := []byte(`{"use":"route","decided":"skill-1","confidence":0.9,"margin":0.4,"floor":0.8,"jev_model":"m","latency_ms":210,` +
		`"input_tokens":120,"cost_usd":0.0002,"outcome":"shadow","state_sha256":"0123","mission_id":"m1","agree":true}`)
	in := []ledger.Event{
		{Kind: KindUserMsg, Principal: "aux", Sensitivity: "internal", Payload: []byte(`{"content":"hi"}`)},
		{Kind: removedKind, Principal: "aux", Sensitivity: "internal", Payload: old},
		{Kind: KindTurnOutcome, Principal: "aux", Sensitivity: "internal", Payload: []byte(`{"turn_id":"t1"}`)},
	}
	if _, err := w.Append(context.Background(), in); err != nil {
		t.Fatalf("append: %v", err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	w, err = ledger.Open(dbPath, "n-old") // a restart: open the same file again
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer w.Close()
	if err := w.Verify(1); err != nil {
		t.Fatalf("verify: %v", err)
	}
	got, err := w.Read(1, 10)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if len(got) != len(in) {
		t.Fatalf("read %d events, want %d", len(got), len(in))
	}
	for i := range in {
		if got[i].Kind != in[i].Kind {
			t.Fatalf("event %d kind %q, want %q", i, got[i].Kind, in[i].Kind)
		}
	}
	if string(got[1].Payload) != string(old) {
		t.Fatalf("old payload changed on read: %s", got[1].Payload)
	}
	// An event appended after the old ones chains on and still verifies.
	if _, err := w.Append(context.Background(), []ledger.Event{{Kind: KindUserMsg, Principal: "aux", Sensitivity: "internal", Payload: []byte(`{"content":"after"}`)}}); err != nil {
		t.Fatalf("append after: %v", err)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("verify after append: %v", err)
	}
}

// turn_outcome (docs/78-v110-design.md section 1 M2) is one record per turn with a fixed field list;
// goal is the only text and it is masked and cut to 300 chars by the writer (agent-runtime/src/outcome.ts).
func TestTurnOutcomeKind(t *testing.T) {
	if KindTurnOutcome != "turn_outcome" {
		t.Fatalf("KindTurnOutcome = %q", KindTurnOutcome)
	}
	if TurnOutcome != KindTurnOutcome {
		t.Fatalf("TurnOutcome alias = %q", TurnOutcome)
	}
	if !Valid(KindTurnOutcome) {
		t.Fatal("turn_outcome is not a valid kind")
	}
	found := false
	for _, k := range orderedKinds {
		if k == KindTurnOutcome {
			found = true
		}
	}
	if !found {
		t.Fatal("turn_outcome missing from orderedKinds")
	}
	want := []string{"turn_id", "session_id", "agent_id", "mission_id", "task_id", "goal", "result", "steps", "tools_failed",
		"tokens_in", "tokens_out", "cache_read", "cache_write", "cost_usd", "cache_hit", "recall_ids", "skills_used",
		"owner_signal", "review", "ms", "update"}
	got := PayloadFields(KindTurnOutcome)
	if m, e := testkit.DiffSets(got, want); len(m) > 0 || len(e) > 0 {
		t.Fatalf("turn_outcome fields: missing=%v extra=%v", m, e)
	}
	for _, f := range got {
		switch f {
		case "content", "text", "prompt", "message", "reply":
			t.Fatalf("turn_outcome must hold no free text beyond goal, found %q", f)
		}
	}
}

// The background job queue kinds (docs/78-v110-design.md 6.2). bg_job_run carries no free text but a
// masked error (300 chars); neither carries prompt or reply text.
func TestBgJobKinds(t *testing.T) {
	if BgJob != KindBgJob || BgJobRun != KindBgJobRun || KindBgJob != "bg_job" || KindBgJobRun != "bg_job_run" {
		t.Fatalf("bg kinds: %q %q", KindBgJob, KindBgJobRun)
	}
	for _, k := range []string{KindBgJob, KindBgJobRun} {
		if !Valid(k) {
			t.Fatalf("%s is not a valid kind", k)
		}
		found := false
		for _, a := range orderedKinds {
			if a == k {
				found = true
			}
		}
		if !found {
			t.Fatalf("%s missing from orderedKinds", k)
		}
	}
	cases := map[string][]string{
		KindBgJob:    {"job_id", "kind", "for_agent", "ref", "not_before", "dedupe_key"},
		KindBgJobRun: {"job_id", "kind", "for_agent", "status", "attempt", "ms", "model_calls", "cost_usd", "changes", "error"},
	}
	for kind, want := range cases {
		got := PayloadFields(kind)
		if m, e := testkit.DiffSets(got, want); len(m) > 0 || len(e) > 0 {
			t.Fatalf("%s fields: missing=%v extra=%v", kind, m, e)
		}
		for _, f := range got {
			switch f {
			case "content", "text", "prompt", "message", "reply":
				t.Fatalf("%s must hold no free text, found %q", kind, f)
			}
		}
	}
}

// skill_run, skill_health_review and skill_hold_lifted are valid kinds
// with the design's payload fields, and they land in a real ledger. The old learn_replayed (never registered) is appended
// beside them: the ledger takes any non-empty kind, so the unregistered kinds aux wrote before they were registered did reach it.
func TestSkillHealthKinds(t *testing.T) {
	if SkillRun != KindSkillRun || SkillHealthReview != KindSkillHealthReview || SkillHoldLifted != KindSkillHoldLifted {
		t.Fatal("skill health aliases")
	}
	if KindSkillRun != "skill_run" || KindSkillHealthReview != "skill_health_review" || KindSkillHoldLifted != "skill_hold_lifted" {
		t.Fatalf("skill health kinds: %q %q %q", KindSkillRun, KindSkillHealthReview, KindSkillHoldLifted)
	}
	cases := map[string][]string{
		KindSkillRun: {"run_id", "at", "skill", "skill_kind", "steps_version", "skill_hash", "via", "result", "failed_step", "error_code",
			"error_text", "page_sig", "missing_target", "app", "app_version", "kheira_version", "machine", "agent_id", "turn_id", "model",
			"mission_id", "task_id", "inputs_hash", "ms", "fp"},
		KindSkillHealthReview: {"skill", "first_bad_run", "cause", "action", "why", "by"},
		KindSkillHoldLifted:   {"skill", "fp", "reason", "by"},
	}
	for kind, want := range cases {
		if !Valid(kind) {
			t.Fatalf("%s is not a valid kind", kind)
		}
		found := false
		for _, a := range orderedKinds {
			found = found || a == kind
		}
		if !found {
			t.Fatalf("%s missing from orderedKinds", kind)
		}
		got := PayloadFields(kind)
		if m, e := testkit.DiffSets(got, want); len(m) > 0 || len(e) > 0 {
			t.Fatalf("%s fields: missing=%v extra=%v", kind, m, e)
		}
		for _, f := range got {
			switch f {
			case "content", "prompt", "message", "reply", "inputs":
				t.Fatalf("%s must hold no free text or input values, found %q", kind, f)
			}
		}
	}
	if Valid("learn_replayed") {
		t.Fatal("learn_replayed was never registered; C12 replaces it with skill_run")
	}

	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	in := []ledger.Event{
		{Kind: KindSkillRun, Principal: "aux", Sensitivity: "internal", Payload: []byte(`{"run_id":"r1","skill":"s1","skill_kind":"learned","via":"test","result":"failed","fp":"0123456789ab"}`)},
		{Kind: KindSkillHealthReview, Principal: "aux", Sensitivity: "internal", Payload: []byte(`{"skill":"s1","first_bad_run":"r1","cause":"c","action":"repair","why":"w","by":"rules"}`)},
		{Kind: KindSkillHoldLifted, Principal: "aux", Sensitivity: "internal", Payload: []byte(`{"skill":"s1","fp":"0123456789ab","reason":"owner_try_again","by":"owner"}`)},
		{Kind: "learn_replayed", Principal: "aux", Sensitivity: "internal", Payload: []byte(`{"skill":"s1","as":"owner","status":"done"}`)},
	}
	if _, err := w.Append(context.Background(), in); err != nil {
		t.Fatalf("append: %v", err)
	}
	got, err := w.Read(1, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(in) {
		t.Fatalf("read %d events, want %d", len(got), len(in))
	}
	for i := range in {
		if got[i].Kind != in[i].Kind {
			t.Fatalf("event %d kind %q, want %q", i, got[i].Kind, in[i].Kind)
		}
	}
}
