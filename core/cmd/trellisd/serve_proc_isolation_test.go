package main

import (
	"context"
	"flag"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"trellis.dev/core/internal/priv"
	"trellis.dev/core/internal/supervisor"
)

type stubProcs struct {
	mu       sync.Mutex
	launched int
}

func (s *stubProcs) Launch(context.Context, priv.LaunchSpec) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.launched++
	return 777, nil
}
func (*stubProcs) Stop(context.Context, int, bool) error        { return nil }
func (*stubProcs) Stat(context.Context, int) (bool, int, error) { return true, 0, nil }

type stubOps struct{}

func (stubOps) CreateAccount(context.Context, string) (priv.Response, error) {
	return priv.Response{}, nil
}
func (stubOps) DeleteAccount(context.Context, string) error            { return nil }
func (stubOps) ApplyACL(context.Context, string, string, string) error { return nil }

func fakeHelper(t *testing.T) (*priv.Client, *stubProcs) {
	root, aux, node := "/home/u/.local/share/trellis", "/home/u/.local/share/trellis/aux", "/opt/trellis/bin/node"
	sp := &stubProcs{}
	srv := &priv.Server{Root: root, OwnerID: "1", Ops: stubOps{}, Procs: sp, Policy: priv.LaunchPolicy{Root: root, NodeExe: node, AuxRoot: aux},
		PeerOf: func(io.ReadWriteCloser) (string, error) { return "1", nil }}
	return &priv.Client{Dial: func(ctx context.Context) (io.ReadWriteCloser, error) {
		a, b := net.Pipe()
		go srv.Handle(ctx, b)
		return a, nil
	}}, sp
}

func agentSpec() supervisor.Spec {
	return supervisor.Spec{Principal: "agent:x", Kind: supervisor.KindAgent, OSUser: "trellis-a-x", Dir: "/home/u/.local/share/trellis/ws/x",
		Env: []string{"HOME=/home/u/.local/share/trellis/agents/x"}, Exe: "/opt/trellis/bin/node", Args: []string{"/home/u/.local/share/trellis/aux/a/agent.js"}}
}

func TestIsolationOnLaunchesAgentsThroughTheHelper(t *testing.T) {
	c, sp := fakeHelper(t)
	l := supervisor.NewLauncher()
	same, _, err := wireAgentMode(l, &procFlags{isolation: "auto", node: "/opt/trellis/bin/node"}, c)
	if err != nil || same {
		t.Fatalf("same=%v err=%v", same, err)
	}
	got, err := l.Launch(context.Background(), agentSpec())
	if err != nil || got.PID != 777 || sp.launched != 1 {
		t.Fatalf("launch via helper: %+v err=%v launched=%d", got, err, sp.launched)
	}
}

func TestIsolationOffOrNoHelperNeverCallsTheHelper(t *testing.T) {
	c, sp := fakeHelper(t)
	l := supervisor.NewLauncher()
	same, _, err := wireAgentMode(l, &procFlags{isolation: "off", node: "/opt/trellis/bin/node"}, c)
	if err != nil || !same {
		t.Fatalf("isolation off: same=%v err=%v", same, err)
	}
	_, _ = l.Launch(context.Background(), agentSpec()) // fails (no node here); it must not have gone to the helper
	if sp.launched != 0 {
		t.Fatal("same-user launch went through the helper")
	}
	if os.Geteuid() != 0 {
		if _, _, err := wireAgentMode(supervisor.NewLauncher(), &procFlags{isolation: "on"}, nil); err == nil {
			t.Fatal("isolation=on without helper or privilege must be an error")
		}
	}
}

func TestIsolationDefaultReadsConfigFileAndFlagWins(t *testing.T) {
	cfgDir := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", cfgDir)
	t.Setenv("AppData", cfgDir)

	// No file -> "auto"
	fs0 := flag.NewFlagSet("serve", flag.ContinueOnError)
	pf0 := addProcFlags(fs0)
	if err := fs0.Parse(nil); err != nil {
		t.Fatal(err)
	}
	if pf0.isolation != "auto" {
		t.Fatalf("missing file: isolation = %q, want auto", pf0.isolation)
	}

	// File has "off" -> picked when flag is absent
	isoFile := filepath.Join(cfgDir, "trellis", "isolation")
	if err := os.MkdirAll(filepath.Dir(isoFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(isoFile, []byte("off\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	fs1 := flag.NewFlagSet("serve", flag.ContinueOnError)
	pf1 := addProcFlags(fs1)
	if err := fs1.Parse(nil); err != nil {
		t.Fatal(err)
	}
	if pf1.isolation != "off" {
		t.Fatalf("file=off, no flag: isolation = %q, want off", pf1.isolation)
	}

	// Flag wins when given
	fs2 := flag.NewFlagSet("serve", flag.ContinueOnError)
	pf2 := addProcFlags(fs2)
	if err := fs2.Parse([]string{"--isolation", "on"}); err != nil {
		t.Fatal(err)
	}
	if pf2.isolation != "on" {
		t.Fatalf("file=off, flag=on: isolation = %q, want on", pf2.isolation)
	}

	// Invalid file content falls back to "auto"
	if err := os.WriteFile(isoFile, []byte("bogus\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	fs3 := flag.NewFlagSet("serve", flag.ContinueOnError)
	pf3 := addProcFlags(fs3)
	if err := fs3.Parse(nil); err != nil {
		t.Fatal(err)
	}
	if pf3.isolation != "auto" {
		t.Fatalf("file=bogus: isolation = %q, want auto", pf3.isolation)
	}
}

func TestResolvedIsolationState(t *testing.T) {
	if got := resolvedIsolationState(false, false); got != "on" {
		t.Fatalf("isolated = %q, want on", got)
	}
	if got := resolvedIsolationState(true, true); got != "off" {
		t.Fatalf("sameUser+helper = %q, want off", got)
	}
	if got := resolvedIsolationState(true, false); got != "unavailable" {
		t.Fatalf("sameUser+noHelper = %q, want unavailable", got)
	}
}
