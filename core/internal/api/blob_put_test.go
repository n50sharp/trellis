package api_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

func postBlobHTTP(t *testing.T, conn io.ReadWriter, br *bufio.Reader, path, contentType string, body []byte) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, "http://core"+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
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

func TestBlobPutHTTPRoundTripAndDedup(t *testing.T) {
	var principal atomic.Value
	principal.Store("aux")

	ep, _, _, bs, _, cleanup := startOpsServer(t, true, func(api.Peer) (string, error) {
		return principal.Load().(string), nil
	})
	defer cleanup()

	payload := []byte("fake-jpeg-frame-bytes-0123456789")
	sum := sha256.Sum256(payload)
	wantHash := "sha256:" + hex.EncodeToString(sum[:])

	// 1. Streaming HTTP POST as aux, then agent:coder; identical content stored once.
	var firstRes api.BlobPutResult
	for _, p := range []string{"aux", "agent:coder"} {
		principal.Store(p)
		conn := dialOpsEndpoint(t, ep)
		resp, raw := postBlobHTTP(t, conn, bufio.NewReader(conn), "/blob/put", "image/jpeg", payload)
		conn.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: status %d body %q", p, resp.StatusCode, raw)
		}
		var res api.BlobPutResult
		if err := json.Unmarshal([]byte(raw), &res); err != nil {
			t.Fatalf("%s: unmarshal: %v", p, err)
		}
		if res.SHA256 != wantHash || res.Size != int64(len(payload)) {
			t.Fatalf("%s: got %+v, want sha256=%s size=%d", p, res, wantHash, len(payload))
		}
		if firstRes.SHA256 == "" {
			firstRes = res
		}
	}

	// Verify only one file exists in the shard dir for identical content.
	blobPath, err := bs.Path(blob.Hash(firstRes.SHA256))
	if err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(filepath.Dir(blobPath))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("shard dir entries = %d, want 1", len(entries))
	}

	// 2. Round trip with blob.get over JSON-RPC.
	rpcConn := dialOpsEndpoint(t, ep)
	defer rpcConn.Close()
	r := bufio.NewReader(rpcConn)
	getResp := sendOpsRPC(t, rpcConn, r, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "blob.get",
		"params":  map[string]any{"ref": firstRes.SHA256},
	})
	if getResp.Error != nil {
		t.Fatalf("blob.get: %+v", getResp.Error)
	}
	var getRes api.BlobGetResult
	if err := json.Unmarshal(getResp.Result, &getRes); err != nil {
		t.Fatal(err)
	}
	gotBytes, err := base64.StdEncoding.DecodeString(getRes.Data)
	if err != nil || !bytes.Equal(gotBytes, payload) {
		t.Fatalf("blob.get round-trip mismatch: err=%v len=%d", err, len(gotBytes))
	}

	// 3. admin principal is refused with 403 E_FORBIDDEN.
	principal.Store("admin")
	adminConn := dialOpsEndpoint(t, ep)
	resp, raw := postBlobHTTP(t, adminConn, bufio.NewReader(adminConn), "/blob/put", "application/octet-stream", payload)
	adminConn.Close()
	if resp.StatusCode != http.StatusForbidden || httpErrorCode(t, raw) != errs.E_FORBIDDEN {
		t.Fatalf("admin blob.put: status=%d body=%q", resp.StatusCode, raw)
	}

	// 4. Malformed Content-Type is refused with 400 E_BAD_REQUEST.
	principal.Store("aux")
	badCTConn := dialOpsEndpoint(t, ep)
	resp, raw = postBlobHTTP(t, badCTConn, bufio.NewReader(badCTConn), "/blob/put", "bad/type;=", payload)
	badCTConn.Close()
	if resp.StatusCode != http.StatusBadRequest || httpErrorCode(t, raw) != errs.E_BAD_REQUEST {
		t.Fatalf("bad content-type: status=%d body=%q", resp.StatusCode, raw)
	}
}

func TestBlobPutOversizeRefused(t *testing.T) {
	ep, _, _, bs, _, cleanup := startOpsServer(t, true, func(api.Peer) (string, error) {
		return "aux", nil
	})
	defer cleanup()

	// Exact 16 MiB succeeds.
	exact := bytes.Repeat([]byte{'a'}, api.MaxBlobPutBytes)
	conn := dialOpsEndpoint(t, ep)
	resp, raw := postBlobHTTP(t, conn, bufio.NewReader(conn), "/blob", "application/octet-stream", exact)
	conn.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("exact 16 MiB failed: status=%d body=%q", resp.StatusCode, raw)
	}

	// 16 MiB + 1 byte is refused and not stored (Content-Length check + streaming chunked cap).
	over := bytes.Repeat([]byte{'b'}, api.MaxBlobPutBytes+1)
	overSum := sha256.Sum256(over)
	overHash := blob.Hash("sha256:" + hex.EncodeToString(overSum[:]))

	conn2 := dialOpsEndpoint(t, ep)
	resp2, raw2 := postBlobHTTP(t, conn2, bufio.NewReader(conn2), "/blob/put", "application/octet-stream", over)
	conn2.Close()
	if resp2.StatusCode != http.StatusRequestEntityTooLarge || httpErrorCode(t, raw2) != errs.E_BAD_REQUEST {
		t.Fatalf("oversize blob.put: status=%d body=%q", resp2.StatusCode, raw2)
	}
	if bs.Has(overHash) {
		t.Fatalf("oversize blob %s was stored", overHash)
	}

	// Chunked oversize (ContentLength == -1) is also refused by limitedCountingReader without storing.
	req, err := http.NewRequest(http.MethodPost, "http://core/blob/put", bytes.NewReader(over))
	if err != nil {
		t.Fatal(err)
	}
	req.ContentLength = -1
	req.TransferEncoding = []string{"chunked"}
	req.Header.Set("Content-Type", "application/octet-stream")
	var reqBuf bytes.Buffer
	if err := req.Write(&reqBuf); err != nil {
		t.Fatal(err)
	}
	conn3 := dialOpsEndpoint(t, ep)
	if _, err := conn3.Write(reqBuf.Bytes()); err != nil {
		t.Fatal(err)
	}
	resp3, err := http.ReadResponse(bufio.NewReader(conn3), req)
	if err != nil {
		t.Fatal(err)
	}
	raw3, _ := io.ReadAll(resp3.Body)
	resp3.Body.Close()
	conn3.Close()
	if resp3.StatusCode != http.StatusRequestEntityTooLarge || httpErrorCode(t, string(raw3)) != errs.E_BAD_REQUEST {
		t.Fatalf("chunked oversize blob.put: status=%d body=%q", resp3.StatusCode, raw3)
	}
	if bs.Has(overHash) {
		t.Fatalf("chunked oversize blob %s was stored", overHash)
	}
}

