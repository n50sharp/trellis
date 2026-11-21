package api

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

// takeoverServer has bus.attach registered as an echo takeover: after the response it
// reads lines and answers "got:<line>" until the client closes.
func takeoverServer(calls *atomic.Int32, ran chan<- struct{}) *Server {
	s := &Server{Principal: func(Peer) (string, error) { return "aux", nil }}
	s.Handle("bus.attach", func(context.Context, string, json.RawMessage) (any, *errs.Error) {
		calls.Add(1)
		return Takeover{Result: map[string]bool{"ok": true}, Run: func(_ context.Context, c io.ReadWriteCloser) {
			defer func() { ran <- struct{}{} }()
			r := bufio.NewReader(c)
			for {
				line, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if _, err := c.Write([]byte("got:" + line)); err != nil {
					return
				}
			}
		}}, nil
	})
	return s
}

func serveOne(t *testing.T, s *Server) (net.Conn, <-chan struct{}) {
	t.Helper()
	client, server := net.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.ServeConn(context.Background(), &memConn{Conn: server, peer: Peer{PID: 1}})
	}()
	t.Cleanup(func() { _ = client.Close() })
	_ = client.SetDeadline(time.Now().Add(3 * time.Second))
	return client, done
}

func TestTakeoverKeepsBufferedBytes(t *testing.T) {
	var calls atomic.Int32
	ran := make(chan struct{}, 4)
	s := takeoverServer(&calls, ran)
	client, done := serveOne(t, s)

	// The request and the first relayed bytes arrive in one write, so the bytes after the
	// request line sit in ServeConn's buffer when the takeover starts.
	go func() {
		_, _ = client.Write([]byte(`{"jsonrpc":"2.0","id":7,"method":"bus.attach","params":{}}` + "\nearly\n"))
	}()
	r := bufio.NewReader(client)
	line, err := r.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	var resp struct {
		ID     int             `json:"id"`
		Result map[string]bool `json:"result"`
		Error  json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal([]byte(line), &resp); err != nil || resp.ID != 7 || !resp.Result["ok"] || resp.Error != nil {
		t.Fatalf("response = %q (%v)", line, err)
	}
	if got, err := r.ReadString('\n'); err != nil || got != "got:early\n" {
		t.Fatalf("buffered bytes: %q, %v", got, err)
	}
	// A line that looks like a request is relayed, not served.
	go func() { _, _ = client.Write([]byte(`{"jsonrpc":"2.0","id":8,"method":"health.ping"}` + "\n")) }()
	if got, err := r.ReadString('\n'); err != nil || !strings.HasPrefix(got, `got:{"jsonrpc"`) {
		t.Fatalf("after takeover: %q, %v", got, err)
	}
	_ = client.Close()
	select {
	case <-ran:
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not return after the client closed")
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("ServeConn did not return after Run")
	}
}

func TestTakeoverRunEndClosesConn(t *testing.T) {
	s := &Server{Principal: func(Peer) (string, error) { return "aux", nil }}
	s.Handle("bus.attach", func(context.Context, string, json.RawMessage) (any, *errs.Error) {
		return Takeover{Result: map[string]bool{"ok": true}, Run: func(context.Context, io.ReadWriteCloser) {}}, nil
	})
	client, done := serveOne(t, s)
	go func() { _, _ = client.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"bus.attach"}` + "\n")) }()
	r := bufio.NewReader(client)
	if _, err := r.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	if _, err := r.ReadString('\n'); err != io.EOF {
		t.Fatalf("after Run returned: %v, want EOF", err)
	}
	<-done
}

func TestTakeoverLeavesNormalMethods(t *testing.T) {
	var calls atomic.Int32
	ran := make(chan struct{}, 4)
	s := takeoverServer(&calls, ran)

	c1, _ := serveOne(t, s)
	resp := callLine(t, c1, "health.ping")
	if _, ok := resp["result"]; !ok {
		t.Fatalf("health.ping = %v", resp)
	}
	// Same connection keeps serving requests after a normal method.
	if resp := callLine(t, c1, "health.ping"); resp["result"] == nil {
		t.Fatalf("second health.ping = %v", resp)
	}

	// A takeover with request_id is not cached: the second call runs the handler again.
	for i := 0; i < 2; i++ {
		c, done := serveOne(t, s)
		go func() {
			_, _ = c.Write([]byte(`{"jsonrpc":"2.0","id":1,"request_id":"r1","method":"bus.attach","params":{}}` + "\n"))
		}()
		line, err := bufio.NewReader(c).ReadString('\n')
		if err != nil || !strings.Contains(line, `"ok":true`) {
			t.Fatalf("attach %d: %q %v", i, line, err)
		}
		_ = c.Close()
		<-ran
		<-done
	}
	if calls.Load() != 2 {
		t.Fatalf("handler ran %d times, want 2 (takeover must not be replayed from cache)", calls.Load())
	}
}
