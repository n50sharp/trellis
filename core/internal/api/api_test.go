// Package api_test exercises the core.v1 JSON-RPC server over real local sockets
// with real SQLite ledgers and Cedar policy engines.
//
// Specification references:
//   - docs/spec/05-design.md section 2.1 (Transport and identity)
//   - docs/spec/05-design.md section 2.2 (Methods and permissions)
//   - docs/spec/05-design.md section 5.1, 5.2 (Shared error enum and idempotency)
package api_test

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
)

var apiTestPipeSeq atomic.Uint64

func testAPIEndpoint(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		return fmt.Sprintf(`\\.\pipe\trellis-test-api-%d-%d`, os.Getpid(), apiTestPipeSeq.Add(1))
	}
	dir, err := os.MkdirTemp("/tmp", "tr-api-*")
	if err != nil {
		dir, err = os.MkdirTemp("", "tr-api-*")
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "core.sock")
}

func dialAPIEndpointErr(ep string) (io.ReadWriteCloser, error) {
	if runtime.GOOS == "windows" {
		var lastErr error
		deadline := time.Now().Add(5 * time.Second)
		for {
			f, err := os.OpenFile(ep, os.O_RDWR, 0)
			if err == nil {
				return f, nil
			}
			lastErr = err
			if os.IsNotExist(err) || time.Now().After(deadline) {
				return nil, lastErr
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	return net.DialTimeout("unix", ep, 2*time.Second)
}

func dialAPIEndpoint(t *testing.T, ep string) io.ReadWriteCloser {
	t.Helper()
	conn, err := dialAPIEndpointErr(ep)
	if err != nil {
		t.Fatalf("dial %s: %v", ep, err)
	}
	return conn
}

func testPolicyEngine(t *testing.T) *policy.Engine {
	t.Helper()
	policyDir := filepath.Join("..", "..", "..", "policy")
	bundle, err := policy.LoadBundleFromDir(policyDir)
	if err != nil {
		t.Fatalf("LoadBundleFromDir: %v", err)
	}
	eng, err := policy.NewEngine(bundle)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	return eng
}

func startTestServer(t *testing.T, principalFn func(api.Peer) (string, error)) (string, string, *ledger.Writer, func()) {
	t.Helper()
	dir := t.TempDir()
	ledgerPath := filepath.Join(dir, "ledger.db")
	sockPath := testAPIEndpoint(t)

	w, err := ledger.Open(ledgerPath, "n-test01")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}

	eng := testPolicyEngine(t)
	if principalFn == nil {
		principalFn = func(p api.Peer) (string, error) {
			return "aux", nil
		}
	}

	srv := &api.Server{
		Ledger:    w,
		Policy:    eng,
		Principal: principalFn,
		NodeID:    "n-test01",
		Role:      "minion",
	}

	ln, err := api.Listen(sockPath)
	if err != nil {
		_ = w.Close()
		t.Fatalf("api.Listen: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- srv.Serve(ctx, ln)
	}()

	cleanup := func() {
		cancel()
		_ = ln.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Errorf("server did not shut down within 2s")
		}
		_ = w.Close()
	}
	return sockPath, ledgerPath, w, cleanup
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Code    int        `json:"code"`
		Message string     `json:"message"`
		Data    errs.Error `json:"data"`
	} `json:"error,omitempty"`
}

func sendRPC(t *testing.T, conn io.ReadWriter, r *bufio.Reader, req map[string]any) rpcResponse {
	t.Helper()
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("json.Marshal req: %v", err)
	}
	raw = append(raw, '\n')
	if _, err := conn.Write(raw); err != nil {
		t.Fatalf("conn.Write: %v", err)
	}
	line, err := r.ReadBytes('\n')
	if err != nil {
		t.Fatalf("ReadBytes: %v", err)
	}
	var resp rpcResponse
	if err := json.Unmarshal(line, &resp); err != nil {
		t.Fatalf("Unmarshal response %q: %v", string(line), err)
	}
	if resp.JSONRPC != "2.0" {
		t.Fatalf("got jsonrpc=%q, want 2.0", resp.JSONRPC)
	}
	return resp
}

