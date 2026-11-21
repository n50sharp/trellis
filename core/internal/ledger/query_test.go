// Tests for core/internal/ledger query engine and filter index (T042, E22-S02).
package ledger_test

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
)

func seedMixedLedger(t *testing.T) (*ledger.Writer, string, []ledger.Receipt) {
	t.Helper()
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	w, err := ledger.Open(dbPath, "n-query-test")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })

	events := []ledger.Event{
		{AgentID: "a-coder", SessionID: "s-1", Kind: "user_msg", Principal: "aux", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{"n":1}`)},
		{AgentID: "a-coder", SessionID: "s-1", Kind: "escalation", Principal: "agent:coder", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"escalation_id":"esc-1","op":"fs.write_outside","state":"pending"}`)},
		{AgentID: "a-coder", SessionID: "s-1", Kind: "approval_requested", Principal: "core", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"request_id":"req-1","risk":"high"}`)},
		{AgentID: "a-coder", SessionID: "s-1", Kind: "approval_decided", Principal: "admin", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"request_id":"req-1","approver":"admin"}`)},
		{AgentID: "a-coder", SessionID: "s-1", Kind: "grant_used", Principal: "agent:coder", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"grant_id":"g-1","exit_code":0}`)},
		{AgentID: "a-ops", SessionID: "s-2", Kind: "policy_decision", Principal: "aux", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"action":"net.request","decision":"permit"}`)},
		{AgentID: "a-ops", SessionID: "s-2", Kind: "budget_state", Principal: "core", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"agent_id":"a-ops","period":"day","state":"warning"}`)},
		{AgentID: "a-ops", SessionID: "s-2", Kind: "fallback", Principal: "agent:ops", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"lane":"chat","from":"m1","to":"m2","class":"rate_limit"}`)},
		{AgentID: "a-coder", SessionID: "s-3", Kind: "checkpoint", Principal: "agent:coder", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"checkpoint_id":"cp-1","op":"created"}`)},
		{AgentID: "a-coder", SessionID: "s-3", Kind: "tool_call", Principal: "agent:coder", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{"tool":"fs.read"}`)},
	}

	var receipts []ledger.Receipt
	// Append in two batches with a tiny gap so timestamps are strictly ordered across batches.
	r1, err := w.Append(ctx, events[:5])
	if err != nil {
		t.Fatalf("Append batch 1: %v", err)
	}
	receipts = append(receipts, r1...)

	time.Sleep(15 * time.Millisecond)

	r2, err := w.Append(ctx, events[5:])
	if err != nil {
		t.Fatalf("Append batch 2: %v", err)
	}
	receipts = append(receipts, r2...)

	return w, dbPath, receipts
}

