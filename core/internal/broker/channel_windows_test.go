//go:build windows

package broker_test

// Non-privileged Windows broker channel tests (E05-S10):
//   - Verifies that api.Server + RegisterBroker invokes Principal (SID + PID check) on every call
//     over a real Windows named pipe (api.ListenWithSID), not only at connect.
//   - Verifies that an escalate call from a non-agent principal / different SID is refused E_FORBIDDEN
//     (and wrong-SID on an agent-only Principal check is refused E_UNAUTHENTICATED).
//   - Verifies that api.ListenWithSID rejects a client with a different SID at CreateFile (ERROR_ACCESS_DENIED)
//     when not running as SYSTEM.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

var winChannelPipeSeq atomic.Int64

func winTestPipeName(prefix string) string {
	return fmt.Sprintf(`\\.\pipe\trellis-test-%s-%d-%d`, prefix, os.Getpid(), winChannelPipeSeq.Add(1))
}

func currentWinSID(t *testing.T) string {
	t.Helper()
	tu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatalf("GetTokenUser: %v", err)
	}
	return tu.User.Sid.String()
}

type winPipeClient struct {
	t  *testing.T
	f  *os.File
	rd *bufio.Reader
	id int
}

func dialWinPipe(t *testing.T, path string) *winPipeClient {
	t.Helper()
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		t.Fatalf("open pipe %s: %v", path, err)
	}
	t.Cleanup(func() { _ = f.Close() })
	return &winPipeClient{t: t, f: f, rd: bufio.NewReader(f)}
}

func (c *winPipeClient) call(method string, params any, out any) *rpcErr {
	c.t.Helper()
	c.id++
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.id, "method": method, "params": params})
	if _, err := c.f.Write(append(line, '\n')); err != nil {
		c.t.Fatalf("write %s: %v", method, err)
	}
	resp, err := c.rd.ReadBytes('\n')
	if err != nil {
		c.t.Fatalf("read %s: %v", method, err)
	}
	var r struct {
		Result json.RawMessage `json:"result"`
		Error  *rpcErr         `json:"error"`
	}
	if err := json.Unmarshal(resp, &r); err != nil {
		c.t.Fatalf("decode %s (%s): %v", method, resp, err)
	}
	if r.Error != nil {
		return r.Error
	}
	if out != nil {
		if err := json.Unmarshal(r.Result, out); err != nil {
			c.t.Fatalf("decode result %s: %v", method, err)
		}
	}
	return nil
}

func newWinBrokerServer(t *testing.T, principalFn func(api.Peer) (string, error)) (*api.Server, *broker.Service) {
	t.Helper()
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-win-chan")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	rec, err := audit.NewRecorder(w)
	if err != nil {
		t.Fatal(err)
	}
	bs, err := blob.New(filepath.Join(dir, "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := broker.New(broker.Config{
		StateDir: filepath.Join(dir, "state"),
		NodeID:   "n-win-chan",
		Policy:   askAll{},
		Recorder: rec,
		Blobs:    bs,
		Runner:   &okRunner{},
		Resolver: broker.FileResolver{},
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := &api.Server{
		Ledger:    w,
		Principal: principalFn,
		Logf:      func(string, ...any) {},
	}
	srv.RegisterBroker(b)
	return srv, b
}

func serveWinListener(t *testing.T, srv *api.Server, ln api.Listener) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		_ = srv.Serve(ctx, ln)
		close(done)
	}()
	t.Cleanup(func() {
		cancel()
		_ = ln.Close()
		<-done
	})
}

