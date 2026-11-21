package proc

import (
	"bufio"
	"encoding/json"
	"net"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
)

// pipeListener hands one in-memory connection (net.Pipe) to api.Server, so method
// dispatch is tested the same way on every OS.
type pipeListener struct {
	conns     chan api.Conn
	closed    chan struct{}
	closeOnce sync.Once
}

type pipeConn struct{ net.Conn }

func (pipeConn) Peer() api.Peer { return api.Peer{PID: 1} }

func newPipeListener() *pipeListener {
	return &pipeListener{conns: make(chan api.Conn), closed: make(chan struct{})}
}

func (l *pipeListener) Accept() (api.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *pipeListener) Close() error { l.closeOnce.Do(func() { close(l.closed) }); return nil }
func (l *pipeListener) Addr() string { return "pipe" }

// call sends one JSON-RPC request and returns its result or its error code.
func (l *pipeListener) call(t *testing.T, method string, params any) (json.RawMessage, string) {
	t.Helper()
	client, server := net.Pipe()
	defer client.Close()
	l.conns <- pipeConn{server}
	_ = client.SetDeadline(time.Now().Add(2 * time.Second))
	req, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if _, err := client.Write(append(req, '\n')); err != nil {
		t.Fatalf("write: %v", err)
	}
	line, err := bufio.NewReader(client).ReadBytes('\n')
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var resp struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Data struct {
				Code string `json:"code"`
			} `json:"data"`
		} `json:"error"`
	}
	if err := json.Unmarshal(line, &resp); err != nil {
		t.Fatalf("decode %s: %v", line, err)
	}
	if resp.Error != nil {
		return nil, resp.Error.Data.Code
	}
	return resp.Result, ""
}
