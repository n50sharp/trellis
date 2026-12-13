package ledger_test

import (
	"context"
	"database/sql"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
)

type pageSummary struct {
	count int
	next  int64
}

func collectAllPages(t *testing.T, w *ledger.Writer, f ledger.QueryFilter, limit int) ([]ledger.Event, []pageSummary) {
	t.Helper()
	ctx := context.Background()
	effectiveLimit := limit
	if effectiveLimit <= 0 || effectiveLimit > ledger.DefaultMaxQueryLimit {
		effectiveLimit = ledger.DefaultMaxQueryLimit
	}

	var all []ledger.Event
	var pages []pageSummary
	cursor := int64(1)
	for {
		prevCursor := cursor
		evs, next, err := w.Page(ctx, f, cursor, limit)
		if err != nil {
			t.Fatalf("Page(%+v, cursor=%d, limit=%d): %v", f, cursor, limit, err)
		}
		if len(evs) > effectiveLimit {
			t.Fatalf("Page(%+v, cursor=%d, limit=%d) returned %d events > effectiveLimit %d", f, cursor, limit, len(evs), effectiveLimit)
		}
		pages = append(pages, pageSummary{count: len(evs), next: next})
		all = append(all, evs...)
		if next == 0 {
			break
		}
		if next <= prevCursor {
			t.Fatalf("Page(%+v, cursor=%d, limit=%d) non-advancing cursor: next=%d <= prevCursor=%d", f, cursor, limit, next, prevCursor)
		}
		if len(pages) > 1000 {
			t.Fatalf("Page(%+v) exceeded 1000 pages (infinite loop guard)", f)
		}
		cursor = next
	}
	return all, pages
}

func eventSeqs(evs []ledger.Event) []int64 {
	seqs := make([]int64, len(evs))
	for i, ev := range evs {
		seqs[i] = ev.Seq
	}
	return seqs
}

func goldenFilterSeqs(all []ledger.Event, pred func(ledger.Event) bool) []int64 {
	var seqs []int64
	for _, ev := range all {
		if pred(ev) {
			seqs = append(seqs, ev.Seq)
		}
	}
	return seqs
}

type readObs struct {
	source string
	rows   int
}

