//go:build linux

// Review-rework tests for docs/spec/05-design.md section 2.2: ledger.append takes
// only {kind, session_id?, turn_id?, payload|blob_ref, sensitivity} (no caller
// node_id or imported), and ledger.read pages through the ledger in bounded reads
// (section 1: "limit at most 500") while filtering.
package api_test

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"sync/atomic"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
)

func TestAppendRejectsCallerNodeIDAndImported(t *testing.T) {
	var principal atomic.Value
	principal.Store("agent:a1")
	sock, _, w, cleanup := startTestServer(t, func(api.Peer) (string, error) {
		return principal.Load().(string), nil
	})
	defer cleanup()

	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	r := bufio.NewReader(conn)

	cases := []struct {
		name, principal string
		ev              map[string]any
	}{
		{"agent imported foreign node", "agent:a1", map[string]any{"kind": "x", "sensitivity": "public", "imported": 1, "node_id": "n-foreign"}},
		{"agent imported own node", "agent:a1", map[string]any{"kind": "x", "sensitivity": "public", "imported": 1}},
		{"agent foreign node_id", "agent:a1", map[string]any{"kind": "x", "sensitivity": "public", "node_id": "n-foreign"}},
		{"aux imported foreign node", "aux", map[string]any{"kind": "x", "sensitivity": "public", "imported": 1, "node_id": "n-foreign"}},
		{"aux own node_id", "aux", map[string]any{"kind": "x", "sensitivity": "public", "node_id": "n-test01"}},
	}
	for i, tc := range cases {
		principal.Store(tc.principal)
		resp := sendRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": i + 1, "method": "ledger.append",
			"params": map[string]any{"events": []any{tc.ev}},
		})
		if resp.Error == nil {
			t.Fatalf("%s: expected E_FORBIDDEN, got result %s", tc.name, resp.Result)
		}
		if resp.Error.Data.Code != errs.E_FORBIDDEN {
			t.Fatalf("%s: got code %q, want %q", tc.name, resp.Error.Data.Code, errs.E_FORBIDDEN)
		}
	}
	if seq, _ := w.Head(); seq != 0 {
		t.Fatalf("ledger head seq = %d after rejected appends, want 0", seq)
	}

	// A plain event without node_id/imported is still accepted.
	principal.Store("agent:a1")
	resp := sendRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0", "id": 100, "method": "ledger.append",
		"params": map[string]any{"events": []any{map[string]any{"kind": "x", "sensitivity": "public", "imported": 0}}},
	})
	if resp.Error != nil {
		t.Fatalf("plain append: %+v", resp.Error)
	}
}

func TestLedgerReadFiltersAcrossPages(t *testing.T) {
	var principal atomic.Value
	principal.Store("aux")
	sock, _, _, cleanup := startTestServer(t, func(api.Peer) (string, error) {
		return principal.Load().(string), nil
	})
	defer cleanup()

	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	r := bufio.NewReader(conn)

	// 1200 events of other agents (more than two read pages), then 3 for a1.
	const noise = 1200
	id := 0
	for b := 0; b < noise/200; b++ {
		evs := make([]any, 200)
		for i := range evs {
			evs[i] = map[string]any{"kind": "noise", "sensitivity": "public", "agent_id": "agent:other"}
		}
		id++
		if resp := sendRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": id, "method": "ledger.append",
			"params": map[string]any{"events": evs},
		}); resp.Error != nil {
			t.Fatalf("append noise: %+v", resp.Error)
		}
	}
	for i := 0; i < 3; i++ {
		id++
		if resp := sendRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": id, "method": "ledger.append",
			"params": map[string]any{"events": []any{map[string]any{
				"kind": "mine", "sensitivity": "public", "agent_id": "agent:a1",
				"payload": map[string]any{"n": i},
			}}},
		}); resp.Error != nil {
			t.Fatalf("append mine: %+v", resp.Error)
		}
	}

	read := func(params map[string]any) []api.EventRecord {
		t.Helper()
		id++
		resp := sendRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": id, "method": "ledger.read", "params": params,
		})
		if resp.Error != nil {
			t.Fatalf("ledger.read %v: %+v", params, resp.Error)
		}
		var out api.LedgerReadResult
		if err := json.Unmarshal(resp.Result, &out); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		return out.Events
	}

	// Agent a1 sees only its own events, found past the first pages.
	principal.Store("agent:a1")
	got := read(map[string]any{})
	if len(got) != 3 {
		t.Fatalf("agent read: got %d events, want 3", len(got))
	}
	for i, ev := range got {
		if ev.Kind != "mine" || ev.Seq != int64(noise+1+i) {
			t.Fatalf("agent read[%d] = kind %q seq %d, want mine seq %d", i, ev.Kind, ev.Seq, noise+1+i)
		}
	}
	if got := read(map[string]any{"limit": 2}); len(got) != 2 || got[1].Seq != noise+2 {
		t.Fatalf("agent read limit 2: got %d events", len(got))
	}
	if got := read(map[string]any{"from_seq": noise + 2}); len(got) != 2 || got[0].Seq != noise+2 {
		t.Fatalf("agent read from_seq: got %+v", got)
	}

	// Aux kind filter: a result spanning a page boundary is capped at the limit.
	principal.Store("aux")
	noiseEvs := read(map[string]any{"from_seq": 400, "filter": map[string]any{"kinds": []string{"noise"}}})
	if len(noiseEvs) != api.MaxReadLimit {
		t.Fatalf("aux noise read: got %d, want %d", len(noiseEvs), api.MaxReadLimit)
	}
	for i, ev := range noiseEvs {
		if ev.Seq != int64(400+i) {
			t.Fatalf("aux noise read[%d] seq = %d, want %d (%s)", i, ev.Seq, 400+i, fmt.Sprint(ev.Kind))
		}
	}
	if got := read(map[string]any{"filter": map[string]any{"kinds": []string{"mine"}}}); len(got) != 3 {
		t.Fatalf("aux mine read: got %d, want 3", len(got))
	}
	if got := read(map[string]any{"filter": map[string]any{"kinds": []string{"absent"}}}); len(got) != 0 {
		t.Fatalf("aux absent read: got %d, want 0", len(got))
	}
}
