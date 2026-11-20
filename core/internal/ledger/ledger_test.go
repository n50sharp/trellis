// Tests for core/internal/ledger (docs/spec/05-design.md section 3.1, docs/spec/01-prd.md E08-S01).
package ledger_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
)

func TestAppendReadHeadAndVerify(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	nodeID := "n-01J00000000000000000000001"

	w, err := ledger.Open(dbPath, nodeID)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()

	seq, headHash := w.Head()
	if seq != 0 {
		t.Fatalf("empty Head seq = %d, want 0", seq)
	}
	wantGenesis := ledger.GenesisHash(nodeID)
	if headHash != wantGenesis {
		t.Fatalf("empty Head hash = %q, want %q", headHash, wantGenesis)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("empty Verify: %v", err)
	}

	batch1 := []ledger.Event{
		{
			AgentID:     "a-coder",
			SessionID:   "s-1",
			TurnID:      "t-1",
			Kind:        "user_msg",
			Principal:   "aux",
			Sensitivity: ledger.SensitivityPublic,
			Payload:     []byte(`{"text":"hello"}`),
		},
		{
			AgentID:     "a-coder",
			SessionID:   "s-1",
			TurnID:      "t-1",
			Kind:        "assistant_msg",
			Principal:   "aux",
			Sensitivity: ledger.SensitivityInternal,
			KeyID:       "k-sess-1",
			Payload:     []byte(`{"text":"world"}`),
		},
	}

	r1, err := w.Append(ctx, batch1)
	if err != nil {
		t.Fatalf("Append batch1: %v", err)
	}
	if len(r1) != 2 {
		t.Fatalf("len(r1) = %d, want 2", len(r1))
	}
	if r1[0].Seq != 1 || r1[1].Seq != 2 {
		t.Fatalf("unexpected seqs: %+v", r1)
	}
	if r1[0].EventID == "" || r1[1].EventID == "" || r1[0].EventID == r1[1].EventID {
		t.Fatalf("invalid event_ids: %+v", r1)
	}
	for i, r := range r1 {
		if len(r.EventID) != 36 || r.EventID[14] != '7' {
			t.Fatalf("r1[%d].EventID = %q is not UUIDv7", i, r.EventID)
		}
		if _, err := time.Parse(time.RFC3339Nano, r.TS); err != nil {
			t.Fatalf("r1[%d].TS = %q is not RFC3339Nano: %v", i, r.TS, err)
		}
	}

	// Verify all six ledger.db tables from docs/spec/05-design.md section 3.1 exist.
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("sql.Open check tables: %v", err)
	}
	for _, tbl := range []string{"events", "session_keys", "blobs", "outbox", "launches", "repl_cursor"} {
		var name string
		if err := rawDB.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&name); err != nil {
			rawDB.Close()
			t.Fatalf("expected table %q in ledger.db: %v", tbl, err)
		}
	}
	rawDB.Close()

	batch2 := []ledger.Event{
		{
			Kind:        "tool_result",
			Principal:   "agent:a-coder",
			Sensitivity: ledger.SensitivitySecret,
			BlobRef:     "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			PayloadHash: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		},
	}
	r2, err := w.Append(ctx, batch2)
	if err != nil {
		t.Fatalf("Append batch2: %v", err)
	}
	if len(r2) != 1 || r2[0].Seq != 3 {
		t.Fatalf("unexpected r2: %+v", r2)
	}

	seq, headHash = w.Head()
	if seq != 3 || headHash != r2[0].Hash {
		t.Fatalf("Head() = (%d, %q), want (3, %q)", seq, headHash, r2[0].Hash)
	}

	if err := w.Verify(1); err != nil {
		t.Fatalf("Verify(1): %v", err)
	}
	if err := w.Verify(2); err != nil {
		t.Fatalf("Verify(2): %v", err)
	}

	events, err := w.Read(1, 10)
	if err != nil {
		t.Fatalf("Read(1, 10): %v", err)
	}
	if len(events) != 3 {
		t.Fatalf("len(events) = %d, want 3", len(events))
	}
	if events[0].PrevHash != wantGenesis {
		t.Fatalf("events[0].PrevHash = %q, want %q", events[0].PrevHash, wantGenesis)
	}
	if events[1].PrevHash != events[0].Hash {
		t.Fatalf("events[1].PrevHash = %q, want %q", events[1].PrevHash, events[0].Hash)
	}
	if events[2].PrevHash != events[1].Hash {
		t.Fatalf("events[2].PrevHash = %q, want %q", events[2].PrevHash, events[1].Hash)
	}

	page, err := w.Read(2, 1)
	if err != nil {
		t.Fatalf("Read(2, 1): %v", err)
	}
	if len(page) != 1 || page[0].Seq != 2 {
		t.Fatalf("Read(2, 1) = %+v, want seq 2", page)
	}

	// Invalid sensitivity must fail and not advance Head.
	_, err = w.Append(ctx, []ledger.Event{
		{
			Kind:        "user_msg",
			Principal:   "aux",
			Sensitivity: "top-secret",
			Payload:     []byte(`{}`),
		},
	})
	if err == nil {
		t.Fatalf("expected error for invalid sensitivity")
	}
	seqAfter, _ := w.Head()
	if seqAfter != 3 {
		t.Fatalf("Head seq after failed Append = %d, want 3", seqAfter)
	}
}

