//go:build linux

// Hardening tests for the core.v1 server (docs/spec/05-design.md sections 2.1, 2.2, 5.2):
// fail-closed identity, concurrent idempotency, and safe socket creation.
package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

// A server without a Principal resolver must refuse every call (fail closed).
func TestNilPrincipalFailsClosed(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test01")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	defer w.Close()
	sock := filepath.Join(dir, "core.sock")
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatalf("api.Listen: %v", err)
	}
	srv := &api.Server{Ledger: w, Policy: testPolicyEngine(t)}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	defer func() {
		cancel()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Errorf("server did not stop")
		}
	}()

	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	resp := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "core.hello",
	})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_UNAUTHENTICATED {
		t.Fatalf("nil Principal: got %+v, want %s", resp.Error, errs.E_UNAUTHENTICATED)
	}
}

// Many clients racing with one request_id must produce exactly one ledger append
// and identical results.
func TestConcurrentDuplicateRequestID(t *testing.T) {
	sockPath, _, w, cleanup := startTestServer(t, nil)
	defer cleanup()

	const n = 20
	results := make([]json.RawMessage, n)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			conn, err := net.Dial("unix", sockPath)
			if err != nil {
				t.Errorf("dial: %v", err)
				return
			}
			defer conn.Close()
			<-start
			resp := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{
				"jsonrpc": "2.0", "id": i, "request_id": "race-1", "method": "ledger.append",
				"params": map[string]any{"events": []map[string]any{
					{"kind": "user_msg", "sensitivity": "public", "payload": map[string]any{"t": "x"}},
				}},
			})
			if resp.Error != nil {
				t.Errorf("client %d: %+v", i, resp.Error)
				return
			}
			results[i] = resp.Result
		}(i)
	}
	close(start)
	wg.Wait()

	if seq, _ := w.Head(); seq != 1 {
		t.Fatalf("head seq = %d after %d racing duplicates, want 1", seq, n)
	}
	for i := 1; i < n; i++ {
		if string(results[i]) != string(results[0]) {
			t.Fatalf("result %d = %s, want %s", i, results[i], results[0])
		}
	}
}

// Listen must not steal a socket path that a live server is still serving.
func TestListenRefusesLiveSocket(t *testing.T) {
	sockPath, _, _, cleanup := startTestServer(t, nil)
	defer cleanup()
	if ln, err := api.Listen(sockPath); err == nil {
		_ = ln.Close()
		t.Fatalf("api.Listen on a live socket succeeded, want error")
	}
	// The original server must still answer.
	conn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatalf("dial original server: %v", err)
	}
	defer conn.Close()
	resp := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "health.ping",
	})
	if resp.Error != nil {
		t.Fatalf("health.ping: %+v", resp.Error)
	}
}

// A stale socket file (no listener) is replaced, and the new socket is 0600.
func TestListenReplacesStaleSocket(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "core.sock")
	ln1, err := net.ListenUnix("unix", &net.UnixAddr{Name: sock, Net: "unix"})
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	ln1.SetUnlinkOnClose(false)
	_ = ln1.Close() // leaves a stale socket file behind

	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatalf("api.Listen over stale socket: %v", err)
	}
	defer ln.Close()
	assertMode0600(t, sock)
}

func assertMode0600(t *testing.T, path string) {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat %s: %v", path, err)
	}
	if fi.Mode()&os.ModeSocket == 0 {
		t.Fatalf("%s is not a socket (mode %v)", path, fi.Mode())
	}
	if perm := fi.Mode().Perm(); perm != 0o600 {
		t.Fatalf("socket mode = %04o, want 0600", perm)
	}
}

// An agent may only ask policy.decide about itself (section 2.2: G = own resources only).
func TestPolicyDecideAgentOwnPrincipalOnly(t *testing.T) {
	sockPath, _, _, cleanup := startTestServer(t, func(api.Peer) (string, error) { return "agent:coder", nil })
	defer cleanup()
	conn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	r := bufio.NewReader(conn)

	other := sendRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "policy.decide",
		"params": map[string]any{"principal": "agent:other", "action": "fs.read",
			"resource": map[string]any{"type": "path", "id": "/tmp/x"}},
	})
	if other.Error == nil || other.Error.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("agent deciding for another principal: got %+v, want %s", other.Error, errs.E_FORBIDDEN)
	}

	own := sendRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0", "id": 2, "method": "policy.decide",
		"params": map[string]any{"action": "fs.read",
			"resource": map[string]any{"type": "path", "id": "/tmp/x"}},
	})
	if own.Error != nil {
		t.Fatalf("agent deciding for itself: %+v", own.Error)
	}
}

// A socket path near the 107-byte sun_path limit must still work and still be 0600.
func TestListenLongPathNearLimit(t *testing.T) {
	dir := t.TempDir()
	name := "core.sock"
	pad := 107 - len(dir) - 1 - len(name)
	if pad < 1 {
		t.Skipf("temp dir %q too long for this test", dir)
	}
	sub := filepath.Join(dir, strings.Repeat("d", pad-1))
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	sock := filepath.Join(sub, name)
	if len(sock) != 107 {
		t.Fatalf("test setup: len(sock) = %d, want 107", len(sock))
	}
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatalf("api.Listen(len %d): %v", len(sock), err)
	}
	defer ln.Close()
	assertMode0600(t, sock)
	c, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	_ = c.Close()
}
