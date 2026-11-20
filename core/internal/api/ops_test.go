package api_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/telemetry"
)

var opsTestSeq atomic.Uint64

func testOpsEndpoint(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		return fmt.Sprintf(`\\.\pipe\trellis-test-ops-%d-%d`, os.Getpid(), opsTestSeq.Add(1))
	}
	dir, err := os.MkdirTemp("/tmp", "tr-ops-*")
	if err != nil {
		dir, err = os.MkdirTemp("", "tr-ops-*")
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return filepath.Join(dir, "core.sock")
}

func dialOpsEndpoint(t *testing.T, ep string) io.ReadWriteCloser {
	t.Helper()
	if runtime.GOOS == "windows" {
		for i := 0; i < 10; i++ {
			f, err := os.OpenFile(ep, os.O_RDWR, 0)
			if err == nil {
				return f
			}
			time.Sleep(10 * time.Millisecond)
		}
		f, err := os.OpenFile(ep, os.O_RDWR, 0)
		if err != nil {
			t.Fatalf("open pipe %s: %v", ep, err)
		}
		return f
	}
	conn, err := net.DialTimeout("unix", ep, 2*time.Second)
	if err != nil {
		t.Fatalf("dial unix %s: %v", ep, err)
	}
	return conn
}

func sendOpsRPC(t *testing.T, rw io.ReadWriter, r *bufio.Reader, req map[string]any) rpcResponse {
	t.Helper()
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("marshal req: %v", err)
	}
	raw = append(raw, '\n')
	if _, err := rw.Write(raw); err != nil {
		t.Fatalf("write req: %v", err)
	}
	line, err := r.ReadBytes('\n')
	if err != nil {
		t.Fatalf("read resp: %v", err)
	}
	var resp rpcResponse
	if err := json.Unmarshal(line, &resp); err != nil {
		t.Fatalf("unmarshal resp %q: %v", string(line), err)
	}
	return resp
}

