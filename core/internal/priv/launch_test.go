package priv

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
)

const (
	lRoot = "/home/u/.local/share/trellis"
	lNode = "/opt/trellis/bin/node"
	lAux  = lRoot + "/aux"
)

type fakeProcs struct {
	mu       sync.Mutex
	launched []LaunchSpec
	stopped  []int
	running  bool
}

func (f *fakeProcs) Launch(_ context.Context, s LaunchSpec) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.launched = append(f.launched, s)
	return 4242, nil
}
func (f *fakeProcs) Stop(_ context.Context, pid int, _ bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopped = append(f.stopped, pid)
	return nil
}
func (f *fakeProcs) Stat(context.Context, int) (bool, int, error) { return f.running, 3, nil }

func procSrv(t *testing.T) (*Client, *fakeProcs) {
	srv, _, _ := newSrv(t)
	srv.Root = lRoot
	fp := &fakeProcs{}
	srv.Procs, srv.Policy = fp, LaunchPolicy{Root: lRoot, NodeExe: lNode, AuxRoot: lAux}
	return pipeServer(srv, "1000"), fp
}

func goodArgv() []string { return []string{lNode, lAux + "/a/agent/main.js", "--x"} }
func goodEnv() []string {
	return []string{"HOME=" + lRoot + "/agents/x", "TRELLIS_CORE_SOCKET=/run/trellis/core/agent-x.sock", "PATH=/usr/bin"}
}

func TestLaunchAsAcceptsTheAgentRuntime(t *testing.T) {
	c, fp := procSrv(t)
	pid, err := c.LaunchAs(context.Background(), "trellis-a-x", goodArgv(), goodEnv(), lRoot+"/ws/x")
	if err != nil || pid != 4242 || len(fp.launched) != 1 {
		t.Fatalf("pid=%d err=%v launched=%v", pid, err, fp.launched)
	}
}

func TestLaunchAsRefusals(t *testing.T) {
	c, fp := procSrv(t)
	cases := map[string]struct {
		account string
		argv    []string
		env     []string
		cwd     string
	}{
		"bad account":      {"root", goodArgv(), goodEnv(), lRoot + "/ws/x"},
		"other account":    {"trellis-b-x", goodArgv(), goodEnv(), lRoot + "/ws/x"},
		"not node":         {"trellis-a-x", []string{"/bin/sh", lAux + "/m.js"}, goodEnv(), lRoot + "/ws/x"},
		"node, eval":       {"trellis-a-x", []string{lNode, "-e", "process.exit()"}, goodEnv(), lRoot + "/ws/x"},
		"entry outside":    {"trellis-a-x", []string{lNode, "/tmp/evil.js"}, goodEnv(), lRoot + "/ws/x"},
		"entry climbs":     {"trellis-a-x", []string{lNode, lAux + "/../evil.js"}, goodEnv(), lRoot + "/ws/x"},
		"entry not script": {"trellis-a-x", []string{lNode, lAux + "/a/tool"}, goodEnv(), lRoot + "/ws/x"},
		"no entry":         {"trellis-a-x", []string{lNode}, goodEnv(), lRoot + "/ws/x"},
		"cwd outside":      {"trellis-a-x", goodArgv(), goodEnv(), "/etc"},
		"cwd climbs":       {"trellis-a-x", goodArgv(), goodEnv(), lRoot + "/../.ssh"},
		"cwd relative":     {"trellis-a-x", goodArgv(), goodEnv(), "ws/x"},
		"NODE_OPTIONS":     {"trellis-a-x", goodArgv(), append(goodEnv(), "NODE_OPTIONS=--require /tmp/x"), lRoot + "/ws/x"},
		"LD_PRELOAD":       {"trellis-a-x", goodArgv(), append(goodEnv(), "LD_PRELOAD=/tmp/x.so"), lRoot + "/ws/x"},
		"HOME outside":     {"trellis-a-x", goodArgv(), []string{"HOME=/root"}, lRoot + "/ws/x"},
		"socket not agent": {"trellis-a-x", goodArgv(), []string{"TRELLIS_CORE_SOCKET=/var/run/docker.sock"}, lRoot + "/ws/x"},
	}
	for name, tc := range cases {
		_, err := c.LaunchAs(context.Background(), tc.account, tc.argv, tc.env, tc.cwd)
		var re *RefusedError
		if !errors.As(err, &re) || re.Code != CodeRefused {
			t.Errorf("%s: err = %v, want refused", name, err)
		}
	}
	if len(fp.launched) != 0 {
		t.Fatalf("a refused request reached the launcher: %v", fp.launched)
	}
}

func TestProcessStopOnlyOwnChildren(t *testing.T) {
	c, fp := procSrv(t)
	ctx := context.Background()
	for _, pid := range []int{1, 4242, 99999} {
		if err := c.StopProcess(ctx, pid, false); err == nil || !strings.Contains(err.Error(), "not a process this helper started") && pid > 1 {
			t.Errorf("stop of unlaunched pid %d: %v", pid, err)
		}
	}
	if _, _, err := c.ProcessState(ctx, 4242); err == nil {
		t.Error("stat of a pid the helper never launched was answered")
	}
	pid, err := c.LaunchAs(ctx, "trellis-a-x", goodArgv(), goodEnv(), lRoot+"/ws/x")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.StopProcess(ctx, pid, true); err != nil || len(fp.stopped) != 1 || fp.stopped[0] != pid {
		t.Fatalf("stop own child: err=%v stopped=%v", err, fp.stopped)
	}
	if err := c.StopProcess(ctx, pid+1, true); err == nil || len(fp.stopped) != 1 {
		t.Fatalf("stop of someone else's pid: err=%v stopped=%v", err, fp.stopped)
	}
	if running, _, err := c.ProcessState(ctx, pid); err != nil || running {
		t.Fatalf("stat: running=%v err=%v", running, err)
	}
	if err := c.StopProcess(ctx, pid, false); err == nil {
		t.Fatal("an exited child's number must not stay stoppable (pid reuse)")
	}
}

func TestLaunchPolicyAcceptsWindowsAgentPipe(t *testing.T) {
	for v, ok := range map[string]bool{
		`\\.\pipe\trellis-core-agent-coder`:  true,
		`\\.\pipe\trellis-core-agent-`:       false,
		`\\.\pipe\other`:                     false,
		`\\.\pipe\trellis-core-agent-a\..\b`: false,
	} {
		if got := winPipe.MatchString(v); got != ok {
			t.Errorf("%q: got %v want %v", v, got, ok)
		}
	}
}