func TestHelloReportsIsolation(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-iso")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	srv := &api.Server{Ledger: w, Policy: testPolicyEngine(t), Principal: func(api.Peer) (string, error) { return "aux", nil }, NodeID: "n-iso", Role: "minion", Isolation: "off"}
	sock := testAPIEndpoint(t)
	ln, err := api.Listen(sock)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer func() { cancel(); _ = ln.Close() }()
	go func() { _ = srv.Serve(ctx, ln) }()
	conn := dialAPIEndpoint(t, sock)
	defer conn.Close()
	resp := sendRPC(t, conn, bufio.NewReader(conn), map[string]any{"jsonrpc": "2.0", "id": 1, "method": "core.hello"})
	if resp.Error != nil {
		t.Fatalf("core.hello: %+v", resp.Error)
	}
	var hello api.HelloResult
	if err := json.Unmarshal(resp.Result, &hello); err != nil {
		t.Fatal(err)
	}
	if hello.Isolation != "off" {
		t.Fatalf("hello.Isolation = %q, want off", hello.Isolation)
	}
}

func TestHelloRoundTripAndPeerCreds(t *testing.T) {
	var capturedPeer atomic.Value
	sockPath, _, _, cleanup := startTestServer(t, func(p api.Peer) (string, error) {
		capturedPeer.Store(p)
		return "aux", nil
	})
	defer cleanup()

	if runtime.GOOS != "windows" {
		info, err := os.Stat(sockPath)
		if err != nil {
			t.Fatalf("os.Stat(%s): %v", sockPath, err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Fatalf("socket mode = %04o, want 0600", perm)
		}
	}

	conn := dialAPIEndpoint(t, sockPath)
	defer conn.Close()
	reader := bufio.NewReader(conn)

	resp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "core.hello",
		"params": map[string]any{
			"client_version": "0.1.0",
			"api":            []string{"core.v1"},
		},
	})
	if resp.Error != nil {
		t.Fatalf("unexpected error: %+v", resp.Error)
	}

	var hello api.HelloResult
	if err := json.Unmarshal(resp.Result, &hello); err != nil {
		t.Fatalf("unmarshal HelloResult: %v", err)
	}
	if hello.Principal != "aux" {
		t.Errorf("hello.Principal = %q, want %q", hello.Principal, "aux")
	}
	if hello.NodeID != "n-test01" {
		t.Errorf("hello.NodeID = %q, want %q", hello.NodeID, "n-test01")
	}
	if hello.Role != "minion" {
		t.Errorf("hello.Role = %q, want %q", hello.Role, "minion")
	}
	if len(hello.APIVersions) != 1 || hello.APIVersions[0] != "core.v1" {
		t.Errorf("hello.APIVersions = %v, want [core.v1]", hello.APIVersions)
	}
	if hello.CoreVersion == "" {
		t.Errorf("hello.CoreVersion should not be empty")
	}
	if hello.Isolation != "" {
		t.Errorf("hello.Isolation = %q, want empty when unset", hello.Isolation)
	}

	gotPeer, ok := capturedPeer.Load().(api.Peer)
	if !ok {
		t.Fatalf("peer credentials were not captured")
	}
	if gotPeer.UID != os.Getuid() {
		t.Fatalf("peer.UID = %d, want os.Getuid() = %d", gotPeer.UID, os.Getuid())
	}
	if gotPeer.GID != os.Getgid() {
		t.Fatalf("peer.GID = %d, want os.Getgid() = %d", gotPeer.GID, os.Getgid())
	}
	if gotPeer.PID != os.Getpid() {
		t.Fatalf("peer.PID = %d, want os.Getpid() = %d", gotPeer.PID, os.Getpid())
	}
	if runtime.GOOS == "windows" && gotPeer.SID == "" {
		t.Fatalf("peer.SID is empty on Windows")
	}

	// Verify health.ping, policy.decide, and policy.status round trips as well.
	pingResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "health.ping",
		"params": map[string]any{
			"loop_seq": 42,
			"status":   "healthy",
		},
	})
	if pingResp.Error != nil {
		t.Fatalf("health.ping error: %+v", pingResp.Error)
	}
	var pingRes struct {
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal(pingResp.Result, &pingRes); err != nil || !pingRes.OK {
		t.Fatalf("health.ping result = %s, want ok=true", string(pingResp.Result))
	}

	decideResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "policy.decide",
		"params": map[string]any{
			"principal": "agent:coder",
			"action":    "fs.write",
			"resource": map[string]any{
				"type": "file",
				"path": "/srv/trellis/ws/coder/main.go",
			},
			"context": map[string]any{
				"risk":           2,
				"workspace_root": "/srv/trellis/ws/coder",
			},
		},
	})
	if decideResp.Error != nil {
		t.Fatalf("policy.decide error: %+v", decideResp.Error)
	}
	var decideRes api.PolicyDecideResult
	if err := json.Unmarshal(decideResp.Result, &decideRes); err != nil {
		t.Fatalf("unmarshal PolicyDecideResult: %v", err)
	}
	if decideRes.Decision != policy.Permit {
		t.Errorf("policy.decide decision = %q, want %q", decideRes.Decision, policy.Permit)
	}
	if len(decideRes.PolicyIDs) == 0 {
		t.Errorf("policy.decide expected non-empty policy_ids")
	}
	if decideRes.BundleVersion == "" {
		t.Errorf("policy.decide expected non-empty bundle_version")
	}

	statusResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "policy.status",
	})
	if statusResp.Error != nil {
		t.Fatalf("policy.status error: %+v", statusResp.Error)
	}
	var statusRes api.PolicyStatusResult
	if err := json.Unmarshal(statusResp.Result, &statusRes); err != nil {
		t.Fatalf("unmarshal PolicyStatusResult: %v", err)
	}
	if statusRes.BundleVersion == "" || !strings.HasPrefix(statusRes.BundleHash, "sha256:") {
		t.Errorf("unexpected policy.status: %+v", statusRes)
	}
}

