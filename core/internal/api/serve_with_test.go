package api

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

// memListener is an in-memory Listener (net.Pipe) so the test runs the same on every OS.
type memListener struct {
	conns     chan Conn
	closed    chan struct{}
	closeOnce sync.Once
}

type memConn struct {
	net.Conn
	peer Peer
}

func (c *memConn) Peer() Peer { return c.peer }

func newMemListener() *memListener {
	return &memListener{conns: make(chan Conn), closed: make(chan struct{})}
}

func (l *memListener) Accept() (Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *memListener) Close() error {
	l.closeOnce.Do(func() { close(l.closed) })
	return nil
}

func (l *memListener) Addr() string { return "mem" }

func (l *memListener) dial(t *testing.T, peer Peer) net.Conn {
	t.Helper()
	client, server := net.Pipe()
	select {
	case l.conns <- &memConn{Conn: server, peer: peer}:
	case <-time.After(2 * time.Second):
		t.Fatal("listener did not accept")
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func callLine(t *testing.T, c net.Conn, method string) map[string]json.RawMessage {
	t.Helper()
	_ = c.SetDeadline(time.Now().Add(2 * time.Second))
	req := `{"jsonrpc":"2.0","id":1,"method":"` + method + `","params":{}}` + "\n"
	if _, err := c.Write([]byte(req)); err != nil {
		t.Fatalf("write: %v", err)
	}
	line, err := bufio.NewReader(c).ReadBytes('\n')
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var resp map[string]json.RawMessage
	if err := json.Unmarshal(line, &resp); err != nil {
		t.Fatalf("decode %s: %v", line, err)
	}
	return resp
}

func TestServeWithUsesItsOwnPrincipal(t *testing.T) {
	srv := &Server{
		NodeID:    "n-test",
		Principal: func(Peer) (string, error) { return "aux", nil },
		Logf:      func(string, ...any) {},
	}
	srv.Handle("proc.list", func(_ context.Context, principal string, _ json.RawMessage) (any, *errs.Error) {
		return map[string]string{"seen": principal}, nil
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	auxLn, agentLn := newMemListener(), newMemListener()
	done := make(chan struct{}, 2)
	go func() { _ = srv.Serve(ctx, auxLn); done <- struct{}{} }()
	go func() {
		_ = srv.ServeWith(ctx, agentLn, func(p Peer) (string, error) {
			if p.PID == 42 {
				return "agent:coder", nil
			}
			return "", errors.New("not a launch of coder")
		})
		done <- struct{}{}
	}()

	hello := func(c net.Conn) string {
		resp := callLine(t, c, "core.hello")
		var res HelloResult
		if err := json.Unmarshal(resp["result"], &res); err != nil {
			t.Fatalf("core.hello: %s", resp["error"])
		}
		return res.Principal
	}
	if got := hello(auxLn.dial(t, Peer{PID: 7})); got != "aux" {
		t.Fatalf("aux endpoint principal = %q", got)
	}
	agentConn := agentLn.dial(t, Peer{PID: 42})
	if got := hello(agentConn); got != "agent:coder" {
		t.Fatalf("agent endpoint principal = %q", got)
	}
	// Same handlers and the same permission table: proc.list is X/A only.
	if resp := callLine(t, agentConn, "proc.list"); resp["error"] == nil || !strings.Contains(string(resp["error"]), errs.E_FORBIDDEN) {
		t.Fatalf("agent proc.list = %s, want E_FORBIDDEN", resp["error"])
	}
	if resp := callLine(t, auxLn.dial(t, Peer{PID: 7}), "proc.list"); !strings.Contains(string(resp["result"]), `"seen":"aux"`) {
		t.Fatalf("aux proc.list = %s %s", resp["result"], resp["error"])
	}
	// A peer the endpoint's resolver refuses gets no method at all.
	if resp := callLine(t, agentLn.dial(t, Peer{PID: 43}), "core.hello"); resp["error"] == nil {
		t.Fatalf("refused peer got %s", resp["result"])
	}
	if srv.Principal == nil {
		t.Fatal("ServeWith replaced the server's own resolver")
	}

	cancel()
	for i := 0; i < 2; i++ {
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("Serve/ServeWith did not return after cancel")
		}
	}
}

func TestServeWithNeedsResolver(t *testing.T) {
	if err := (&Server{}).ServeWith(context.Background(), newMemListener(), nil); err == nil {
		t.Fatal("ServeWith(nil resolver) succeeded")
	}
}
