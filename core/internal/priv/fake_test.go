package priv

import (
	"context"
	"errors"
	"io"
	"net"
	"sync"
)

type call struct{ Op, A, B, C string }

type fakeOps struct {
	mu    sync.Mutex
	calls []call
	fail  error
}

func (f *fakeOps) rec(c call) { f.mu.Lock(); f.calls = append(f.calls, c); f.mu.Unlock() }
func (f *fakeOps) CreateAccount(_ context.Context, n string) (Response, error) {
	f.rec(call{Op: "create", A: n})
	return Response{OK: true, UID: 1234, GID: 1234}, f.fail
}
func (f *fakeOps) DeleteAccount(_ context.Context, n string) error {
	f.rec(call{Op: "delete", A: n})
	return f.fail
}
func (f *fakeOps) ApplyACL(_ context.Context, p, a, r string) error {
	f.rec(call{"acl", p, a, r})
	return f.fail
}
func (f *fakeOps) count() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.calls) }

// pipeServer wires a Client to a Server over net.Pipe with a fake peer id.
func pipeServer(srv *Server, peer string) *Client {
	srv.PeerOf = func(io.ReadWriteCloser) (string, error) {
		if peer == "" {
			return "", errors.New("no peer")
		}
		return peer, nil
	}
	return &Client{Dial: func(ctx context.Context) (io.ReadWriteCloser, error) {
		a, b := net.Pipe()
		go srv.Handle(ctx, b)
		return a, nil
	}}
}