func TestLedgerAppendReadHeadVerify(t *testing.T) {
	sockPath, ledgerPath, _, cleanup := startTestServer(t, nil)
	defer cleanup()

	conn := dialAPIEndpoint(t, sockPath)
	defer conn.Close()
	reader := bufio.NewReader(conn)

	// 1. Head on empty ledger.
	headResp0 := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "ledger.head",
	})
	if headResp0.Error != nil {
		t.Fatalf("ledger.head error: %+v", headResp0.Error)
	}
	var head0 api.LedgerHeadResult
	if err := json.Unmarshal(headResp0.Result, &head0); err != nil {
		t.Fatalf("unmarshal head0: %v", err)
	}
	if head0.Seq != 0 || head0.Hash != ledger.GenesisHash("n-test01") {
		t.Fatalf("initial head = %+v, want seq=0 hash=%s", head0, ledger.GenesisHash("n-test01"))
	}

	// 2. Append two events.
	appendResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "ledger.append",
		"params": map[string]any{
			"events": []map[string]any{
				{
					"kind":        "user_msg",
					"session_id":  "s-01",
					"turn_id":     "t-01",
					"sensitivity": "public",
					"payload":     map[string]any{"text": "hello world", "model": "claude"},
				},
				{
					"kind":        "assistant_msg",
					"session_id":  "s-01",
					"turn_id":     "t-01",
					"sensitivity": "internal",
					"payload":     map[string]any{"text": "hi there", "model": "claude"},
				},
			},
		},
	})
	if appendResp.Error != nil {
		t.Fatalf("ledger.append error: %+v", appendResp.Error)
	}
	var receipts []ledger.Receipt
	if err := json.Unmarshal(appendResp.Result, &receipts); err != nil {
		t.Fatalf("unmarshal receipts: %v", err)
	}
	if len(receipts) != 2 {
		t.Fatalf("len(receipts) = %d, want 2", len(receipts))
	}
	if receipts[0].Seq != 1 || receipts[1].Seq != 2 {
		t.Fatalf("receipt seqs = [%d, %d], want [1, 2]", receipts[0].Seq, receipts[1].Seq)
	}

	// 3. Head after append.
	headResp1 := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "ledger.head",
	})
	if headResp1.Error != nil {
		t.Fatalf("ledger.head error: %+v", headResp1.Error)
	}
	var head1 api.LedgerHeadResult
	if err := json.Unmarshal(headResp1.Result, &head1); err != nil {
		t.Fatalf("unmarshal head1: %v", err)
	}
	if head1.Seq != 2 || head1.Hash != receipts[1].Hash {
		t.Fatalf("head after append = %+v, want seq=2 hash=%s", head1, receipts[1].Hash)
	}

	// 4. Read events back.
	readResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "ledger.read",
		"params": map[string]any{
			"from_seq": 1,
			"limit":    10,
		},
	})
	if readResp.Error != nil {
		t.Fatalf("ledger.read error: %+v", readResp.Error)
	}
	var readRes api.LedgerReadResult
	if err := json.Unmarshal(readResp.Result, &readRes); err != nil {
		t.Fatalf("unmarshal LedgerReadResult: %v", err)
	}
	if len(readRes.Events) != 2 {
		t.Fatalf("len(events) = %d, want 2", len(readRes.Events))
	}
	if readRes.Events[0].Kind != "user_msg" || readRes.Events[1].Kind != "assistant_msg" {
		t.Fatalf("unexpected event kinds: %+v", readRes.Events)
	}

	// 5. Verify valid ledger.
	verifyResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      5,
		"method":  "ledger.verify",
		"params":  map[string]any{"from_seq": 1},
	})
	if verifyResp.Error != nil {
		t.Fatalf("ledger.verify error: %+v", verifyResp.Error)
	}
	var verifyRes api.LedgerVerifyResult
	if err := json.Unmarshal(verifyResp.Result, &verifyRes); err != nil {
		t.Fatalf("unmarshal LedgerVerifyResult: %v", err)
	}
	if !verifyRes.OK || verifyRes.FirstBadSeq != nil {
		t.Fatalf("ledger.verify = %+v, want ok=true", verifyRes)
	}

	// 6. Tamper with seq 2 directly in SQLite and verify detection.
	db, err := sql.Open("sqlite", ledgerPath)
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	if _, err := db.Exec(`UPDATE events SET kind = 'tampered' WHERE seq = 2`); err != nil {
		_ = db.Close()
		t.Fatalf("tamper update: %v", err)
	}
	_ = db.Close()

	verifyTampered := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      6,
		"method":  "ledger.verify",
	})
	if verifyTampered.Error != nil {
		t.Fatalf("ledger.verify after tamper error: %+v", verifyTampered.Error)
	}
	var verifyTamperedRes api.LedgerVerifyResult
	if err := json.Unmarshal(verifyTampered.Result, &verifyTamperedRes); err != nil {
		t.Fatalf("unmarshal LedgerVerifyResult: %v", err)
	}
	if verifyTamperedRes.OK || verifyTamperedRes.FirstBadSeq == nil || *verifyTamperedRes.FirstBadSeq != 2 {
		t.Fatalf("ledger.verify after tamper = %+v, want ok=false first_bad_seq=2", verifyTamperedRes)
	}
}