func TestEscalateOpPermissionsGate(t *testing.T) {
	ep, _, _, _, _, cleanup := startOpsServer(t, true, func(api.Peer) (string, error) {
		return "aux", nil
	})
	defer cleanup()

	conn := dialOpsEndpoint(t, ep)
	defer conn.Close()
	r := bufio.NewReader(conn)

	// aux calling escalate with another op is rejected at the API method gate with E_FORBIDDEN.
	resp := sendOpsRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "escalate",
		"params":  map[string]any{"op": "pkg.install", "args": map[string]string{"name": "jq"}},
	})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("aux pkg.install: got (%s, %+v), want E_FORBIDDEN", resp.Result, resp.Error)
	}

	// aux calling escalate with op app.act passes the API method gate (reaches broker, E_UNAVAILABLE when no broker registered).
	resp2 := sendOpsRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "escalate",
		"params":  map[string]any{"op": "app.act", "args": map[string]any{"pane_id": "p1"}},
	})
	if resp2.Error == nil || resp2.Error.Data.Code == errs.E_FORBIDDEN {
		t.Fatalf("aux app.act was blocked at method gate: %+v", resp2.Error)
	}
}

type countRunner struct{ n atomic.Int32 }

func (r *countRunner) Run(context.Context, broker.Grant, broker.Action) (broker.Transcript, error) {
	r.n.Add(1)
	return broker.Transcript{}, nil
}

// TestAppActConsumeOverRPC drives spec 008 scenario 5 through the API: aux escalates app.act, the owner
// approves (nothing runs), aux consumes once; a second consume is E_CONFLICT.
func TestAppActConsumeOverRPC(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-ops01")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	rec, _ := audit.NewRecorder(w)
	bs, _ := blob.New(filepath.Join(dir, "blobs"))
	runner := &countRunner{}
	b, err := broker.New(broker.Config{StateDir: filepath.Join(dir, "state"), NodeID: "n-ops01", Recorder: rec,
		Blobs: bs, Runner: runner, Resolver: broker.FileResolver{}})
	if err != nil {
		t.Fatal(err)
	}
	var who atomic.Value
	srv := &api.Server{Ledger: w, NodeID: "n-ops01", Principal: func(api.Peer) (string, error) { return who.Load().(string), nil }}
	srv.RegisterBroker(b)
	ep := testOpsEndpoint(t)
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	cctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(cctx, ln) }()
	defer func() { cancel(); _ = ln.Close(); <-done }()

	id := 0
	call := func(principal, method string, params any) rpcResponse {
		t.Helper()
		who.Store(principal)
		conn := dialOpsEndpoint(t, ep)
		defer conn.Close()
		id++
		return sendOpsRPC(t, conn, bufio.NewReader(conn), map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	}
	paneDigest := "sha256:" + strings.Repeat("c", 64)
	args := map[string]any{"pane_id": "pane-1", "step": 1, "digest": paneDigest, "class": "delete",
		"label": "Delete order", "origin": "https://shop.example"}
	resp := call("aux", "escalate", map[string]any{"op": "app.act", "args": args, "wait_ms": 0})
	var tk broker.Ticket
	if resp.Error != nil || json.Unmarshal(resp.Result, &tk) != nil || tk.State != broker.StatePending {
		t.Fatalf("aux escalate app.act: %s %+v", resp.Result, resp.Error)
	}
	if resp := call("admin", "approvals.decide", map[string]any{"id": tk.RequestID, "decision": "approve"}); resp.Error != nil {
		t.Fatalf("approve: %+v", resp.Error)
	}
	if runner.n.Load() != 0 {
		t.Fatalf("approved app.act ran the helper %d times", runner.n.Load())
	}
	consume := map[string]any{"escalation_id": tk.RequestID, "digest": paneDigest}
	if resp := call("agent:coder", "escalation.consume", consume); resp.Error == nil || resp.Error.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("agent consume: %s %+v", resp.Result, resp.Error)
	}
	resp = call("aux", "escalation.consume", consume)
	if resp.Error != nil || json.Unmarshal(resp.Result, &tk) != nil || tk.State != broker.StateDone {
		t.Fatalf("consume: %s %+v", resp.Result, resp.Error)
	}
	if resp := call("aux", "escalation.consume", consume); resp.Error == nil || resp.Error.Data.Code != errs.E_CONFLICT {
		t.Fatalf("second consume: %s %+v", resp.Result, resp.Error)
	}
}