func TestQueryFiltersAndPaging(t *testing.T) {
	ctx := context.Background()
	w, _, receipts := seedMixedLedger(t)

	// 1. Filter by actor (principal).
	res, err := w.Query(ctx, ledger.QueryFilter{Actor: "agent:coder"})
	if err != nil {
		t.Fatalf("Query actor: %v", err)
	}
	if len(res.Events) != 4 {
		t.Fatalf("actor=agent:coder got %d events, want 4", len(res.Events))
	}
	for i, ev := range res.Events {
		if ev.Principal != "agent:coder" {
			t.Fatalf("event[%d].Principal = %q, want agent:coder", i, ev.Principal)
		}
		if i > 0 && ev.Seq <= res.Events[i-1].Seq {
			t.Fatalf("events not ascending by seq: %d <= %d", ev.Seq, res.Events[i-1].Seq)
		}
	}

	// 2. Filter by multiple types (event kinds).
	res, err = w.Query(ctx, ledger.QueryFilter{Types: []string{"escalation", "grant_used", "fallback"}})
	if err != nil {
		t.Fatalf("Query types: %v", err)
	}
	if len(res.Events) != 3 {
		t.Fatalf("types got %d events, want 3", len(res.Events))
	}
	if res.Events[0].Seq != 2 || res.Events[1].Seq != 5 || res.Events[2].Seq != 8 {
		t.Fatalf("unexpected seqs for types filter: [%d, %d, %d]", res.Events[0].Seq, res.Events[1].Seq, res.Events[2].Seq)
	}

	// 3. Filter by agent_id and session_id.
	res, err = w.Query(ctx, ledger.QueryFilter{AgentID: "a-coder", SessionID: "s-3"})
	if err != nil {
		t.Fatalf("Query agent+session: %v", err)
	}
	if len(res.Events) != 2 || res.Events[0].Seq != 9 || res.Events[1].Seq != 10 {
		t.Fatalf("agent+session got %+v, want seqs 9,10", res.Events)
	}

	// 4. Filter by time range (since / until).
	tMid, err := time.Parse(time.RFC3339Nano, receipts[5].TS)
	if err != nil {
		t.Fatalf("parse TS: %v", err)
	}
	res, err = w.Query(ctx, ledger.QueryFilter{Since: &tMid})
	if err != nil {
		t.Fatalf("Query since: %v", err)
	}
	if len(res.Events) != 5 || res.Events[0].Seq != 6 {
		t.Fatalf("since batch2 got %d events starting at seq %v, want 5 starting at 6", len(res.Events), res.Events[0].Seq)
	}

	tBatch1End, err := time.Parse(time.RFC3339Nano, receipts[4].TS)
	if err != nil {
		t.Fatalf("parse TS: %v", err)
	}
	res, err = w.Query(ctx, ledger.QueryFilter{Until: &tBatch1End})
	if err != nil {
		t.Fatalf("Query until: %v", err)
	}
	if len(res.Events) != 5 || res.Events[4].Seq != 5 {
		t.Fatalf("until batch1 got %d events, want 5 ending at seq 5", len(res.Events))
	}

	// 5. Invalid time range (since > until) returns error.
	later := tMid.Add(time.Second)
	if _, err := w.Query(ctx, ledger.QueryFilter{Since: &later, Until: &tMid}); err == nil {
		t.Fatal("expected error when since > until")
	}

	// 6. Paging by after_seq + limit.
	p1, err := w.Query(ctx, ledger.QueryFilter{Actor: "agent:coder", Limit: 2})
	if err != nil {
		t.Fatalf("page 1: %v", err)
	}
	if len(p1.Events) != 2 || !p1.HasMore || p1.NextAfterSeq != p1.Events[1].Seq {
		t.Fatalf("page 1 = %+v, want 2 events with HasMore=true", p1)
	}
	p2, err := w.Query(ctx, ledger.QueryFilter{Actor: "agent:coder", AfterSeq: p1.NextAfterSeq, Limit: 2})
	if err != nil {
		t.Fatalf("page 2: %v", err)
	}
	if len(p2.Events) != 2 || p2.HasMore {
		t.Fatalf("page 2 = %+v, want 2 events with HasMore=false", p2)
	}
	if p2.Events[0].Seq != 9 || p2.Events[1].Seq != 10 {
		t.Fatalf("page 2 seqs = [%d, %d], want [9, 10]", p2.Events[0].Seq, p2.Events[1].Seq)
	}

	// 7. Filter by EventIDs.
	res, err = w.Query(ctx, ledger.QueryFilter{EventIDs: []string{receipts[1].EventID, receipts[6].EventID}})
	if err != nil {
		t.Fatalf("Query event_ids: %v", err)
	}
	if len(res.Events) != 2 || res.Events[0].Seq != 2 || res.Events[1].Seq != 7 {
		t.Fatalf("event_ids got %+v, want seqs 2, 7", res.Events)
	}

	// 8. ledger.verify must still pass.
	if err := w.Verify(1); err != nil {
		t.Fatalf("Verify(1): %v", err)
	}
}

func TestQueryLimitCappedAtDefaultMax(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	w, err := ledger.Open(dbPath, "n-cap")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()

	const n = 520
	batch := make([]ledger.Event, n)
	for i := range batch {
		batch[i] = ledger.Event{
			Kind:        "tool_call",
			Principal:   "agent:a1",
			Sensitivity: ledger.SensitivityPublic,
			Payload:     []byte(`{}`),
		}
	}
	if _, err := w.Append(ctx, batch); err != nil {
		t.Fatalf("Append: %v", err)
	}

	res, err := w.Query(ctx, ledger.QueryFilter{Limit: 9999})
	if err != nil {
		t.Fatalf("Query: %v", err)
	}
	if len(res.Events) != ledger.DefaultMaxQueryLimit || !res.HasMore {
		t.Fatalf("got %d events HasMore=%v, want %d HasMore=true", len(res.Events), res.HasMore, ledger.DefaultMaxQueryLimit)
	}
}