func TestForbiddenMethodForPrincipal(t *testing.T) {
	var currentPrincipal atomic.Value
	currentPrincipal.Store("plugin:telegram@node")

	sockPath, _, _, cleanup := startTestServer(t, func(p api.Peer) (string, error) {
		return currentPrincipal.Load().(string), nil
	})
	defer cleanup()

	// 1. Plugin principal (P): allowed core.hello, forbidden ledger.append, ledger.read, ledger.verify, policy.decide, etc.
	connP := dialAPIEndpoint(t, sockPath)
	defer connP.Close()
	rP := bufio.NewReader(connP)

	helloP := sendRPC(t, connP, rP, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "core.hello",
	})
	if helloP.Error != nil {
		t.Fatalf("plugin core.hello should be allowed, got: %+v", helloP.Error)
	}

	for i, forbiddenMethod := range []string{
		"health.ping",
		"ledger.append",
		"ledger.read",
		"ledger.head",
		"ledger.verify",
		"policy.decide",
		"policy.status",
	} {
		resp := sendRPC(t, connP, rP, map[string]any{
			"jsonrpc": "2.0",
			"id":      10 + i,
			"method":  forbiddenMethod,
		})
		if resp.Error == nil {
			t.Fatalf("plugin calling %s: expected E_FORBIDDEN error, got result %s", forbiddenMethod, string(resp.Result))
		}
		if resp.Error.Data.Code != errs.E_FORBIDDEN {
			t.Fatalf("plugin calling %s: got error code %q, want %q", forbiddenMethod, resp.Error.Data.Code, errs.E_FORBIDDEN)
		}
	}

	// 2. Agent principal (G): allowed ledger.append, forbidden ledger.verify.
	currentPrincipal.Store("agent:coder")
	connG := dialAPIEndpoint(t, sockPath)
	defer connG.Close()
	rG := bufio.NewReader(connG)

	verifyG := sendRPC(t, connG, rG, map[string]any{
		"jsonrpc": "2.0",
		"id":      20,
		"method":  "ledger.verify",
	})
	if verifyG.Error == nil || verifyG.Error.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("agent calling ledger.verify: got %+v, want %s", verifyG.Error, errs.E_FORBIDDEN)
	}

	// 3. Admin principal (A): allowed ledger.verify, forbidden ledger.append and health.ping.
	currentPrincipal.Store("admin")
	connA := dialAPIEndpoint(t, sockPath)
	defer connA.Close()
	rA := bufio.NewReader(connA)

	appendA := sendRPC(t, connA, rA, map[string]any{
		"jsonrpc": "2.0",
		"id":      30,
		"method":  "ledger.append",
		"params":  map[string]any{"events": []map[string]any{{"kind": "user_msg", "sensitivity": "public"}}},
	})
	if appendA.Error == nil || appendA.Error.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("admin calling ledger.append: got %+v, want %s", appendA.Error, errs.E_FORBIDDEN)
	}
}

