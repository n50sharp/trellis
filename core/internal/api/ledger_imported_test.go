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

// e2e009 S4: ledger.read returns events replicated from a minion, with the minion's fleet id as node_id
// and imported = 1, with filter.node_id (by the minion's seq) or filter.imported (arrival order, import_seq).
// A plain read returns only this node's own events, so a from_seq cursor never mixes seq spaces.
func TestLedgerReadReturnsImportedEvents(t *testing.T) {
	sock, _, w, cleanup := startTestServer(t, func(api.Peer) (string, error) { return "aux", nil })
	defer cleanup()
	if _, err := w.Append(context.Background(), []ledger.Event{{Kind: "local", Principal: "core", Sensitivity: ledger.SensitivityPublic}}); err != nil {
		t.Fatal(err)
	}
	if err := w.Import(context.Background(), "m-1", []ledger.Event{
		{NodeID: "n-local", Seq: 1, EventID: "e1", TS: "2026-11-25T00:00:00Z", Kind: "pane_action", Principal: "core", Sensitivity: "internal", Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "p", Hash: "h1"},
		{NodeID: "n-local", Seq: 2, EventID: "e2", TS: "2026-11-25T00:00:01Z", Kind: "task_done", Principal: "core", Sensitivity: "internal", Payload: []byte(`{}`), PayloadHash: "sha256:a", PrevHash: "h1", Hash: "h2"},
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
	if all := read(map[string]any{}); len(all) != 1 || all[0].Imported != 0 || all[0].Kind != "local" {
		t.Fatalf("default read %+v", all)
	}
	imp := read(map[string]any{"filter": map[string]any{"imported": true}})
	if len(imp) != 2 || imp[0].NodeID != "m-1" || imp[0].Imported != 1 || imp[1].Kind != "task_done" ||
		imp[0].ImportSeq <= 0 || imp[1].ImportSeq <= imp[0].ImportSeq {
		t.Fatalf("imported read %+v", imp)
	}
	if next := read(map[string]any{"from_seq": imp[0].ImportSeq + 1, "filter": map[string]any{"imported": true}}); len(next) != 1 || next[0].Seq != 2 {
		t.Fatalf("imported read after import_seq %d: %+v", imp[0].ImportSeq, next)
	}
	only := read(map[string]any{"filter": map[string]any{"node_id": "m-1", "kinds": []string{"task_done"}}})
	if len(only) != 1 || only[0].Seq != 2 {
		t.Fatalf("node_id read %+v", only)
	}
	if one := read(map[string]any{"from_seq": 2, "filter": map[string]any{"node_id": "m-1"}}); len(one) != 1 {
		t.Fatalf("from_seq read %+v", one)
	}
}