func TestQueryUsesIndexNotFullScan(t *testing.T) {
	ctx := context.Background()
	w, _, _ := seedMixedLedger(t)

	now := time.Now().UTC()
	since := now.Add(-time.Hour)
	until := now.Add(time.Hour)
	cases := []struct {
		name   string
		filter ledger.QueryFilter
	}{
		{"type", ledger.QueryFilter{Types: []string{"escalation"}}},
		{"actor", ledger.QueryFilter{Actor: "agent:coder"}},
		{"type+actor", ledger.QueryFilter{Types: []string{"escalation"}, Actor: "agent:coder"}},
		{"time_since", ledger.QueryFilter{Since: &since}},
		{"time_range", ledger.QueryFilter{Since: &since, Until: &until}},
		{"agent_id", ledger.QueryFilter{AgentID: "a-coder"}},
		{"session_id", ledger.QueryFilter{SessionID: "s-1"}},
	}
	for _, tc := range cases {
		plan, err := w.ExplainQueryPlan(ctx, tc.filter)
		if err != nil {
			t.Fatalf("%s ExplainQueryPlan: %v", tc.name, err)
		}
		if !plan.UsesIndex {
			t.Fatalf("%s query did not use an index; plan details: %v", tc.name, plan.Details)
		}
	}
}

func TestIndexRebuiltWhenMissingStaleOrCorrupt(t *testing.T) {
	ctx := context.Background()
	w, dbPath, _ := seedMixedLedger(t)
	idxPath := w.IndexPath()
	if idxPath == "" {
		t.Fatal("IndexPath() returned empty")
	}
	if _, err := os.Stat(idxPath); err != nil {
		t.Fatalf("expected index file at %s: %v", idxPath, err)
	}

	// 1. Delete index file while writer is open; Query must rebuild it.
	if err := os.Remove(idxPath); err != nil {
		t.Fatalf("Remove index: %v", err)
	}
	res, err := w.Query(ctx, ledger.QueryFilter{Types: []string{"escalation"}})
	if err != nil {
		t.Fatalf("Query after delete: %v", err)
	}
	if len(res.Events) != 1 || res.Events[0].Seq != 2 {
		t.Fatalf("Query after delete got %+v, want seq 2", res.Events)
	}

	// 2. Make index stale (truncate event_index and rewind index_meta.head_seq).
	idxDB, err := sql.Open("sqlite", idxPath)
	if err != nil {
		t.Fatalf("open idxDB: %v", err)
	}
	if _, err := idxDB.Exec(`DELETE FROM event_index WHERE seq > 3; UPDATE index_meta SET head_seq = 3, head_hash = 'sha256:0000';`); err != nil {
		idxDB.Close()
		t.Fatalf("tamper index: %v", err)
	}
	idxDB.Close()

	res, err = w.Query(ctx, ledger.QueryFilter{Types: []string{"fallback"}})
	if err != nil {
		t.Fatalf("Query after stale index: %v", err)
	}
	if len(res.Events) != 1 || res.Events[0].Seq != 8 {
		t.Fatalf("Query after stale index got %+v, want seq 8", res.Events)
	}

	// 3. Corrupt index file on disk while closed, reopen ledger, verify rebuild.
	if err := w.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := os.WriteFile(idxPath, []byte("not a sqlite database"), 0o600); err != nil {
		t.Fatalf("corrupt index file: %v", err)
	}
	w2, err := ledger.Open(dbPath, "n-query-test")
	if err != nil {
		t.Fatalf("Reopen: %v", err)
	}
	defer w2.Close()

	res, err = w2.Query(ctx, ledger.QueryFilter{Actor: "admin"})
	if err != nil {
		t.Fatalf("Query after corrupt index: %v", err)
	}
	if len(res.Events) != 1 || res.Events[0].Seq != 4 {
		t.Fatalf("Query after corrupt index got %+v, want seq 4", res.Events)
	}

	// Ledger integrity remains intact.
	if err := w2.Verify(1); err != nil {
		t.Fatalf("Verify(1) after index rebuilds: %v", err)
	}
}
