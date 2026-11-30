// R82-C2 (v0.11.1): Writer.ReadIndexed finds filtered events through the sidecar index.
package ledger_test

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/ledger"
)

func seedBig(t *testing.T, n int, every int) (*ledger.Writer, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ledger.db")
	w, err := ledger.Open(path, "n-r82")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	for off := 0; off < n; off += 1000 {
		var evs []ledger.Event
		for i := off; i < off+1000 && i < n; i++ {
			e := ledger.Event{AgentID: "a-bulk", SessionID: "s-bulk", Kind: "tool_call", Principal: "core", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{}`)}
			if i%every == 0 {
				e.Kind, e.AgentID, e.SessionID = "rare_kind", "a-rare", "s-rare"
			}
			evs = append(evs, e)
		}
		if _, err := w.Append(context.Background(), evs); err != nil {
			t.Fatal(err)
		}
	}
	return w, path
}

func TestReadIndexedMatchesScan(t *testing.T) {
	ctx := context.Background()
	w, _ := seedBig(t, 3000, 150) // 20 rare events
	res, ok, err := w.ReadIndexed(ctx, ledger.QueryFilter{Types: []string{"rare_kind"}}, 1, 500)
	if err != nil || !ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	var want []int64
	all, _ := w.Read(1, 0)
	for _, ev := range all {
		if ev.Kind == "rare_kind" {
			want = append(want, ev.Seq)
		}
	}
	if len(res.Events) != 20 || len(want) != 20 || res.HasMore {
		t.Fatalf("got %d events (more=%v), want 20", len(res.Events), res.HasMore)
	}
	for i, ev := range res.Events {
		if ev.Seq != want[i] || ev.Kind != "rare_kind" || ev.Hash == "" {
			t.Fatalf("event %d = %+v, want seq %d", i, ev, want[i])
		}
	}
	// from_seq and limit with a continuation flag.
	part, ok, _ := w.ReadIndexed(ctx, ledger.QueryFilter{SessionID: "s-rare"}, want[5], 3)
	if !ok || len(part.Events) != 3 || part.Events[0].Seq != want[5] || !part.HasMore {
		t.Fatalf("part %+v ok=%v", part, ok)
	}
	// agent ids: both spellings.
	two, ok, _ := w.ReadIndexed(ctx, ledger.QueryFilter{AgentIDs: []string{"a-rare", "agent:a-rare"}}, 1, 500)
	if !ok || len(two.Events) != 20 {
		t.Fatalf("agent read %d ok=%v", len(two.Events), ok)
	}
}

func TestReadIndexedNeedsAnIndexedFieldAndAFreshIndex(t *testing.T) {
	ctx := context.Background()
	w, path := seedBig(t, 600, 100)
	if _, ok, _ := w.ReadIndexed(ctx, ledger.QueryFilter{}, 1, 500); ok {
		t.Fatal("no indexed field must fall back to the page scan")
	}
	if _, ok, _ := w.ReadIndexed(ctx, ledger.QueryFilter{Types: []string{"rare_kind"}}, 1, 500); !ok {
		t.Fatal("fresh index must be used")
	}
	// Close and reopen: an index file this process has not opened yet is opened, not rebuilt.
	_ = w.Close()
	w2, err := ledger.Open(path, "n-r82")
	if err != nil {
		t.Fatal(err)
	}
	defer w2.Close()
	if _, ok, _ := w2.ReadIndexed(ctx, ledger.QueryFilter{Types: []string{"rare_kind"}}, 1, 500); !ok {
		t.Fatal("index from the previous run is in sync and must be used")
	}
	// An index whose head is behind the ledger head is not used: the caller scans instead.
	db, err := sql.Open("sqlite", w2.IndexPath())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`UPDATE index_meta SET head_seq = head_seq - 1`); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := w2.ReadIndexed(ctx, ledger.QueryFilter{Types: []string{"rare_kind"}}, 1, 500); ok {
		t.Fatal("stale index must fall back to the page scan")
	}
}
