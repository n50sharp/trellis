package main

import (
	"context"
	"io"
	"net"
	"os"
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
