//go:build linux

package main

import (
	"bytes"
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/priv"
)

func serveSocket(t *testing.T, ownerUID int) (string, *bytes.Buffer, func()) {
	t.Helper()
	dir, err := os.MkdirTemp("", "tp")
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(dir, "state")
	os.MkdirAll(root, 0o700)
	sock := filepath.Join(dir, "p.sock")
	var errb bytes.Buffer
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	go func() {
		done <- run(ctx, []string{"serve", "--owner-uid", itoa(ownerUID), "--root", root, "--homes-dir", filepath.Join(root, "agents"), "--aux-root", filepath.Join(root, "aux"), "--node", "/opt/trellis/bin/node", "--socket", sock}, &bytes.Buffer{}, &syncBuf{b: &errb})
	}()
	for i := 0; i < 200; i++ {
		if conn, err := net.Dial("unix", sock); err == nil {
			_ = conn.Close()
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	return sock, &errb, func() { cancel(); <-done; os.RemoveAll(dir) }
}

func itoa(i int) string { return strconv.Itoa(i) }

type syncBuf struct{ b *bytes.Buffer }

func (s *syncBuf) Write(p []byte) (int, error) { return s.b.Write(p) }

func TestServeAnswersOwnerOnly(t *testing.T) {
	uid := os.Getuid()
	if uid == 0 {
		t.Skip("needs a normal user")
	}
	sock, _, stop := serveSocket(t, uid)
	defer stop()
	c := &priv.Client{Dial: priv.UnixDialer(sock)}
	if err := c.Detect(context.Background()); err != nil {
		t.Fatalf("handshake: %v", err)
	}
	// refused before anything runs: a name that is not trellis-a-*, a path outside the state dir, an unknown op
	if _, err := c.CreateAccount(context.Background(), "root"); err == nil {
		t.Fatal("account root accepted")
	}
	if err := c.ApplyACL(context.Background(), "/etc", "trellis-a-x", "write"); err == nil {
		t.Fatal("/etc accepted")
	}
	// launch.as is policy-pinned: anything but the node runtime on an agent entry under the aux root is refused
	var re *priv.RefusedError
	if _, err := c.LaunchAs(context.Background(), "trellis-a-x", []string{"/bin/sh", "-c", "id"}, nil, "/tmp"); !errors.As(err, &re) || re.Code != priv.CodeRefused {
		t.Fatalf("launch-as of /bin/sh: %v", err)
	}
	if err := c.StopProcess(context.Background(), os.Getpid(), true); !errors.As(err, &re) || re.Code != priv.CodeRefused {
		t.Fatalf("process.stop of a pid the helper did not start: %v", err)
	}

	sock2, _, stop2 := serveSocket(t, uid+1)
	defer stop2()
	c2 := &priv.Client{Dial: priv.UnixDialer(sock2)}
	if err := c2.Detect(context.Background()); err == nil {
		t.Fatal("a different owner uid must refuse this peer")
	}
}

func TestVersionAndUsage(t *testing.T) {
	var out, errb bytes.Buffer
	if run(context.Background(), []string{"version"}, &out, &errb) != 0 || !strings.Contains(out.String(), "protocol 1") {
		t.Fatalf("version: %q", out.String())
	}
	if run(context.Background(), []string{"exec", "id"}, &out, &errb) != 2 {
		t.Fatal("unknown command accepted")
	}
	if run(context.Background(), []string{"serve", "--owner-uid", "0"}, &out, &errb) != 2 {
		t.Fatal("root owner accepted")
	}
}

func TestInstallDryRunListsFilesOnly(t *testing.T) {
	var out, errb bytes.Buffer
	args := []string{"install", "--owner-uid", "1000", "--owner-gid", "1000", "--root", "/home/u/.local/share/trellis", "--homes-dir", "/home/u/.local/share/trellis/agents", "--dry-run"}
	if rc := run(context.Background(), args, &out, &errb); rc != 0 {
		t.Fatalf("rc=%d %s", rc, errb.String())
	}
	if !strings.Contains(out.String(), "trellis-priv-1000.socket") {
		t.Fatalf("out = %s", out.String())
	}
}