func TestReopenAndContinueChain(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	nodeID := "n-01J00000000000000000000002"

	w1, err := ledger.Open(dbPath, nodeID)
	if err != nil {
		t.Fatalf("Open 1: %v", err)
	}
	r1, err := w1.Append(ctx, []ledger.Event{
		{Kind: "user_msg", Principal: "aux", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{"n":1}`)},
		{Kind: "assistant_msg", Principal: "aux", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{"n":2}`)},
	})
	if err != nil {
		t.Fatalf("Append 1: %v", err)
	}
	if err := w1.Close(); err != nil {
		t.Fatalf("Close 1: %v", err)
	}

	w2, err := ledger.Open(dbPath, nodeID)
	if err != nil {
		t.Fatalf("Open 2: %v", err)
	}
	defer w2.Close()

	seq, hash := w2.Head()
	if seq != 2 || hash != r1[1].Hash {
		t.Fatalf("Head after reopen = (%d, %q), want (2, %q)", seq, hash, r1[1].Hash)
	}

	r2, err := w2.Append(ctx, []ledger.Event{
		{Kind: "tool_call", Principal: "aux", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"n":3}`)},
		{Kind: "tool_result", Principal: "aux", Sensitivity: ledger.SensitivityInternal, Payload: []byte(`{"n":4}`)},
	})
	if err != nil {
		t.Fatalf("Append 2: %v", err)
	}
	if r2[0].Seq != 3 || r2[0].PrevHash != r1[1].Hash {
		t.Fatalf("chain broken after reopen: got seq=%d prev=%q, want seq=3 prev=%q", r2[0].Seq, r2[0].PrevHash, r1[1].Hash)
	}

	if err := w2.Verify(1); err != nil {
		t.Fatalf("Verify after reopen: %v", err)
	}
}

func TestTamperEveryColumnFailsAtExactSeq(t *testing.T) {
	ctx := context.Background()
	nodeID := "n-01J00000000000000000000003"

	cases := []struct {
		name string
		sql  string
		args []any
		seq  int64
	}{
		{name: "seq_high", sql: "UPDATE events SET seq = 99 WHERE seq = 3", seq: 3},
		{name: "seq_zero_last", sql: "UPDATE events SET seq = 0 WHERE seq = 5", seq: 5},
		{name: "event_id", sql: "UPDATE events SET event_id = '00000000-0000-7000-8000-000000000000' WHERE seq = 3", seq: 3},
		{name: "node_id", sql: "UPDATE events SET node_id = 'n-tampered' WHERE seq = 3", seq: 3},
		{name: "ts", sql: "UPDATE events SET ts = '2020-01-01T00:00:00Z' WHERE seq = 3", seq: 3},
		{name: "agent_id", sql: "UPDATE events SET agent_id = 'a-tampered' WHERE seq = 3", seq: 3},
		{name: "session_id", sql: "UPDATE events SET session_id = 's-tampered' WHERE seq = 3", seq: 3},
		{name: "turn_id", sql: "UPDATE events SET turn_id = 't-tampered' WHERE seq = 3", seq: 3},
		{name: "kind", sql: "UPDATE events SET kind = 'tampered_kind' WHERE seq = 3", seq: 3},
		{name: "principal", sql: "UPDATE events SET principal = 'agent:tampered' WHERE seq = 3", seq: 3},
		{name: "sensitivity", sql: "UPDATE events SET sensitivity = 'secret' WHERE seq = 3", seq: 3},
		{name: "key_id", sql: "UPDATE events SET key_id = 'k-tampered' WHERE seq = 3", seq: 3},
		{name: "payload_ct", sql: "UPDATE events SET payload_ct = ? WHERE seq = 3", args: []any{[]byte("tampered-bytes")}, seq: 3},
		{name: "blob_ref", sql: "UPDATE events SET blob_ref = 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' WHERE seq = 3", seq: 3},
		{name: "payload_hash", sql: "UPDATE events SET payload_hash = 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' WHERE seq = 3", seq: 3},
		{name: "prev_hash", sql: "UPDATE events SET prev_hash = 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' WHERE seq = 3", seq: 3},
		{name: "hash", sql: "UPDATE events SET hash = 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' WHERE seq = 3", seq: 3},
		{name: "imported", sql: "UPDATE events SET imported = 1 WHERE seq = 3", seq: 3},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dbPath := filepath.Join(t.TempDir(), "ledger.db")
			w, err := ledger.Open(dbPath, nodeID)
			if err != nil {
				t.Fatalf("Open: %v", err)
			}
			defer w.Close()

			var batch []ledger.Event
			for i := 1; i <= 5; i++ {
				batch = append(batch, ledger.Event{
					AgentID:     "a-1",
					SessionID:   "s-1",
					TurnID:      fmt.Sprintf("t-%d", i),
					Kind:        "user_msg",
					Principal:   "aux",
					Sensitivity: ledger.SensitivityPublic,
					KeyID:       "k-1",
					Payload:     []byte(fmt.Sprintf(`{"step":%d}`, i)),
				})
			}
			if _, err := w.Append(ctx, batch); err != nil {
				t.Fatalf("Append: %v", err)
			}

			rawDB, err := sql.Open("sqlite", dbPath)
			if err != nil {
				t.Fatalf("sql.Open: %v", err)
			}
			if _, err := rawDB.Exec(tc.sql, tc.args...); err != nil {
				rawDB.Close()
				t.Fatalf("rawDB.Exec(%q): %v", tc.sql, err)
			}
			rawDB.Close()

			err = w.Verify(1)
			if err == nil {
				t.Fatalf("Verify(1) succeeded after tampering %s, expected error at seq %d", tc.name, tc.seq)
			}
			var verr *ledger.VerifyError
			if !errors.As(err, &verr) {
				t.Fatalf("Verify error type = %T (%v), want *ledger.VerifyError", err, err)
			}
			if verr.Seq != tc.seq {
				t.Fatalf("VerifyError.Seq = %d, want %d (err: %v)", verr.Seq, tc.seq, err)
			}
		})
	}
}

func TestDeleteRowFailsVerify(t *testing.T) {
	ctx := context.Background()
	nodeID := "n-01J00000000000000000000004"

	for _, delSeq := range []int64{1, 3, 5} {
		t.Run(fmt.Sprintf("delete_seq_%d", delSeq), func(t *testing.T) {
			dbPath := filepath.Join(t.TempDir(), "ledger.db")
			w, err := ledger.Open(dbPath, nodeID)
			if err != nil {
				t.Fatalf("Open: %v", err)
			}
			defer w.Close()

			var batch []ledger.Event
			for i := 1; i <= 5; i++ {
				batch = append(batch, ledger.Event{
					Kind:        "user_msg",
					Principal:   "aux",
					Sensitivity: ledger.SensitivityPublic,
					Payload:     []byte(fmt.Sprintf(`{"i":%d}`, i)),
				})
			}
			if _, err := w.Append(ctx, batch); err != nil {
				t.Fatalf("Append: %v", err)
			}

			rawDB, err := sql.Open("sqlite", dbPath)
			if err != nil {
				t.Fatalf("sql.Open: %v", err)
			}
			if _, err := rawDB.Exec("DELETE FROM events WHERE seq = ?", delSeq); err != nil {
				rawDB.Close()
				t.Fatalf("DELETE seq %d: %v", delSeq, err)
			}
			rawDB.Close()

			err = w.Verify(1)
			if err == nil {
				t.Fatalf("Verify(1) succeeded after deleting seq %d", delSeq)
			}
			var verr *ledger.VerifyError
			if !errors.As(err, &verr) {
				t.Fatalf("Verify error = %T (%v), want *ledger.VerifyError", err, err)
			}
			if verr.Seq != delSeq {
				t.Fatalf("VerifyError.Seq = %d, want %d (err: %v)", verr.Seq, delSeq, err)
			}
		})
	}
}

func TestAppendAndVerify10kUnder5s(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	nodeID := "n-01J00000000000000000000005"

	w, err := ledger.Open(dbPath, nodeID)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()

	const total = 10000
	batch := make([]ledger.Event, total)
	for i := 0; i < total; i++ {
		batch[i] = ledger.Event{
			AgentID:     "a-bench",
			SessionID:   "s-bench",
			Kind:        "tool_call",
			Principal:   "aux",
			Sensitivity: ledger.SensitivityPublic,
			Payload:     []byte(`{"tool":"fs.read","args":{"path":"README.md"}}`),
		}
	}

	start := time.Now()
	receipts, err := w.Append(ctx, batch)
	if err != nil {
		t.Fatalf("Append 10k: %v", err)
	}
	if len(receipts) != total {
		t.Fatalf("len(receipts) = %d, want %d", len(receipts), total)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("Verify 10k: %v", err)
	}
	elapsed := time.Since(start)
	if elapsed >= 5*time.Second {
		t.Fatalf("10k append + verify took %v, want < 5s", elapsed)
	}
}

func TestConcurrentAppend8GoroutinesGapless(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	nodeID := "n-01J00000000000000000000006"

	w, err := ledger.Open(dbPath, nodeID)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()

	const (
		goroutines    = 8
		batchesPerG   = 25
		eventsPerCall = 4
		totalEvents   = goroutines * batchesPerG * eventsPerCall
	)

	var wg sync.WaitGroup
	errCh := make(chan error, goroutines*batchesPerG)

	for g := 0; g < goroutines; g++ {
		wg.Add(1)
		go func(gID int) {
			defer wg.Done()
			for b := 0; b < batchesPerG; b++ {
				batch := make([]ledger.Event, eventsPerCall)
				for e := 0; e < eventsPerCall; e++ {
					batch[e] = ledger.Event{
						AgentID:     fmt.Sprintf("a-%d", gID),
						Kind:        "user_msg",
						Principal:   "aux",
						Sensitivity: ledger.SensitivityPublic,
						Payload:     []byte(fmt.Sprintf(`{"g":%d,"b":%d,"e":%d}`, gID, b, e)),
					}
				}
				if _, err := w.Append(ctx, batch); err != nil {
					errCh <- err
					return
				}
			}
		}(g)
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent Append error: %v", err)
	}

	seq, _ := w.Head()
	if seq != totalEvents {
		t.Fatalf("Head seq = %d, want %d", seq, totalEvents)
	}

	if err := w.Verify(1); err != nil {
		t.Fatalf("Verify after concurrent Append: %v", err)
	}

	events, err := w.Read(1, totalEvents+10)
	if err != nil {
		t.Fatalf("Read all: %v", err)
	}
	if len(events) != totalEvents {
		t.Fatalf("len(events) = %d, want %d", len(events), totalEvents)
	}

	expectedPrev := ledger.GenesisHash(nodeID)
	for i, ev := range events {
		wantSeq := int64(i + 1)
		if ev.Seq != wantSeq {
			t.Fatalf("event[%d].Seq = %d, want %d", i, ev.Seq, wantSeq)
		}
		if ev.PrevHash != expectedPrev {
			t.Fatalf("event[%d].PrevHash = %q, want %q", i, ev.PrevHash, expectedPrev)
		}
		expectedPrev = ev.Hash
	}
}
