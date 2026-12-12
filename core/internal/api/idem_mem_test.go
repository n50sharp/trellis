// v1.2.0 M1 (R206): the request_id cache holds only results of methods that change something, at most
// 32 MiB of results, each for at most 10 minutes. Before this card the cache kept every successful result
// of every method (1024 entries, no byte limit), so 1024 big ledger.read pages stayed in memory.
package api_test

import (
	"bufio"
	"context"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
)

// idemFixture runs one server with its own ledger and one client connection.
type idemFixture struct {
	srv    *api.Server
	conn   interface{ Close() error }
	reader *bufio.Reader
	send   func(req map[string]any) rpcResponse
}

func startIdemFixture(t *testing.T, tune func(*api.Server)) *idemFixture {
	t.Helper()
	sockPath := testAPIEndpoint(t)
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test01")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	srv := &api.Server{Ledger: w, Policy: testPolicyEngine(t), NodeID: "n-test01", Role: "minion",
		Principal: func(api.Peer) (string, error) { return "aux", nil }}
	if tune != nil {
		tune(srv)
	}
	ln, err := api.Listen(sockPath)
	if err != nil {
		_ = w.Close()
		t.Fatalf("api.Listen: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	conn := dialAPIEndpoint(t, sockPath)
	reader := bufio.NewReaderSize(conn, 64*1024)
	t.Cleanup(func() {
		_ = conn.Close()
		cancel()
		_ = ln.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Errorf("server did not shut down within 2s")
		}
		_ = w.Close()
	})
	var id atomic.Int64
	return &idemFixture{srv: srv, conn: conn, reader: reader, send: func(req map[string]any) rpcResponse {
		req["jsonrpc"] = "2.0"
		req["id"] = id.Add(1)
		return sendRPC(t, conn, reader, req)
	}}
}

func appendParams(text string) map[string]any {
	return map[string]any{"events": []map[string]any{{
		"kind": "user_msg", "sensitivity": "public", "payload": map[string]any{"text": text},
	}}}
}

func heapInuse() uint64 {
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapInuse
}

// 1024 ledger.read calls with a fresh request_id and about 1 MiB results must not stay in memory.
func TestIdemReadOnlyResultsAreNotRetained(t *testing.T) {
	f := startIdemFixture(t, nil)
	big := strings.Repeat("x", 1<<20)
	if resp := f.send(map[string]any{"method": "ledger.append", "params": appendParams(big)}); resp.Error != nil {
		t.Fatalf("append big event: %+v", resp.Error)
	}

	before := heapInuse()
	for i := 0; i < 1024; i++ {
		resp := f.send(map[string]any{"method": "ledger.read", "request_id": fmt.Sprintf("rd-%d", i),
			"params": map[string]any{"from_seq": 1, "limit": 1}})
		if resp.Error != nil {
			t.Fatalf("ledger.read %d: %+v", i, resp.Error)
		}
		if len(resp.Result) < 1<<20 {
			t.Fatalf("ledger.read %d result is %d bytes, want at least 1 MiB", i, len(resp.Result))
		}
	}
	after := heapInuse()

	growth := int64(after) - int64(before)
	t.Logf("HeapInuse before=%d after=%d growth=%d MiB", before, after, growth>>20)
	if growth > 48<<20 {
		t.Fatalf("heap grew %d MiB after 1024 ledger.read calls, want < 48 MiB", growth>>20)
	}
	if n, b := f.srv.CacheStats(); n != 0 || b != 0 {
		t.Fatalf("CacheStats after read-only calls = (%d, %d), want (0, 0)", n, b)
	}
}

// A call that changes something is still replayed: same request_id and same params gives the first result.
func TestIdemMutatingCallIsReplayed(t *testing.T) {
	f := startIdemFixture(t, nil)
	call := func() rpcResponse {
		return f.send(map[string]any{"method": "ledger.append", "request_id": "mut-1", "params": appendParams("once")})
	}
	first, second := call(), call()
	if first.Error != nil || second.Error != nil {
		t.Fatalf("append errors: %+v / %+v", first.Error, second.Error)
	}
	if string(first.Result) != string(second.Result) {
		t.Fatalf("replay differs:\nfirst:  %s\nsecond: %s", first.Result, second.Result)
	}
	if n, _ := f.srv.CacheStats(); n != 1 {
		t.Fatalf("CacheStats entries = %d, want 1", n)
	}
	head := f.send(map[string]any{"method": "ledger.head"})
	if !strings.Contains(string(head.Result), `"seq":1`) {
		t.Fatalf("head after replay = %s, want seq 1 (event not appended twice)", head.Result)
	}
}