func TestPageIndexAndScanGolden(t *testing.T) {
	ctx := context.Background()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-local")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })

	const total = 1200
	for off := 0; off < total; off += 600 {
		batch := make([]ledger.Event, 0, 600)
		for i := off; i < off+600 && i < total; i++ {
			ev := ledger.Event{
				Kind:        "tool_call",
				AgentID:     "a-bulk",
				SessionID:   "s-bulk",
				Principal:   "core",
				Sensitivity: ledger.SensitivityPublic,
				Payload:     []byte(`{}`),
			}
			if i%100 == 0 {
				ev.Kind = "rare_kind"
				ev.AgentID = "a-rare"
				ev.SessionID = "s-rare"
				ev.Principal = "agent:a-rare"
			}
			batch = append(batch, ev)
		}
		if _, err := w.Append(ctx, batch); err != nil {
			t.Fatalf("Append(%d): %v", off, err)
		}
	}

	allRaw, err := w.Read(1, 0)
	if err != nil {
		t.Fatalf("Read(1, 0): %v", err)
	}
	if len(allRaw) != total {
		t.Fatalf("Read(1, 0) got %d events, want %d", len(allRaw), total)
	}

	var obs []readObs
	restore := ledger.SetReadObserver(func(source string, rows int) {
		obs = append(obs, readObs{source: source, rows: rows})
	})
	defer restore()

	// Fresh index: rare_kind with limit=5 -> 3 pages (5, 5, 2) with exact seqs and next cursors.
	wantRare := goldenFilterSeqs(allRaw, func(ev ledger.Event) bool { return ev.Kind == "rare_kind" })
	if len(wantRare) != 12 {
		t.Fatalf("golden rare count = %d, want 12", len(wantRare))
	}

	obs = nil
	rareEvs, rarePages := collectAllPages(t, w, ledger.QueryFilter{Types: []string{"rare_kind"}}, 5)
	if !reflect.DeepEqual(eventSeqs(rareEvs), wantRare) {
		t.Fatalf("rare_kind seqs = %v, want %v", eventSeqs(rareEvs), wantRare)
	}
	wantPages := []pageSummary{
		{count: 5, next: wantRare[4] + 1},
		{count: 5, next: wantRare[9] + 1},
		{count: 2, next: 0},
	}
	if !reflect.DeepEqual(rarePages, wantPages) {
		t.Fatalf("rare_kind pages = %+v, want %+v", rarePages, wantPages)
	}
	if len(obs) == 0 {
		t.Fatal("expected read observer calls for rare_kind")
	}
	for i, o := range obs {
		if o.source != "index" {
			t.Fatalf("fresh index rare_kind obs[%d] = %+v, want source=\"index\"", i, o)
		}
	}

	// Other indexed and identity filters match golden w.Read(1, 0) filtered seqs.
	cases := []struct {
		name      string
		filter    ledger.QueryFilter
		pred      func(ledger.Event) bool
		wantIndex bool
	}{
		{
			name:      "SessionID",
			filter:    ledger.QueryFilter{SessionID: "s-rare"},
			pred:      func(ev ledger.Event) bool { return ev.SessionID == "s-rare" },
			wantIndex: true,
		},
		{
			name:      "AgentIDs",
			filter:    ledger.QueryFilter{AgentIDs: []string{"a-rare", "agent:a-rare"}},
			pred:      func(ev ledger.Event) bool { return ev.AgentID == "a-rare" || ev.AgentID == "agent:a-rare" },
			wantIndex: true,
		},
		{
			name:   "PrincipalOrAgent",
			filter: ledger.QueryFilter{PrincipalOrAgent: []string{"a-rare", "agent:a-rare"}},
			pred: func(ev ledger.Event) bool {
				return ev.AgentID == "a-rare" || ev.AgentID == "agent:a-rare" ||
					ev.Principal == "a-rare" || ev.Principal == "agent:a-rare"
			},
		},
		{
			name:   "Actor",
			filter: ledger.QueryFilter{Actor: "agent:a-rare"},
			pred:   func(ev ledger.Event) bool { return ev.Principal == "agent:a-rare" },
		},
	}
	for _, tc := range cases {
		obs = nil
		gotEvs, _ := collectAllPages(t, w, tc.filter, 5)
		wantSeqs := goldenFilterSeqs(allRaw, tc.pred)
		if !reflect.DeepEqual(eventSeqs(gotEvs), wantSeqs) {
			t.Fatalf("%s seqs = %v, want %v", tc.name, eventSeqs(gotEvs), wantSeqs)
		}
		if tc.wantIndex {
			if len(obs) == 0 {
				t.Fatalf("%s: expected read observer calls", tc.name)
			}
			for i, o := range obs {
				if o.source != "index" {
					t.Fatalf("%s obs[%d] = %+v, want source=\"index\"", tc.name, i, o)
				}
			}
		}
	}

	// Empty filter uses scan.
	obs = nil
	allPaged, emptyPages := collectAllPages(t, w, ledger.QueryFilter{}, 0)
	if !reflect.DeepEqual(eventSeqs(allPaged), eventSeqs(allRaw)) {
		t.Fatalf("empty filter returned %d events, want %d", len(allPaged), len(allRaw))
	}
	if len(emptyPages) != 3 || emptyPages[0].count != 500 || emptyPages[1].count != 500 || emptyPages[2].count != 200 {
		t.Fatalf("empty filter pages = %+v", emptyPages)
	}
	if len(obs) == 0 {
		t.Fatal("expected read observer calls for empty filter")
	}
	for i, o := range obs {
		if o.source != "scan" {
			t.Fatalf("empty filter obs[%d] = %+v, want source=\"scan\"", i, o)
		}
	}

	// Since > Until returns an error.
	t1 := time.Date(2026, 11, 25, 1, 0, 0, 0, time.UTC)
	t2 := t1.Add(time.Second)
	if _, _, err := w.Page(ctx, ledger.QueryFilter{Since: &t2, Until: &t1}, 1, 10); err == nil {
		t.Fatal("expected error when Since > Until, got nil")
	}

	// Make index stale and verify fallback to scan produces exact same events and next cursors.
	idxDB, err := sql.Open("sqlite", w.IndexPath())
	if err != nil {
		t.Fatalf("sql.Open index: %v", err)
	}
	if _, err := idxDB.Exec(`UPDATE index_meta SET head_seq = head_seq - 1`); err != nil {
		_ = idxDB.Close()
		t.Fatalf("make index stale: %v", err)
	}
	_ = idxDB.Close()

	obs = nil
	scanEvs, scanPages := collectAllPages(t, w, ledger.QueryFilter{Types: []string{"rare_kind"}}, 5)
	if !reflect.DeepEqual(scanEvs, rareEvs) {
		t.Fatalf("stale index scan events differ from index mode")
	}
	if !reflect.DeepEqual(scanPages, rarePages) {
		t.Fatalf("stale index scan pages = %+v, want %+v", scanPages, rarePages)
	}
	scan500Count := 0
	for i, o := range obs {
		if o.source != "scan" {
			t.Fatalf("stale index obs[%d] = %+v, want source=\"scan\"", i, o)
		}
		if o.rows == ledger.DefaultMaxQueryLimit {
			scan500Count++
		}
	}
	if scan500Count < 2 {
		t.Fatalf("stale index expected multiple 500-row scan fetches, got obs=%+v", obs)
	}
}

