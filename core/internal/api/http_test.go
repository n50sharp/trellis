package api_test

// HTTP/1.1 on the core endpoint (design 2.1): real socket (Linux) or named pipe (Windows), real
// principal resolution, JSON-RPC unaffected on the same endpoint.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/telemetry"
)

func startHTTPServer(t *testing.T, principal string, srv *api.Server) string {
	t.Helper()
	ep := testAPIEndpoint(t)
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-http")
	if err != nil {
		t.Fatal(err)
	}
	srv.Ledger, srv.NodeID = w, "n-http"
	srv.Principal = func(api.Peer) (string, error) { return principal, nil }
	ln, err := api.Listen(ep)
	if err != nil {
		_ = w.Close()
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	t.Cleanup(func() {
		cancel()
		_ = ln.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Errorf("server did not stop within 2s")
		}
		_ = w.Close()
	})
	return ep
}

// echoPrincipal answers every request with the principal and PID the core resolved.
var echoPrincipal = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
	p, ok := api.PrincipalFrom(r.Context())
	_, peerOK := api.PeerFrom(r.Context())
	body, _ := io.ReadAll(r.Body)
	fmt.Fprintf(w, "principal=%s ok=%v peer=%v path=%s body=%s", p, ok, peerOK, r.URL.Path, body)
})

// roundTrip writes req on conn and reads the response (sequential I/O, so a plain pipe handle works).
func roundTrip(t *testing.T, conn io.ReadWriter, br *bufio.Reader, method, path, body string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, "http://core"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := req.Write(&buf); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Write(buf.Bytes()); err != nil {
		t.Fatalf("write request: %v", err)
	}
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	resp.Body.Close()
	return resp, string(raw)
}

func httpErrorCode(t *testing.T, body string) string {
	t.Helper()
	var e struct {
		Error errs.Error `json:"error"`
	}
	if err := json.Unmarshal([]byte(body), &e); err != nil {
		t.Fatalf("error body %q: %v", body, err)
	}
	return e.Error.Code
}

func TestHTTPOnCoreEndpoint(t *testing.T) {
	ep := startHTTPServer(t, "agent:coder", &api.Server{Policy: testPolicyEngine(t), HTTP: echoPrincipal})

	conn := dialAPIEndpoint(t, ep)
	br := bufio.NewReader(conn)
	resp, body := roundTrip(t, conn, br, "POST", "/egress/anthropic/v1/messages", `{"m":1}`)
	if resp.StatusCode != 200 || body != `principal=agent:coder ok=true peer=true path=/egress/anthropic/v1/messages body={"m":1}` {
		t.Fatalf("status %d body %q", resp.StatusCode, body)
	}
	// Keep-alive: a second request on the same connection, then a path no method maps to.
	if resp, body = roundTrip(t, conn, br, "GET", "/egress/x/y", ""); resp.StatusCode != 200 || !strings.Contains(body, "path=/egress/x/y") {
		t.Fatalf("second request: %d %q", resp.StatusCode, body)
	}
	if resp, body = roundTrip(t, conn, br, "GET", "/blob/sha256:00", ""); resp.StatusCode != 404 || httpErrorCode(t, body) != errs.E_NOT_FOUND {
		t.Fatalf("unmapped path: %d %q", resp.StatusCode, body)
	}
	conn.Close()

	// JSON-RPC on the same endpoint still works after an HTTP connection.
	rpc := dialAPIEndpoint(t, ep)
	defer rpc.Close()
	r := sendRPC(t, rpc, bufio.NewReader(rpc), map[string]any{"jsonrpc": "2.0", "id": 1, "method": "core.hello",
		"params": map[string]any{"api": []string{"core.v1"}}})
	if r.Error != nil || !strings.Contains(string(r.Result), `"principal":"agent:coder"`) {
		t.Fatalf("core.hello after HTTP: %+v %s", r.Error, r.Result)
	}
}

func TestHTTPNeedsNetRequestPermission(t *testing.T) {
	// admin has no net.request permission (design 2.2: G P X).
	ep := startHTTPServer(t, "admin", &api.Server{Policy: testPolicyEngine(t), HTTP: echoPrincipal})
	conn := dialAPIEndpoint(t, ep)
	defer conn.Close()
	resp, body := roundTrip(t, conn, bufio.NewReader(conn), "GET", "/egress/anthropic/v1/models", "")
	if resp.StatusCode != 403 || httpErrorCode(t, body) != errs.E_FORBIDDEN {
		t.Fatalf("admin egress: %d %q", resp.StatusCode, body)
	}
}

