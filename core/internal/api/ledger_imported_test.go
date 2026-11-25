package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
)

// e2e009 S4: ledger.read returns events replicated from a minion, with the minion's node_id and
// imported = 1, by default and alone with filter.node_id.
func TestLedgerReadReturnsImportedEvents(t *testing.T) {
	sock, _, w, cleanup := startTestServer(t, func(api.Peer) (string, error) { return "aux", nil })
	defer cleanup()
	if _, err := w.Append(context.Background(), []ledger.Event{{Kind: "local", Principal: "core", Sensitivity: ledger.SensitivityPublic}}); err != nil {
		t.Fatal(err)
	}
	if err := w.Import(context.Background(), []ledger.Event{
		{NodeID: "m-1", Seq: 1, EventID: "e1", TS: "2026-11-25T00:00:00Z", Kind: "pane_action", Principal: "core", Sensitivity: "internal", Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "p", Hash: "h1"},
		{NodeID: "m-1", Seq: 2, EventID: "e2", TS: "2026-11-25T00:00:01Z", Kind: "task_done", Principal: "core", Sensitivity: "internal", Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "h1", Hash: "h2"},
	}); err != nil {
		t.Fatal(err)
	}
	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	r := bufio.NewReader(conn)
	read := func(params map[string]any) []api.EventRecord {
		t.Helper()
		resp := sendRPC(t, conn, r, map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ledger.read", "params": params})
		if resp.Error != nil {
			t.Fatalf("ledger.read: %+v", resp.Error)
		}
		var out api.LedgerReadResult
		if err := json.Unmarshal(resp.Result, &out); err != nil {
			t.Fatal(err)
		}
		return out.Events
	}
	all := read(map[string]any{})
	if len(all) != 3 || all[0].Imported != 0 || all[1].NodeID != "m-1" || all[1].Imported != 1 || all[2].Kind != "task_done" {
		t.Fatalf("default read %+v", all)
	}
	only := read(map[string]any{"filter": map[string]any{"node_id": "m-1", "kinds": []string{"task_done"}}})
	if len(only) != 1 || only[0].Seq != 2 {
		t.Fatalf("node_id read %+v", only)
	}
	if one := read(map[string]any{"from_seq": 2, "filter": map[string]any{"node_id": "m-1"}}); len(one) != 1 {
		t.Fatalf("from_seq read %+v", one)
	}
}