func startOpsServer(t *testing.T, withStores bool, principalFn func(api.Peer) (string, error)) (string, *stop.Store, *telemetry.Recorder, *blob.Store, *ledger.Writer, func()) {
	t.Helper()
	dir := t.TempDir()
	ep := testOpsEndpoint(t)
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-ops01")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}

	var (
		st *stop.Store
		rc *telemetry.Recorder
		bs *blob.Store
	)
	if withStores {
		st, err = stop.NewStore(stop.Config{StateDir: filepath.Join(dir, "core"), Ledger: w})
		if err != nil {
			_ = w.Close()
			t.Fatalf("stop.NewStore: %v", err)
		}
		rc = telemetry.NewRecorder(telemetry.Config{})
		bs, err = blob.New(filepath.Join(dir, "blobs"))
		if err != nil {
			_ = w.Close()
			t.Fatalf("blob.New: %v", err)
		}
	}

	srv := &api.Server{
		Ledger:    w,
		Principal: principalFn,
		Stop:      st,
		Recorder:  rc,
		Blobs:     bs,
		NodeID:    "n-ops01",
	}
	ln, err := api.Listen(ep)
	if err != nil {
		_ = w.Close()
		t.Fatalf("api.Listen(%s): %v", ep, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()

	cleanup := func() {
		cancel()
		_ = ln.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Errorf("server did not stop within 2s")
		}
		_ = w.Close()
	}
	return ep, st, rc, bs, w, cleanup
}

func TestOpsStopAndFlightRecorderMethods(t *testing.T) {
	var principal atomic.Value
	principal.Store("admin")
	ep, st, rc, bs, w, cleanup := startOpsServer(t, true, func(api.Peer) (string, error) {
		return principal.Load().(string), nil
	})
	defer cleanup()

	rc.Record("core", "booting")
	rc.Record("aux", "stderr line 1")

	conn := dialOpsEndpoint(t, ep)
	defer conn.Close()
	r := bufio.NewReader(conn)

	// 1. Permission checks across X, G, P, A.
	for _, tc := range []struct {
		principal string
		method    string
		params    map[string]any
		wantErr   string
	}{
		{"plugin:p1@n1", "stop.status", nil, errs.E_FORBIDDEN},
		{"aux", "stop.set", map[string]any{"scope": "node", "kill_inflight": true}, errs.E_FORBIDDEN},
		{"agent:coder", "stop.set", map[string]any{"scope": "node"}, errs.E_FORBIDDEN},
		{"plugin:p1@n1", "stop.set", map[string]any{"scope": "node"}, errs.E_FORBIDDEN},
		{"aux", "stop.clear", map[string]any{"scope": "node"}, errs.E_FORBIDDEN},
		{"agent:coder", "stop.clear", map[string]any{"scope": "node"}, errs.E_FORBIDDEN},
		{"agent:coder", "telemetry.flight_recorder", nil, errs.E_FORBIDDEN},
		{"plugin:p1@n1", "telemetry.flight_recorder", nil, errs.E_FORBIDDEN},
	} {
		principal.Store(tc.principal)
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": tc.method, "params": tc.params,
		})
		if resp.Error == nil || resp.Error.Data.Code != tc.wantErr {
			t.Fatalf("%s as %s: got (%s, %+v), want %s", tc.method, tc.principal, resp.Result, resp.Error, tc.wantErr)
		}
	}

	// 2. stop.set fleet -> E_UNAVAILABLE in M1.
	principal.Store("admin")
	resp := sendOpsRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0", "id": 2, "method": "stop.set",
		"params": map[string]any{"scope": "fleet", "kill_inflight": true},
	})
	if resp.Error == nil || resp.Error.Data.Code != errs.E_UNAVAILABLE {
		t.Fatalf("stop.set fleet = (%s, %+v), want E_UNAVAILABLE", resp.Result, resp.Error)
	}

	// 3. stop.set node -> succeeds, readable via stop.status for aux, agent, admin.
	resp = sendOpsRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0", "id": 3, "method": "stop.set",
		"params": map[string]any{"scope": "node", "kill_inflight": true},
	})
	if resp.Error != nil {
		t.Fatalf("stop.set node error: %+v", resp.Error)
	}
	if err := st.Guard(); err == nil {
		t.Fatal("st.Guard() = nil after stop.set, want E_STOPPED")
	}

	for _, p := range []string{"aux", "agent:coder", "admin"} {
		principal.Store(p)
		sResp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 4, "method": "stop.status",
		})
		if sResp.Error != nil {
			t.Fatalf("stop.status as %s: %+v", p, sResp.Error)
		}
		var got stop.Status
		if err := json.Unmarshal(sResp.Result, &got); err != nil {
			t.Fatalf("unmarshal stop.status: %v", err)
		}
		if !got.Local || got.Fleet || got.By != "admin" || !got.KillInflight || got.Since == nil {
			t.Fatalf("stop.status as %s = %+v", p, got)
		}
	}

	// 4. stop.clear node -> clears stop and records ledger events.
	principal.Store("admin")
	resp = sendOpsRPC(t, conn, r, map[string]any{
		"jsonrpc": "2.0", "id": 5, "method": "stop.clear",
		"params": map[string]any{"scope": "node"},
	})
	if resp.Error != nil {
		t.Fatalf("stop.clear error: %+v", resp.Error)
	}
	if err := st.Guard(); err != nil {
		t.Fatalf("st.Guard() after clear = %v", err)
	}

	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(evs) != 2 || evs[0].Kind != events.KindStopSet || evs[1].Kind != events.KindStopCleared {
		t.Fatalf("ledger events = %+v, want stop_set then stop_cleared", evs)
	}

	// 5. telemetry.flight_recorder -> snapshot -> JSONL -> blob store -> {blob_ref}.
	for _, p := range []string{"aux", "admin"} {
		principal.Store(p)
		fResp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 6, "method": "telemetry.flight_recorder",
		})
		if fResp.Error != nil {
			t.Fatalf("telemetry.flight_recorder as %s: %+v", p, fResp.Error)
		}
		var res api.FlightRecorderResult
		if err := json.Unmarshal(fResp.Result, &res); err != nil {
			t.Fatalf("unmarshal flight_recorder: %v", err)
		}
		rcReader, err := bs.Get(blob.Hash(res.BlobRef))
		if err != nil {
			t.Fatalf("Blobs.Get(%s): %v", res.BlobRef, err)
		}
		data, err := io.ReadAll(rcReader)
		_ = rcReader.Close()
		if err != nil {
			t.Fatal(err)
		}
		text := string(data)
		if !strings.Contains(text, `"booting"`) || !strings.Contains(text, `"stderr line 1"`) {
			t.Fatalf("flight recorder JSONL = %q, missing expected entries", text)
		}
	}
}

func TestOpsNilFieldsReturnUnavailable(t *testing.T) {
	ep, _, _, _, _, cleanup := startOpsServer(t, false, func(api.Peer) (string, error) {
		return "admin", nil
	})
	defer cleanup()

	conn := dialOpsEndpoint(t, ep)
	defer conn.Close()
	r := bufio.NewReader(conn)

	for _, tc := range []struct {
		method string
		params map[string]any
	}{
		{"stop.status", nil},
		{"stop.set", map[string]any{"scope": "node"}},
		{"stop.clear", map[string]any{"scope": "node"}},
		{"telemetry.flight_recorder", nil},
	} {
		resp := sendOpsRPC(t, conn, r, map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": tc.method, "params": tc.params,
		})
		if resp.Error == nil || resp.Error.Data.Code != errs.E_UNAVAILABLE {
			t.Fatalf("%s with nil store = (%s, %+v), want E_UNAVAILABLE", tc.method, resp.Result, resp.Error)
		}
	}
}
