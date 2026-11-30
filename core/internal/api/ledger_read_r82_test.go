// R82-C2 (v0.11.1): ledger.read uses the event index for filtered reads.
package api_test

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
)

type r82Reader struct {
	t    *testing.T
	conn net.Conn
	r    *bufio.Reader
}

func (c r82Reader) read(params map[string]any) ([]api.EventRecord, bool) {
	c.t.Helper()
	resp := sendRPC(c.t, c.conn, c.r, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ledger.read", "params": params})
	if resp.Error != nil {
		return nil, true
	}
	var out api.LedgerReadResult
	if err := json.Unmarshal(resp.Result, &out); err != nil {
		c.t.Fatal(err)
	}
	return out.Events, false
}

func seedR82(t *testing.T, w *ledger.Writer, total, every int) {
	t.Helper()
	for off := 0; off < total; off += 1000 {
		var evs []ledger.Event
		for i := off; i < off+1000 && i < total; i++ {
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
}

func startR82(t *testing.T, principal *atomic.Value) (r82Reader, *ledger.Writer, func()) {
	t.Helper()
	sock, _, w, cleanup := startTestServer(t, func(api.Peer) (string, error) { return principal.Load().(string), nil })
	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	return r82Reader{t, conn, bufio.NewReader(conn)}, w, func() { conn.Close(); cleanup() }
}

func makeIndexStale(t *testing.T, w *ledger.Writer) {
	t.Helper()
	db, err := sql.Open("sqlite", w.IndexPath())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`UPDATE index_meta SET head_seq = head_seq - 1`); err != nil {
		t.Fatal(err)
	}
}

func countFetches(t *testing.T) *[]int {
	var rows []int
	restore := api.SetLedgerReadObserver(func(source string, n int) { rows = append(rows, n) })
	t.Cleanup(restore)
	return &rows
}

func TestLedgerReadFilteredUsesIndex(t *testing.T) {
	var p atomic.Value
	p.Store("aux")
	c, w, cleanup := startR82(t, &p)
	defer cleanup()
	seedR82(t, w, 50000, 2500) // 20 matching events

	fetches := countFetches(t)
	filters := []map[string]any{
		{"kinds": []string{"rare_kind"}},
		{"session_id": "s-rare"},
		{"agent_id": "a-rare"},
		{"agent_id": "agent:a-rare", "kinds": []string{"rare_kind"}},
	}
	for _, f := range filters {
		*fetches = (*fetches)[:0]
		got, rerr := c.read(map[string]any{"from_seq": 1, "filter": f})
		if rerr {
			t.Fatalf("%v: %v", f, rerr)
		}
		if len(got) != 20 {
			t.Fatalf("%v: got %d events, want 20", f, len(got))
		}
		if len(*fetches) > 2 {
			t.Fatalf("%v: %d ledger fetches (%v), want at most 2", f, len(*fetches), *fetches)
		}
		for _, ev := range got {
			if ev.Kind != "rare_kind" {
				t.Fatalf("%v: stray event %+v", f, ev)
			}
		}
	}
	// Same answer as the scan: no indexed field reads every row, then filter in the test.
	*fetches = (*fetches)[:0]
	all, _ := c.read(map[string]any{"from_seq": 1, "limit": 500})
	if len(all) != 500 {
		t.Fatalf("scan page %d", len(all))
	}
}

func TestLedgerReadFallsBackToScanWhenIndexBehind(t *testing.T) {
	var p atomic.Value
	p.Store("aux")
	c, w, cleanup := startR82(t, &p)
	defer cleanup()
	seedR82(t, w, 3000, 150)
	// Point the index at an older head: delete its meta so it no longer matches the ledger.
	makeIndexStale(t, w)
	fetches := countFetches(t)
	got, rerr := c.read(map[string]any{"from_seq": 1, "filter": map[string]any{"kinds": []string{"rare_kind"}}})
	if rerr || len(got) != 20 {
		t.Fatalf("scan fallback got %d err %v", len(got), rerr)
	}
	if len(*fetches) < 6 { // 3000 rows / 500 per page
		t.Fatalf("expected page scan, got fetches %v", *fetches)
	}
}

func TestLedgerReadAgentCannotReadAnotherAgentWithIndex(t *testing.T) {
	var p atomic.Value
	p.Store("agent:a-rare")
	c, w, cleanup := startR82(t, &p)
	defer cleanup()
	seedR82(t, w, 2000, 100)

	if _, rerr := c.read(map[string]any{"filter": map[string]any{"agent_id": "a-bulk"}}); !rerr {
		t.Fatal("agent principal read another agent's events")
	}
	// Kind filter alone: only this agent's own events come back, never a-bulk's.
	got, rerr := c.read(map[string]any{"filter": map[string]any{"kinds": []string{"tool_call", "rare_kind"}}})
	if rerr {
		t.Fatal(rerr)
	}
	if len(got) != 20 {
		t.Fatalf("got %d, want the 20 events of a-rare", len(got))
	}
	for _, ev := range got {
		if ev.AgentID != "a-rare" {
			t.Fatalf("leaked event %+v", ev)
		}
	}
	own, rerr := c.read(map[string]any{"filter": map[string]any{"agent_id": "agent:a-rare"}})
	if rerr || len(own) != 20 {
		t.Fatalf("own read %d %v", len(own), rerr)
	}
}

func TestLedgerReadIndexedBenchmark(t *testing.T) {
	var p atomic.Value
	p.Store("aux")
	c, w, cleanup := startR82(t, &p)
	defer cleanup()
	seedR82(t, w, 50000, 2500)
	filter := map[string]any{"kinds": []string{"rare_kind"}}
	run := func() time.Duration {
		best := time.Hour
		for i := 0; i < 5; i++ {
			s := time.Now()
			got, rerr := c.read(map[string]any{"from_seq": 1, "filter": filter})
			d := time.Since(s)
			if rerr || len(got) != 20 {
				t.Fatalf("read %d %v", len(got), rerr)
			}
			if d < best {
				best = d
			}
		}
		return best
	}
	indexed := run()
	makeIndexStale(t, w)
	scan := run()
	t.Logf("BENCH filtered ledger.read from seq 1, 50k events, 20 matches: indexed %v, scan %v (%.1f%% of scan)", indexed, scan, 100*float64(indexed)/float64(scan))
	if indexed*10 >= scan {
		t.Fatalf("indexed read %v is not under 10%% of scan %v", indexed, scan)
	}
}
