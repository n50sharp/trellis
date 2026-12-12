// v1.2.0 M0a (R206): Server.CacheStats reports the idempotency cache size for the 'mem' line.
package api_test

import (
	"bufio"
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
)

func TestCacheStatsCountsEntriesAndBytes(t *testing.T) {
	sockPath := testAPIEndpoint(t)
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test01")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	defer w.Close()
	srv := &api.Server{Ledger: w, Policy: testPolicyEngine(t), NodeID: "n-test01", Role: "minion",
		Principal: func(api.Peer) (string, error) { return "aux", nil }}

	if n, b := srv.CacheStats(); n != 0 || b != 0 {
		t.Fatalf("fresh server CacheStats = (%d, %d), want (0, 0)", n, b)
	}

	ln, err := api.Listen(sockPath)
	if err != nil {
		t.Fatalf("api.Listen: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	defer func() {
		cancel()
		_ = ln.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Errorf("server did not shut down within 2s")
		}
	}()

	conn := dialAPIEndpoint(t, sockPath)
	defer conn.Close()
	reader := bufio.NewReader(conn)

	wantBytes := 0
	for i := 1; i <= 3; i++ {
		resp := sendRPC(t, conn, reader, map[string]any{
			"jsonrpc":    "2.0",
			"id":         i,
			"request_id": fmt.Sprintf("req-stats-%d", i),
			"method":     "ledger.append",
			"params": map[string]any{"events": []map[string]any{{
				"kind": "user_msg", "sensitivity": "public",
				"payload": map[string]any{"text": fmt.Sprintf("stats-%d", i)},
			}}},
		})
		if resp.Error != nil {
			t.Fatalf("append %d failed: %+v", i, resp.Error)
		}
		wantBytes += len(resp.Result)
	}

	entries, bytes := srv.CacheStats()
	if entries != 3 {
		t.Fatalf("CacheStats entries = %d, want 3", entries)
	}
	if bytes != int64(wantBytes) || bytes == 0 {
		t.Fatalf("CacheStats bytes = %d, want %d (sum of the 3 result sizes)", bytes, wantBytes)
	}
}
