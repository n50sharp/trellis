package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/supervisor"
)

type fakeServiceManager struct {
	targets []supervisor.RestartTarget
	err     error
}

func (f *fakeServiceManager) Restart(_ context.Context, target supervisor.RestartTarget) error {
	f.targets = append(f.targets, target)
	return f.err
}

func TestServeRestartRestartsViaSupervisorAndAudits(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "state")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(stateDir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	fake := &fakeServiceManager{}
	srv := &api.Server{Ledger: w}
	serveRestart(srv, stateDir, w, fake)

	res, err := srv.Restart(context.Background(), "aux", api.RestartParams{Target: "aux", Reason: "owner clicked"})
	if err != nil {
		t.Fatalf("Restart(aux) error: %v", err)
	}
	if !res.OK || res.Target != "aux" {
		t.Fatalf("unexpected result: %+v", res)
	}
	if len(fake.targets) != 1 || fake.targets[0] != supervisor.RestartTargetAux {
		t.Fatalf("fake targets = %v, want [aux]", fake.targets)
	}

	resQ, err := w.Query(context.Background(), ledger.QueryFilter{Types: []string{EventNodeRestart}})
	if err != nil {
		t.Fatal(err)
	}
	if len(resQ.Events) != 1 {
		t.Fatalf("ledger events = %d, want 1", len(resQ.Events))
	}
	var p restartAuditPayload
	if err := json.Unmarshal(resQ.Events[0].Payload, &p); err != nil {
		t.Fatal(err)
	}
	if p.Target != "aux" || p.Outcome != "requested" {
		t.Fatalf("unexpected audit payload: %+v", p)
	}
}

func TestServeRestartRefusedDuringProbation(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "state")
	if err := os.MkdirAll(filepath.Join(dir, "aux"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(stateDir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	until := time.Now().Add(10 * time.Minute)
	writeTestReleaseState(t, dir, release.SlotB, "1.0.0", "1.1.0", &until)

	fake := &fakeServiceManager{}
	srv := &api.Server{Ledger: w}
	serveRestart(srv, stateDir, w, fake)

	_, err = srv.Restart(context.Background(), "aux", api.RestartParams{Target: "all"})
	var e *errs.Error
	if !errors.As(err, &e) || e.Code != errs.E_CONFLICT {
		t.Fatalf("Restart during probation err = %v, want E_CONFLICT", err)
	}
	if len(fake.targets) != 0 {
		t.Fatalf("service manager was called during probation: %v", fake.targets)
	}

	// Expired probation allows restart.
	past := time.Now().Add(-time.Minute)
	writeTestReleaseState(t, dir, release.SlotB, "1.0.0", "1.1.0", &past)
	res, err := srv.Restart(context.Background(), "aux", api.RestartParams{Target: "all"})
	if err != nil || !res.OK {
		t.Fatalf("Restart after probation err=%v res=%+v", err, res)
	}
	if len(fake.targets) != 1 || fake.targets[0] != supervisor.RestartTargetAll {
		t.Fatalf("fake targets = %v, want [all]", fake.targets)
	}
}

func TestServeRestartForwardsRemoteNodeAndNeverRestartsLocal(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "state")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(stateDir, "ledger.db"), "ov-1")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()

	// 1. Without RemoteRestart, targeting a remote node must fail E_UNAVAILABLE and never touch local mgr.
	fake := &fakeServiceManager{}
	srvNoRemote := &api.Server{Ledger: w, NodeID: "m-1", Role: "minion"}
	serveRestart(srvNoRemote, stateDir, w, fake)
	_, err = srvNoRemote.Restart(context.Background(), "aux", api.RestartParams{Target: "all", Node: "overlord"})
	var e *errs.Error
	if !errors.As(err, &e) || e.Code != errs.E_UNAVAILABLE {
		t.Fatalf("minion targeting overlord without RemoteRestart err = %v, want E_UNAVAILABLE", err)
	}
	if len(fake.targets) != 0 {
		t.Fatalf("local mgr was called for remote node: %v", fake.targets)
	}

	// 2. With RemoteRestart on overlord, targeting a minion forwards to RemoteRestart and never calls local mgr.
	var forwarded []string
	srv := &api.Server{
		Ledger: w,
		NodeID: "ov-1",
		Role:   "overlord",
		RemoteRestart: func(_ context.Context, node, target, principal, reason string) (api.RestartResult, error) {
			forwarded = append(forwarded, node+":"+target+"@"+principal+":"+reason)
			return api.RestartResult{OK: true, Target: target, Node: node, Message: "Restarting " + target + " on " + node + "."}, nil
		},
	}
	serveRestart(srv, stateDir, w, fake)

	res, err := srv.Restart(context.Background(), "aux", api.RestartParams{Target: "all", Node: "m-2", Reason: "agent tool"})
	if err != nil {
		t.Fatalf("Restart(m-2) error: %v", err)
	}
	if !res.OK || res.Node != "m-2" || res.Target != "all" {
		t.Fatalf("unexpected result: %+v", res)
	}
	if len(fake.targets) != 0 {
		t.Fatalf("local mgr was called when forwarding to m-2: %v", fake.targets)
	}
	if len(forwarded) != 1 || forwarded[0] != "m-2:all@aux:agent tool" {
		t.Fatalf("forwarded = %v", forwarded)
	}

	// 3. Targeting "overlord" on overlord runs locally.
	res, err = srv.Restart(context.Background(), "aux", api.RestartParams{Target: "aux", Node: "overlord"})
	if err != nil || !res.OK {
		t.Fatalf("Restart(overlord on overlord) err=%v res=%+v", err, res)
	}
	if len(fake.targets) != 1 || fake.targets[0] != supervisor.RestartTargetAux {
		t.Fatalf("fake targets = %v, want [aux]", fake.targets)
	}
}

func TestServeRestartRealWiringWithFleetd(t *testing.T) {
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "core")
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(stateDir, "ledger.db"), "ov-1")
	if err != nil {
		t.Fatalf("open ledger: %v", err)
	}
	defer w.Close()

	var cmds []string
	mgr := supervisor.NewServiceManager(supervisor.ServiceManagerConfig{
		Exec: func(_ context.Context, name string, args ...string) error {
			cmds = append(cmds, name+" "+strings.Join(args, " "))
			return nil
		},
		StartDetached: func(name string, args ...string) error {
			cmds = append(cmds, name+" "+strings.Join(args, " "))
			return nil
		},
	})
	srv := &api.Server{Ledger: w, NodeID: "ov-1", Role: "overlord"}
	serveRestart(srv, stateDir, w, mgr)

	rt := &fleetd.Runtime{}
	fleetd.RegisterRestart(rt, func(ctx context.Context, target, principal, reason string) (fleetd.RestartResponse, error) {
		res, err := srv.Restart(ctx, principal, api.RestartParams{Target: target, Reason: reason})
		if err != nil {
			return fleetd.RestartResponse{}, err
		}
		return fleetd.RestartResponse{OK: res.OK, Target: res.Target, Node: res.Node, Message: res.Message}, nil
	})

	res, err := rt.RestartNode(context.Background(), "", "all", "human:cheng", "real wiring")
	if err != nil || !res.OK || res.Target != "all" {
		t.Fatalf("rt.RestartNode(all) err=%v res=%+v", err, res)
	}
	if len(cmds) != 1 {
		t.Fatalf("expected 1 supervisor command, got %v", cmds)
	}
	if runtime.GOOS == "linux" && cmds[0] != "systemctl restart --no-block trellis-boot.service" {
		t.Fatalf("linux cmd = %q", cmds[0])
	}
}