func TestHTTPDisabledKeepsJSONRPC(t *testing.T) {
	// Without Server.HTTP an HTTP request line is just a malformed JSON-RPC frame.
	ep := startHTTPServer(t, "aux", &api.Server{Policy: testPolicyEngine(t)})
	conn := dialAPIEndpoint(t, ep)
	defer conn.Close()
	if _, err := io.WriteString(conn, "GET /egress/x HTTP/1.1\r\nHost: core\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	line, err := bufio.NewReader(conn).ReadString('\n')
	if err != nil || !strings.Contains(line, `"jsonrpc":"2.0"`) || !strings.Contains(line, errs.E_BAD_REQUEST) {
		t.Fatalf("got %q, %v", line, err)
	}
}

func TestHTTPStreamsAndClosesWithServer(t *testing.T) {
	// A handler that flushes one chunk and then blocks: the chunk arrives at once, and canceling the
	// server ends the connection (the Serve cleanup would fail the test otherwise).
	release := make(chan struct{})
	var once sync.Once
	t.Cleanup(func() { once.Do(func() { close(release) }) })
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "data: first\n\n")
		_ = http.NewResponseController(w).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	ep := startHTTPServer(t, "aux", &api.Server{HTTP: h})
	conn := dialAPIEndpoint(t, ep)
	defer conn.Close()
	if _, err := io.WriteString(conn, "GET /egress/s/x HTTP/1.1\r\nHost: core\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan string, 1)
	go func() {
		line, _ := bufio.NewReader(resp.Body).ReadString('\n')
		got <- line
	}()
	select {
	case line := <-got:
		if line != "data: first\n" {
			t.Fatalf("first line %q", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("flushed chunk did not arrive")
	}
	once.Do(func() { close(release) })
}

func TestRedactLogsAndFlightRecorder(t *testing.T) {
	const secret = "sk-flight-secret-0042"
	redact := func(b []byte) []byte { return bytes.ReplaceAll(b, []byte(secret), []byte("[redacted:k]")) }
	rec := telemetry.NewRecorder(telemetry.Config{})
	rec.Record("core", "upstream said "+secret)
	bs, err := blob.New(filepath.Join(t.TempDir(), "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var logged []string
	panicky := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("upstream rejected " + secret) })
	srv := &api.Server{Recorder: rec, Blobs: bs, Redact: redact, HTTP: panicky,
		Logf: func(f string, a ...any) { mu.Lock(); logged = append(logged, fmt.Sprintf(f, a...)); mu.Unlock() }}
	ep := startHTTPServer(t, "aux", srv)

	conn := dialAPIEndpoint(t, ep)
	defer conn.Close()
	r := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{"jsonrpc": "2.0", "id": 1, "method": "telemetry.flight_recorder"})
	if r.Error != nil {
		t.Fatalf("flight_recorder: %+v", r.Error)
	}
	var res api.FlightRecorderResult
	if err := json.Unmarshal(r.Result, &res); err != nil {
		t.Fatal(err)
	}
	h, err := blob.ParseHash(res.BlobRef)
	if err != nil {
		t.Fatal(err)
	}
	rc, err := bs.Get(h)
	if err != nil {
		t.Fatal(err)
	}
	dump, _ := io.ReadAll(rc)
	rc.Close()
	if bytes.Contains(dump, []byte(secret)) || !bytes.Contains(dump, []byte("[redacted:k]")) {
		t.Fatalf("flight recorder dump not redacted: %s", dump)
	}

	// A handler panic is logged by net/http through the server's Logf, redacted.
	c2 := dialAPIEndpoint(t, ep)
	defer c2.Close()
	_, _ = io.WriteString(c2, "GET /egress/p/x HTTP/1.1\r\nHost: core\r\n\r\n")
	_, _ = io.ReadAll(c2) // net/http closes the connection after the panic
	deadline := time.Now().Add(2 * time.Second)
	for {
		mu.Lock()
		all := strings.Join(logged, "\n")
		mu.Unlock()
		if strings.Contains(all, "[redacted:k]") {
			if strings.Contains(all, secret) {
				t.Fatalf("log line leaks the secret: %q", all)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("panic was not logged through Logf: %q", all)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