func TestPage500Cap(t *testing.T) {
	ctx := context.Background()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-cap")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })

	batch := make([]ledger.Event, 520)
	for i := range batch {
		batch[i] = ledger.Event{
			Kind:        "cap_ev",
			Principal:   "core",
			Sensitivity: ledger.SensitivityPublic,
			Payload:     []byte(`{}`),
		}
	}
	if _, err := w.Append(ctx, batch); err != nil {
		t.Fatalf("Append: %v", err)
	}

	var obs []readObs
	restore := ledger.SetReadObserver(func(source string, rows int) {
		obs = append(obs, readObs{source: source, rows: rows})
	})
	defer restore()

	checkTwoPages := func(name string, f ledger.QueryFilter, limit int, wantSource string) {
		t.Helper()
		obs = nil
		p1, next1, err := w.Page(ctx, f, 1, limit)
		if err != nil {
			t.Fatalf("%s page1: %v", name, err)
		}
		if len(p1) != ledger.DefaultMaxQueryLimit || next1 != 501 {
			t.Fatalf("%s page1 got len=%d next=%d, want len=%d next=501", name, len(p1), next1, ledger.DefaultMaxQueryLimit)
		}
		p2, next2, err := w.Page(ctx, f, next1, limit)
		if err != nil {
			t.Fatalf("%s page2: %v", name, err)
		}
		if len(p2) != 20 || next2 != 0 {
			t.Fatalf("%s page2 got len=%d next=%d, want len=20 next=0", name, len(p2), next2)
		}
		if len(obs) == 0 {
			t.Fatalf("%s: expected read observer calls", name)
		}
		for i, o := range obs {
			if o.source != wantSource {
				t.Fatalf("%s obs[%d] = %+v, want source=%q", name, i, o, wantSource)
			}
		}
	}

	fCap := ledger.QueryFilter{Types: []string{"cap_ev"}}
	checkTwoPages("index limit=0", fCap, 0, "index")
	checkTwoPages("index limit=9999", fCap, 9999, "index")
	checkTwoPages("scan empty filter limit=0", ledger.QueryFilter{}, 0, "scan")
	checkTwoPages("scan empty filter limit=9999", ledger.QueryFilter{}, 9999, "scan")

	// Also verify 500 cap on filtered scan when index is stale.
	idxDB, err := sql.Open("sqlite", w.IndexPath())
	if err != nil {
		t.Fatalf("sql.Open index: %v", err)
	}
	if _, err := idxDB.Exec(`UPDATE index_meta SET head_seq = head_seq - 1`); err != nil {
		_ = idxDB.Close()
		t.Fatalf("make index stale: %v", err)
	}
	_ = idxDB.Close()

	checkTwoPages("stale scan limit=0", fCap, 0, "scan")
	checkTwoPages("stale scan limit=9999", fCap, 9999, "scan")
}

