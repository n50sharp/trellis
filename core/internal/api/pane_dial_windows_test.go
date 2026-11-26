//go:build windows

package api

import (
	"context"
	"testing"
	"time"

	winio "github.com/tailscale/go-winio"
)

func TestDialPanePipeReachesANamedPipe(t *testing.T) {
	name := `\\.\pipe\trellis-pane-dial-test`
	ln, err := winio.ListenPipe(name, nil)
	if err != nil {
		t.Skipf("no named pipe here: %v", err)
	}
	defer ln.Close()
	go func() {
		if c, err := ln.Accept(); err == nil {
			c.Close()
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, err := dialPanePipe(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	c.Close()
	if platformPaneSocket() != `\\.\pipe\trellis-aux-pane` {
		t.Fatalf("windows default %q", platformPaneSocket())
	}
}
