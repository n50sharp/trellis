package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"strings"
	"sync"
	"testing"

	"trellis.dev/core/internal/priv"
)

func TestDetectPrivHelperAbsentLogsOnce(t *testing.T) {
	dial := func(context.Context) (io.ReadWriteCloser, error) { return nil, io.ErrClosedPipe }
	var out bytes.Buffer
	privAbsentLogged = syncOnceReset()
	for i := 0; i < 3; i++ {
		if c := detectPrivHelper(context.Background(), dial, &out); c != nil {
			t.Fatal("helper reported present")
		}
	}
	if n := strings.Count(out.String(), "same-user mode"); n != 1 {
		t.Fatalf("logged %d times: %q", n, out.String())
	}
	if detectPrivHelper(context.Background(), nil, &out) != nil {
		t.Fatal("nil dialer")
	}
}

func TestDetectPrivHelperPresentThenModeIsIsolated(t *testing.T) {
	srv := &priv.Server{Root: "/r", OwnerID: "me", PeerOf: func(io.ReadWriteCloser) (string, error) { return "me", nil }}
	dial := func(ctx context.Context) (io.ReadWriteCloser, error) {
		a, b := net.Pipe()
		go srv.Handle(ctx, b)
		return a, nil
	}
	c := detectPrivHelper(context.Background(), dial, io.Discard)
	if c == nil {
		t.Fatal("helper not detected")
	}
	mode, _, err := resolveAgentModeWith("auto", c != nil, false)
	if err != nil || mode != "isolated" {
		t.Fatalf("mode %q %v", mode, err)
	}
	mode, _, _ = resolveAgentModeWith("auto", false, false)
	if mode != "same-user" {
		t.Fatalf("absent helper: %q", mode)
	}
}

func syncOnceReset() (o sync.Once) { return }
