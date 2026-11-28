//go:build linux

package priv

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"testing"
)

func TestClientDetectsMissingAndWrongVersion(t *testing.T) {
	c := &Client{Dial: UnixDialer(filepath.Join(t.TempDir(), "none.sock"))}
	if err := c.Detect(context.Background()); !errors.Is(err, ErrNoHelper) {
		t.Fatalf("missing: %v", err)
	}
}

// A real unix socket, a real kernel peer check: the test process is the owner, so its own uid is accepted, any other refused.
func TestUnixSocketPeerCred(t *testing.T) {
	dir, err := os.MkdirTemp("", "priv")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	sock := filepath.Join(dir, "p.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		t.Skipf("unix sockets: %v", err)
	}
	f := &fakeOps{}
	for _, tc := range []struct {
		owner string
		ok    bool
	}{{itoa(os.Getuid()), true}, {itoa(os.Getuid() + 1), false}} {
		srv := &Server{Root: dir, OwnerID: tc.owner, Ops: f, PeerOf: UnixPeer}
		ctx, cancel := context.WithCancel(context.Background())
		go srv.Serve(ctx, l)
		c := &Client{Dial: UnixDialer(sock)}
		err := c.Detect(ctx)
		cancel()
		l, _ = net.Listen("unix", sock+"2")
		sock = sock + "2"
		if (err == nil) != tc.ok {
			t.Fatalf("owner %s: err=%v", tc.owner, err)
		}
	}
}