func TestU2028RoundTrip(t *testing.T) {
	sockPath, _, _, cleanup := startTestServer(t, nil)
	defer cleanup()

	conn := dialAPIEndpoint(t, sockPath)
	defer conn.Close()
	reader := bufio.NewReader(conn)

	// Send literal UTF-8 U+2028 (\xe2\x80\xa8) and U+2029 (\xe2\x80\xa9) inside a single LF-delimited JSON line.
	wantText := "before-line-sep\u2028middle-para-sep\u2029after"
	rawLine := fmt.Sprintf(
		`{"jsonrpc":"2.0","id":1,"method":"ledger.append","params":{"events":[{"kind":"user_msg","sensitivity":"public","payload":{"text":"%s"}}]}}`+"\n",
		wantText,
	)
	if !bytes.Contains([]byte(rawLine), []byte("\u2028")) {
		t.Fatalf("rawLine does not contain raw UTF-8 U+2028 bytes")
	}

	if _, err := conn.Write([]byte(rawLine)); err != nil {
		t.Fatalf("conn.Write: %v", err)
	}
	respLine, err := reader.ReadBytes('\n')
	if err != nil {
		t.Fatalf("ReadBytes: %v", err)
	}
	var appendResp rpcResponse
	if err := json.Unmarshal(respLine, &appendResp); err != nil {
		t.Fatalf("Unmarshal appendResp: %v", err)
	}
	if appendResp.Error != nil {
		t.Fatalf("ledger.append with U+2028 failed: %+v", appendResp.Error)
	}

	readResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "ledger.read",
		"params":  map[string]any{"from_seq": 1, "limit": 1},
	})
	if readResp.Error != nil {
		t.Fatalf("ledger.read failed: %+v", readResp.Error)
	}
	var readRes api.LedgerReadResult
	if err := json.Unmarshal(readResp.Result, &readRes); err != nil {
		t.Fatalf("unmarshal LedgerReadResult: %v", err)
	}
	if len(readRes.Events) != 1 {
		t.Fatalf("len(events) = %d, want 1", len(readRes.Events))
	}
	var payload struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(readRes.Events[0].Payload, &payload); err != nil {
		t.Fatalf("unmarshal event payload %q: %v", string(readRes.Events[0].Payload), err)
	}
	if payload.Text != wantText {
		t.Fatalf("round-trip text = %q, want %q", payload.Text, wantText)
	}
}