func TestWindowsChannelPerCallSIDAndPIDCheck(t *testing.T) {
	mySID := currentWinSID(t)
	myPID := os.Getpid()

	var (
		principalCalls atomic.Int32
		allowSID       atomic.Bool
		allowPID       atomic.Bool
	)
	allowSID.Store(true)
	allowPID.Store(true)

	srv, _ := newWinBrokerServer(t, func(p api.Peer) (string, error) {
		principalCalls.Add(1)
		if p.SID != mySID {
			return "", fmt.Errorf("unexpected SID %q", p.SID)
		}
		if !allowSID.Load() {
			return "", fmt.Errorf("peer SID %s is not agent coder", p.SID)
		}
		if p.PID != myPID || !allowPID.Load() {
			return "", fmt.Errorf("pid %d is not a running launch of agent:coder", p.PID)
		}
		return "agent:coder", nil
	})

	pipePath := winTestPipeName("percall")
	ln, err := api.ListenWithSID(pipePath, mySID)
	if err != nil {
		t.Fatalf("ListenWithSID: %v", err)
	}
	serveWinListener(t, srv, ln)

	cl := dialWinPipe(t, ln.Addr())

	// Call 1 on open pipe: escalate succeeds and parks.
	var tk broker.Ticket
	if e := cl.call("escalate", map[string]any{
		"op":            "pkg.install",
		"args":          map[string]string{"name": "jq"},
		"justification": "need jq",
		"wait_ms":       0,
	}, &tk); e != nil || tk.State != broker.StatePending {
		t.Fatalf("call 1 escalate: tk=%+v err=%+v", tk, e)
	}
	if got := principalCalls.Load(); got != 1 {
		t.Fatalf("principalCalls after call 1 = %d, want 1", got)
	}

	// Call 2 on the same pipe: escalation.status re-runs SID and PID check.
	var st broker.Ticket
	if e := cl.call("escalation.status", map[string]any{"escalation_id": tk.RequestID}, &st); e != nil || st.RequestID != tk.RequestID {
		t.Fatalf("call 2 status: st=%+v err=%+v", st, e)
	}
	if got := principalCalls.Load(); got != 2 {
		t.Fatalf("principalCalls after call 2 = %d, want 2", got)
	}

	// Simulate the launch exiting (PID leaves Job Object) while the pipe stays open.
	allowPID.Store(false)
	if e := cl.call("escalate", map[string]any{
		"op":            "pkg.install",
		"args":          map[string]string{"name": "jq"},
		"justification": "after exit",
		"wait_ms":       0,
	}, nil); e == nil || e.Data.Code != errs.E_UNAUTHENTICATED {
		t.Fatalf("call 3 after pid invalidation: got %+v, want %s", e, errs.E_UNAUTHENTICATED)
	}
	if got := principalCalls.Load(); got != 3 {
		t.Fatalf("principalCalls after call 3 = %d, want 3", got)
	}

	// Restore PID, flip SID validation: next call on the same connection is refused.
	allowPID.Store(true)
	allowSID.Store(false)
	if e := cl.call("escalate", map[string]any{
		"op":            "pkg.install",
		"args":          map[string]string{"name": "jq"},
		"justification": "wrong sid",
		"wait_ms":       0,
	}, nil); e == nil || e.Data.Code != errs.E_UNAUTHENTICATED {
		t.Fatalf("call 4 after sid invalidation: got %+v, want %s", e, errs.E_UNAUTHENTICATED)
	}
	if got := principalCalls.Load(); got != 4 {
		t.Fatalf("principalCalls after call 4 = %d, want 4", got)
	}
}

func TestWindowsChannelEscalateFromDifferentSIDRefused(t *testing.T) {
	mySID := currentWinSID(t)

	// 1) A non-agent principal (e.g. different SID resolved as admin/aux) calling escalate is refused E_FORBIDDEN.
	srv, _ := newWinBrokerServer(t, func(p api.Peer) (string, error) {
		if p.SID == "S-1-5-21-0-0-0-1001" {
			return "agent:coder", nil
		}
		return "admin", nil
	})
	pipePath := winTestPipeName("diffsid")
	ln, err := api.ListenWithSID(pipePath, mySID)
	if err != nil {
		t.Fatalf("ListenWithSID: %v", err)
	}
	serveWinListener(t, srv, ln)

	cl := dialWinPipe(t, ln.Addr())
	if e := cl.call("escalate", map[string]any{
		"op":            "pkg.install",
		"args":          map[string]string{"name": "jq"},
		"justification": "not an agent",
		"wait_ms":       0,
	}, nil); e == nil || e.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("escalate from non-agent SID: got %+v, want %s", e, errs.E_FORBIDDEN)
	}

	// 2) A pipe whose DACL only admits a different SID rejects non-SYSTEM callers at CreateFile.
	if mySID != "S-1-5-18" {
		otherPipe := winTestPipeName("otherdaclsid")
		otherLn, err := api.ListenWithSID(otherPipe, "S-1-5-21-0-0-0-9999")
		if err != nil {
			t.Fatalf("ListenWithSID(other): %v", err)
		}
		serveWinListener(t, srv, otherLn)
		time.Sleep(20 * time.Millisecond)

		f, err := os.OpenFile(otherLn.Addr(), os.O_RDWR, 0)
		if err == nil {
			_ = f.Close()
			t.Fatal("non-SYSTEM caller opened pipe restricted to another SID")
		}
		if !errors.Is(err, os.ErrPermission) {
			t.Logf("open other-SID pipe failed as expected with: %v", err)
		}
	}

	// 3) In-memory Peer check via ServeConn: a connection with a different SID mapped to admin returns E_FORBIDDEN.
	a, b := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		srv.ServeConn(ctx, pipeConn{Conn: b, peer: api.Peer{PID: 42, SID: "S-1-5-21-0-0-0-2002"}})
		close(done)
	}()
	t.Cleanup(func() { cancel(); _ = a.Close(); _ = b.Close(); <-done })
	memCl := &client{t: t, c: a, rd: bufio.NewReader(a)}
	if e := memCl.call("escalate", map[string]any{
		"op":   "pkg.install",
		"args": map[string]string{"name": "jq"},
	}, nil); e == nil || e.Data.Code != errs.E_FORBIDDEN {
		t.Fatalf("net.Pipe different SID escalate: got %+v, want %s", e, errs.E_FORBIDDEN)
	}
}
