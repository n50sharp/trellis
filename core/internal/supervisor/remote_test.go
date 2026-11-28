package supervisor

import (
	"context"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeRemote struct {
	mu      sync.Mutex
	launch  []string // account + argv joined
	cwd     string
	stopped []bool
	alive   bool
}

func (f *fakeRemote) LaunchAs(_ context.Context, account string, argv, _ []string, cwd string) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.launch, f.cwd, f.alive = append(f.launch, account+" "+strings.Join(argv, " ")), cwd, true
	return 31337, nil
}
func (f *fakeRemote) StopProcess(_ context.Context, _ int, kill bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopped, f.alive = append(f.stopped, kill), false
	return nil
}
func (f *fakeRemote) ProcessState(context.Context, int) (bool, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.alive, 0, nil
}

const node = "/opt/trellis/bin/node"

func wrapped() Spec {
	return Spec{Principal: "agent:x", Kind: KindAgent, OSUser: "trellis-a-x", Dir: "/s/ws/x", Env: []string{"A=b"},
		Exe: "/usr/bin/trellisd", Args: []string{"sandbox-exec", "--bwrap-seccomp", "--", "/usr/bin/bwrap", "--ro-bind", "/a", "/a", "--", node, "/aux/a/agent.js", "--n"}}
}

func TestRemoteLaunchSendsPlainArgvAndStops(t *testing.T) {
	f := &fakeRemote{}
	l := NewLauncher(WithRemote(f, node))
	got, err := l.Launch(context.Background(), wrapped())
	if err != nil {
		t.Fatal(err)
	}
	if got.PID != 31337 || len(f.launch) != 1 || f.launch[0] != "trellis-a-x "+node+" /aux/a/agent.js --n" || f.cwd != "/s/ws/x" {
		t.Fatalf("launch = %v cwd=%q pid=%d", f.launch, f.cwd, got.PID)
	}
	if _, ok := l.Lookup(31337); !ok {
		t.Fatal("a helper-started agent must be found by its pid (bus peer check)")
	}
	if err := l.Signal(got.ID, SignalPause); err == nil {
		t.Fatal("pause is not available under the helper")
	}
	ch, _ := l.Watch(got.ID)
	if err := l.Signal(got.ID, SignalKill); err != nil || len(f.stopped) != 1 || !f.stopped[0] {
		t.Fatalf("kill: err=%v stopped=%v", err, f.stopped)
	}
	select {
	case ev := <-ch:
		if ev.PID != 31337 {
			t.Fatalf("exit event %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("exit not noticed")
	}
}

func TestRemoteOnlyInIsolationMode(t *testing.T) {
	f := &fakeRemote{}
	// same-user mode: the helper is never asked, the launch runs here
	l := NewLauncher(WithRemote(f, node), WithSameUser())
	spec := Spec{Principal: "agent:x", Kind: KindAgent, Exe: "/bin/true"}
	got, err := l.Launch(context.Background(), spec)
	if err != nil || got.PID == 31337 || len(f.launch) != 0 {
		t.Fatalf("same-user went through the helper: %v %v", err, f.launch)
	}
	// no remote configured: a local launch, as before
	l2 := NewLauncher(WithSameUser())
	if _, err := l2.Launch(context.Background(), spec); err != nil {
		t.Fatal(err)
	}
	// aux/plugin kinds are never sent to the helper, even with a remote
	l3 := NewLauncher(WithRemote(f, node))
	aux := Spec{Principal: "aux", Kind: KindAux, OSUser: os.Getenv("USER"), SameUser: true, Exe: "/bin/true"}
	if _, err := l3.Launch(context.Background(), aux); err != nil || len(f.launch) != 0 {
		t.Fatalf("aux launch went to the helper: %v %v", err, f.launch)
	}
}

func TestRemoteRefusesALaunchThatIsNotTheRuntime(t *testing.T) {
	f := &fakeRemote{}
	l := NewLauncher(WithRemote(f, node))
	s := wrapped()
	s.Args = []string{"sandbox-exec", "--", "/bin/sh", "-c", "id"}
	if _, err := l.Launch(context.Background(), s); err == nil || len(f.launch) != 0 {
		t.Fatalf("err=%v launch=%v", err, f.launch)
	}
}