func TestOversizeLine(t *testing.T) {
	sockPath, _, _, cleanup := startTestServer(t, nil)
	defer cleanup()

	conn := dialAPIEndpoint(t, sockPath)
	defer conn.Close()
	reader := bufio.NewReader(conn)

	// Construct a line > 4 MiB.
	bigBlob := strings.Repeat("a", api.MaxLineBytes+1024)
	oversizeLine := fmt.Sprintf(`{"jsonrpc":"2.0","id":99,"method":"health.ping","params":{"status":"%s"}}`+"\n", bigBlob)

	if _, err := conn.Write([]byte(oversizeLine)); err != nil {
		t.Fatalf("conn.Write oversize: %v", err)
	}
	respLine, err := reader.ReadBytes('\n')
	if err != nil {
		t.Fatalf("ReadBytes after oversize: %v", err)
	}
	var resp rpcResponse
	if err := json.Unmarshal(respLine, &resp); err != nil {
		t.Fatalf("Unmarshal oversize response: %v", err)
	}
	if resp.Error == nil {
		t.Fatalf("expected error on >4 MiB line, got success")
	}
	// The card's "E_INVALID" maps to the canonical enum code (see api.CodeInvalid).
	if resp.Error.Data.Code != api.CodeInvalid || api.CodeInvalid != errs.E_BAD_REQUEST {
		t.Fatalf("oversize error data.code = %q, want %q", resp.Error.Data.Code, errs.E_BAD_REQUEST)
	}
	if resp.Error.Code != -32600 {
		t.Fatalf("oversize error code = %d, want %d", resp.Error.Code, -32600)
	}
	if !errs.IsValidCode(resp.Error.Data.Code) {
		t.Fatalf("oversize data.code %q is not in the shared error enum", resp.Error.Data.Code)
	}

	// Verify connection remains synchronized and usable after draining the oversize line.
	pingResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      100,
		"method":  "health.ping",
	})
	if pingResp.Error != nil {
		t.Fatalf("subsequent health.ping failed: %+v", pingResp.Error)
	}
}

func TestDuplicateRequestID(t *testing.T) {
	sockPath, _, _, cleanup := startTestServer(t, nil)
	defer cleanup()

	conn := dialAPIEndpoint(t, sockPath)
	defer conn.Close()
	reader := bufio.NewReader(conn)

	params := map[string]any{
		"events": []map[string]any{
			{
				"kind":        "user_msg",
				"sensitivity": "public",
				"payload":     map[string]any{"text": "idempotent-msg"},
			},
		},
	}

	resp1 := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc":    "2.0",
		"id":         1,
		"request_id": "req-dup-001",
		"method":     "ledger.append",
		"params":     params,
	})
	if resp1.Error != nil {
		t.Fatalf("first append failed: %+v", resp1.Error)
	}

	// Repeat with same request_id and same params.
	resp2 := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc":    "2.0",
		"id":         2,
		"request_id": "req-dup-001",
		"method":     "ledger.append",
		"params":     params,
	})
	if resp2.Error != nil {
		t.Fatalf("duplicate append failed: %+v", resp2.Error)
	}
	if !bytes.Equal(resp1.Result, resp2.Result) {
		t.Fatalf("duplicate request_id returned different results:\nfirst:  %s\nsecond: %s", string(resp1.Result), string(resp2.Result))
	}

	// Verify ledger head is still 1 (event was not appended twice).
	headResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "ledger.head",
	})
	var head api.LedgerHeadResult
	if err := json.Unmarshal(headResp.Result, &head); err != nil {
		t.Fatalf("unmarshal head: %v", err)
	}
	if head.Seq != 1 {
		t.Fatalf("head.Seq = %d after duplicate request_id, want 1", head.Seq)
	}

	// Same request_id with DIFFERENT params must return E_CONFLICT.
	conflictResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc":    "2.0",
		"id":         4,
		"request_id": "req-dup-001",
		"method":     "ledger.append",
		"params": map[string]any{
			"events": []map[string]any{
				{
					"kind":        "user_msg",
					"sensitivity": "public",
					"payload":     map[string]any{"text": "different-payload"},
				},
			},
		},
	})
	if conflictResp.Error == nil || conflictResp.Error.Data.Code != errs.E_CONFLICT {
		t.Fatalf("same request_id with different params: got %+v, want %s", conflictResp.Error, errs.E_CONFLICT)
	}
}