// Every method we never cache must stay out of the cache, whatever request_id the caller sends.
func TestIdemOnlyMutatingMethodsAreCached(t *testing.T) {
	f := startIdemFixture(t, nil)
	if resp := f.send(map[string]any{"method": "ledger.append", "params": appendParams("seed")}); resp.Error != nil {
		t.Fatalf("seed: %+v", resp.Error)
	}
	for i, method := range []string{"health.ping", "ledger.head", "ledger.read", "ledger.query", "fleet.status",
		"policy.status", "stop.status", "release.status", "backup.status", "realm.status", "proc.list", "secret.list"} {
		f.send(map[string]any{"method": method, "request_id": fmt.Sprintf("ro-%d", i), "params": map[string]any{}})
	}
	if n, b := f.srv.CacheStats(); n != 0 || b != 0 {
		t.Fatalf("CacheStats after read-only methods = (%d, %d), want (0, 0)", n, b)
	}
}

// Entries older than 10 minutes are gone: the replay runs again and CacheStats no longer counts them.
func TestIdemEntryExpiresAfterTenMinutes(t *testing.T) {
	var offset atomic.Int64 // seconds added to the real clock
	f := startIdemFixture(t, func(s *api.Server) {
		s.IdempotencyNow = func() time.Time { return time.Now().Add(time.Duration(offset.Load()) * time.Second) }
	})
	call := func() rpcResponse {
		return f.send(map[string]any{"method": "ledger.append", "request_id": "ttl-1", "params": appendParams("ttl")})
	}
	first := call()
	if first.Error != nil {
		t.Fatalf("append: %+v", first.Error)
	}

	offset.Store(9 * 60)
	if n, _ := f.srv.CacheStats(); n != 1 {
		t.Fatalf("entries after 9 min = %d, want 1", n)
	}
	if replay := call(); string(replay.Result) != string(first.Result) {
		t.Fatalf("replay after 9 min differs: %s vs %s", replay.Result, first.Result)
	}

	offset.Store(10*60 + 1)
	if n, b := f.srv.CacheStats(); n != 0 || b != 0 {
		t.Fatalf("CacheStats after 10 min = (%d, %d), want (0, 0)", n, b)
	}
	again := call() // the entry is gone, so the append runs again
	if again.Error != nil {
		t.Fatalf("append after expiry: %+v", again.Error)
	}
	if string(again.Result) == string(first.Result) {
		t.Fatalf("call after 10 min still returned the old result %s", again.Result)
	}
}

// The cache never holds more result bytes than its budget; the oldest entries leave first.
func TestIdemByteBudgetEvictsOldest(t *testing.T) {
	const budget = 2048
	f := startIdemFixture(t, func(s *api.Server) { s.IdempotencyMaxBytes = budget })
	var firstResult string
	for i := 0; i < 100; i++ {
		resp := f.send(map[string]any{"method": "ledger.append", "request_id": fmt.Sprintf("b-%d", i),
			"params": appendParams(fmt.Sprintf("budget-%d", i))})
		if resp.Error != nil {
			t.Fatalf("append %d: %+v", i, resp.Error)
		}
		if i == 0 {
			firstResult = string(resp.Result)
		}
		if _, b := f.srv.CacheStats(); b > budget {
			t.Fatalf("after call %d cache holds %d bytes, budget %d", i, b, budget)
		}
	}
	n, b := f.srv.CacheStats()
	if n == 0 || n >= 100 || b == 0 {
		t.Fatalf("CacheStats = (%d, %d), want some but not all of the 100 entries", n, b)
	}
	// the oldest request_id was evicted, so repeating it runs the append again
	again := f.send(map[string]any{"method": "ledger.append", "request_id": "b-0", "params": appendParams("budget-0")})
	if string(again.Result) == firstResult {
		t.Fatalf("oldest entry survived the byte budget")
	}
}