func TestPageImportedAndNodeID(t *testing.T) {
	ctx := context.Background()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-local")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })

	if _, err := w.Append(ctx, []ledger.Event{
		{Kind: "local", Principal: "core", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{"n":1}`)},
		{Kind: "local", Principal: "core", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{"n":2}`)},
	}); err != nil {
		t.Fatalf("Append local: %v", err)
	}

	if err := w.Import(ctx, "m-1", []ledger.Event{
		{NodeID: "m-1", Seq: 1, EventID: "m1-1", TS: "2026-11-25T00:00:01Z", Kind: "pane_action", Principal: "core", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "p0", Hash: "h1"},
		{NodeID: "m-1", Seq: 2, EventID: "m1-2", TS: "2026-11-25T00:00:02Z", Kind: "task_done", Principal: "core", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "h1", Hash: "h2"},
	}); err != nil {
		t.Fatalf("Import m-1 batch 1: %v", err)
	}
	if err := w.Import(ctx, "m-2", []ledger.Event{
		{NodeID: "m-2", Seq: 1, EventID: "m2-1", TS: "2026-11-25T00:00:03Z", Kind: "task_done", Principal: "core", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "p0", Hash: "h3"},
	}); err != nil {
		t.Fatalf("Import m-2: %v", err)
	}
	if err := w.Import(ctx, "m-1", []ledger.Event{
		{NodeID: "m-1", Seq: 3, EventID: "m1-3", TS: "2026-11-25T00:00:04Z", Kind: "task_done", Principal: "core", Sensitivity: ledger.SensitivityPublic, Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "h2", Hash: "h4"},
	}); err != nil {
		t.Fatalf("Import m-1 batch 2: %v", err)
	}

	// Imported: true with limit=2 pages in arrival order (ImportSeq strictly increasing).
	p1, next1, err := w.Page(ctx, ledger.QueryFilter{Imported: true}, 1, 2)
	if err != nil {
		t.Fatalf("Imported page1: %v", err)
	}
	if len(p1) != 2 || next1 != p1[1].ImportSeq+1 {
		t.Fatalf("Imported page1 len=%d next=%d, want len=2 next=%d (p1=%+v)", len(p1), next1, p1[1].ImportSeq+1, p1)
	}
	p2, next2, err := w.Page(ctx, ledger.QueryFilter{Imported: true}, next1, 2)
	if err != nil {
		t.Fatalf("Imported page2: %v", err)
	}
	if len(p2) != 2 || next2 != 0 {
		t.Fatalf("Imported page2 len=%d next=%d, want len=2 next=0", len(p2), next2)
	}
	importedAll := append(p1, p2...)
	wantOrder := []struct {
		node string
		seq  int64
		kind string
	}{
		{"m-1", 1, "pane_action"},
		{"m-1", 2, "task_done"},
		{"m-2", 1, "task_done"},
		{"m-1", 3, "task_done"},
	}
	for i, ev := range importedAll {
		if ev.Imported != 1 || ev.NodeID != wantOrder[i].node || ev.Seq != wantOrder[i].seq || ev.Kind != wantOrder[i].kind {
			t.Fatalf("imported[%d] = %+v, want %+v", i, ev, wantOrder[i])
		}
		if ev.ImportSeq <= 0 || (i > 0 && ev.ImportSeq <= importedAll[i-1].ImportSeq) {
			t.Fatalf("imported[%d].ImportSeq = %d not strictly increasing (prev=%d)", i, ev.ImportSeq, importedAll[i-1].ImportSeq)
		}
	}

	// Imported: true + NodeID + Types.
	m1Done, nextDone, err := w.Page(ctx, ledger.QueryFilter{Imported: true, NodeID: "m-1", Types: []string{"task_done"}}, 1, 10)
	if err != nil {
		t.Fatalf("Imported m-1 task_done: %v", err)
	}
	if nextDone != 0 || len(m1Done) != 2 {
		t.Fatalf("Imported m-1 task_done got len=%d next=%d, want len=2 next=0", len(m1Done), nextDone)
	}
	if m1Done[0].Seq != 2 || m1Done[1].Seq != 3 || m1Done[0].NodeID != "m-1" || m1Done[1].NodeID != "m-1" ||
		m1Done[0].ImportSeq <= 0 || m1Done[1].ImportSeq <= m1Done[0].ImportSeq {
		t.Fatalf("Imported m-1 task_done unexpected events: %+v", m1Done)
	}

	// NodeID: "m-1" with limit=2 pages by m-1's Seq (1, 2, 3), ImportSeq == 0.
	n1, nNext1, err := w.Page(ctx, ledger.QueryFilter{NodeID: "m-1"}, 1, 2)
	if err != nil {
		t.Fatalf("NodeID m-1 page1: %v", err)
	}
	if len(n1) != 2 || nNext1 != 3 || n1[0].Seq != 1 || n1[1].Seq != 2 || n1[0].ImportSeq != 0 || n1[1].ImportSeq != 0 {
		t.Fatalf("NodeID m-1 page1 got len=%d next=%d evs=%+v", len(n1), nNext1, n1)
	}
	n2, nNext2, err := w.Page(ctx, ledger.QueryFilter{NodeID: "m-1"}, nNext1, 2)
	if err != nil {
		t.Fatalf("NodeID m-1 page2: %v", err)
	}
	if len(n2) != 1 || nNext2 != 0 || n2[0].Seq != 3 || n2[0].ImportSeq != 0 {
		t.Fatalf("NodeID m-1 page2 got len=%d next=%d evs=%+v", len(n2), nNext2, n2)
	}

	// NodeID: w.NodeID() returns only the 2 local events (Imported == 0).
	loc, locNext, err := w.Page(ctx, ledger.QueryFilter{NodeID: w.NodeID()}, 1, 10)
	if err != nil {
		t.Fatalf("NodeID local: %v", err)
	}
	if locNext != 0 || len(loc) != 2 {
		t.Fatalf("NodeID local got len=%d next=%d, want len=2 next=0", len(loc), locNext)
	}
	for i, ev := range loc {
		if ev.Imported != 0 || ev.Kind != "local" || ev.NodeID != w.NodeID() || ev.ImportSeq != 0 {
			t.Fatalf("local[%d] = %+v", i, ev)
		}
	}
}