func Test50ConcurrentClients(t *testing.T) {
	sockPath, _, _, cleanup := startTestServer(t, nil)
	defer cleanup()

	const numClients = 50
	var wg sync.WaitGroup
	errCh := make(chan error, numClients)

	for i := 0; i < numClients; i++ {
		i := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			conn, err := dialAPIEndpointErr(sockPath)
			if err != nil {
				errCh <- fmt.Errorf("client %d dial: %w", i, err)
				return
			}
			defer conn.Close()
			r := bufio.NewReader(conn)

			// 1. core.hello
			helloReq, _ := json.Marshal(map[string]any{
				"jsonrpc": "2.0",
				"id":      1,
				"method":  "core.hello",
				"params":  map[string]any{"client_version": "0.1.0", "api": []string{"core.v1"}},
			})
			if _, err := conn.Write(append(helloReq, '\n')); err != nil {
				errCh <- fmt.Errorf("client %d write hello: %w", i, err)
				return
			}
			line, err := r.ReadBytes('\n')
			if err != nil {
				errCh <- fmt.Errorf("client %d read hello: %w", i, err)
				return
			}
			var helloResp rpcResponse
			if err := json.Unmarshal(line, &helloResp); err != nil || helloResp.Error != nil {
				errCh <- fmt.Errorf("client %d hello resp err=%v rpcErr=%+v", i, err, helloResp.Error)
				return
			}

			// 2. ledger.append
			appendReq, _ := json.Marshal(map[string]any{
				"jsonrpc":    "2.0",
				"id":         2,
				"request_id": fmt.Sprintf("client-%d-req-1", i),
				"method":     "ledger.append",
				"params": map[string]any{
					"events": []map[string]any{
						{
							"kind":        "user_msg",
							"sensitivity": "public",
							"payload":     map[string]any{"client": i},
						},
					},
				},
			})
			if _, err := conn.Write(append(appendReq, '\n')); err != nil {
				errCh <- fmt.Errorf("client %d write append: %w", i, err)
				return
			}
			line, err = r.ReadBytes('\n')
			if err != nil {
				errCh <- fmt.Errorf("client %d read append: %w", i, err)
				return
			}
			var appendResp rpcResponse
			if err := json.Unmarshal(line, &appendResp); err != nil || appendResp.Error != nil {
				errCh <- fmt.Errorf("client %d append resp err=%v rpcErr=%+v", i, err, appendResp.Error)
				return
			}
		}()
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}

	// Verify final head is 50 and hash chain verifies cleanly.
	conn := dialAPIEndpoint(t, sockPath)
	defer conn.Close()
	reader := bufio.NewReader(conn)

	headResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "ledger.head",
	})
	var head api.LedgerHeadResult
	if err := json.Unmarshal(headResp.Result, &head); err != nil {
		t.Fatalf("unmarshal head: %v", err)
	}
	if head.Seq != numClients {
		t.Fatalf("head.Seq after %d concurrent clients = %d, want %d", numClients, head.Seq, numClients)
	}

	verifyResp := sendRPC(t, conn, reader, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "ledger.verify",
	})
	var verifyRes api.LedgerVerifyResult
	if err := json.Unmarshal(verifyResp.Result, &verifyRes); err != nil || !verifyRes.OK {
		t.Fatalf("ledger.verify after 50 clients = %+v (err=%v), want ok=true", verifyRes, err)
	}
}
