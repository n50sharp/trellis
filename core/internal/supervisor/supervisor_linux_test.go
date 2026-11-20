//go:build linux

package supervisor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

func currentUsername(t *testing.T) string {
	t.Helper()
	u, err := user.Current()
	if err != nil {
		t.Fatalf("user.Current: %v", err)
	}
	return u.Username
}

func readLedgerEvents(t *testing.T, w *ledger.Writer) []ledger.Event {
	t.Helper()
	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger.Verify: %v", err)
	}
	return evs
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestLinuxLaunchFixedEnvLookupSignalWatchAndLedger(t *testing.T) {
	t.Setenv("TRELLIS_SECRET_PARENT_CANARY", "must_not_leak")
	w := openTestLedger(t)
	l := NewLauncher(WithLedger(w), WithCgroupRoot(filepath.Join(t.TempDir(), "unwritable-missing")))

	var stdout syncBuffer
	workDir := t.TempDir()
	spec := Spec{
		Principal: "agent:coder",
		Kind:      KindAgent,
		OSUser:    currentUsername(t),
		Exe:       "/bin/sh",
		Args:      []string{"-c", "env; echo PGID=$(ps -o pgid= -p $$); sleep 30"},
		Env:       []string{"TRELLIS_FIXED=alpha", "PATH=/bin:/usr/bin"},
		Dir:       workDir,
		Stdout:    &stdout,
	}

	ctx := context.Background()
	launch, err := l.Launch(ctx, spec)
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	t.Cleanup(func() {
		_ = l.Signal(launch.ID, SignalKill)
	})

	if launch.ID == "" || launch.PID <= 0 {
		t.Fatalf("invalid launch record: %+v", launch)
	}
	if launch.Principal != spec.Principal || launch.OSUser != spec.OSUser {
		t.Fatalf("unexpected launch metadata: %+v", launch)
	}
	if launch.StartedAt.IsZero() {
		t.Fatal("StartedAt is zero")
	}

	// Lookup by PID must return the launch record while alive.
	got, ok := l.Lookup(launch.PID)
	if !ok {
		t.Fatalf("Lookup(%d) = false, want true", launch.PID)
	}
	if got.ID != launch.ID || got.PID != launch.PID {
		t.Fatalf("Lookup(%d) = %+v, want %+v", launch.PID, got, launch)
	}

	// List must include the launch.
	list := l.List()
	if len(list) != 1 || list[0].ID != launch.ID {
		t.Fatalf("List() = %+v, want [%s]", list, launch.ID)
	}

	// Verify Setpgid: child pgid == child pid.
	pgid, err := unix.Getpgid(launch.PID)
	if err != nil {
		t.Fatalf("Getpgid(%d): %v", launch.PID, err)
	}
	if pgid != launch.PID {
		t.Fatalf("child pgid = %d, want %d (Setpgid)", pgid, launch.PID)
	}

	// Watch before signaling.
	watchCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch(%s): %v", launch.ID, err)
	}

	// Signal pause, resume, then kill.
	if err := l.Signal(launch.ID, SignalPause); err != nil {
		t.Fatalf("Signal(pause): %v", err)
	}
	if err := l.Signal(launch.ID, SignalResume); err != nil {
		t.Fatalf("Signal(resume): %v", err)
	}

	// Give child a moment to flush stdout before killing.
	deadline := time.Now().Add(1500 * time.Millisecond)
	for time.Now().Before(deadline) {
		if strings.Contains(stdout.String(), "TRELLIS_FIXED=alpha") {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	if err := l.Signal(launch.ID, SignalKill); err != nil {
		t.Fatalf("Signal(kill): %v", err)
	}

	select {
	case ev, ok := <-watchCh:
		if !ok {
			t.Fatal("watchCh closed without ExitEvent")
		}
		if ev.LaunchID != launch.ID || ev.PID != launch.PID {
			t.Fatalf("unexpected ExitEvent: %+v", ev)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for ExitEvent")
	}

	// Verify fixed environment: parent canary MUST NOT appear, fixed env MUST appear.
	out := stdout.String()
	if strings.Contains(out, "TRELLIS_SECRET_PARENT_CANARY") {
		t.Fatalf("parent env leaked to child: %q", out)
	}
	if !strings.Contains(out, "TRELLIS_FIXED=alpha") {
		t.Fatalf("fixed env missing in child: %q", out)
	}

	// Lookup after exit must reject the dead pid.
	if _, ok := l.Lookup(launch.PID); ok {
		t.Fatalf("Lookup(%d) = true after exit, want false", launch.PID)
	}

	// Calling Watch after exit must still immediately yield the ExitEvent.
	afterCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch after exit: %v", err)
	}
	select {
	case ev, ok := <-afterCh:
		if !ok || ev.LaunchID != launch.ID {
			t.Fatalf("Watch after exit yielded (%+v, %v), want ExitEvent", ev, ok)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("Watch after exit blocked")
	}

	// Verify ledger events: proc.launched and proc.exited recorded and chain valid.
	evs := readLedgerEvents(t, w)
	if len(evs) != 2 {
		t.Fatalf("ledger events count = %d, want 2: %+v", len(evs), evs)
	}
	if evs[0].Kind != EventProcLaunched {
		t.Fatalf("evs[0].Kind = %q, want %q", evs[0].Kind, EventProcLaunched)
	}
	if evs[0].AgentID != "coder" {
		t.Fatalf("evs[0].AgentID = %q, want %q", evs[0].AgentID, "coder")
	}
	if evs[1].Kind != EventProcExited {
		t.Fatalf("evs[1].Kind = %q, want %q", evs[1].Kind, EventProcExited)
	}
}

func TestLinuxLaunchIdentityRejectsMismatchedStartTimeOrPidfd(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	launch, err := l.Launch(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "/bin/sh",
		Args:      []string{"-c", "sleep 10"},
	})
	if err != nil {
		t.Fatalf("Launch: %v", err)
	}
	t.Cleanup(func() {
		_ = l.Signal(launch.ID, SignalKill)
	})

	// Tamper with recorded startTime to simulate PID reuse after wrap.
	l.mu.Lock()
	rec := l.byID[launch.ID]
	origStart := rec.handle.startTime
	rec.handle.startTime = origStart + 99999
	l.mu.Unlock()

	if _, ok := l.Lookup(launch.PID); ok {
		t.Fatal("Lookup succeeded with mismatched startTime, want false")
	}

	// Restore startTime, close pidfd / set bad pidfd to verify pidfd check rejects it.
	l.mu.Lock()
	rec.handle.startTime = origStart
	origFD := rec.handle.pidfd
	rec.handle.pidfd = 999999
	l.mu.Unlock()

	if _, ok := l.Lookup(launch.PID); ok {
		t.Fatal("Lookup succeeded with invalid pidfd, want false")
	}

	// Restore valid pidfd so cleanup Signal works cleanly.
	l.mu.Lock()
	rec.handle.pidfd = origFD
	l.mu.Unlock()
	if _, ok := l.Lookup(launch.PID); !ok {
		t.Fatal("Lookup failed after restoring valid identity")
	}
}

func TestLinuxCgroupCapsWritableAndUnwritable(t *testing.T) {
	t.Parallel()
	usr := currentUsername(t)

	t.Run("non-cgroup2 root records caps not enforced", func(t *testing.T) {
		// t.TempDir() is a regular filesystem: writing memory.max there enforces nothing,
		// so Launch must report Enforced=false with zero applied caps (never fail open).
		// Real enforcement is proven by the privileged test on cgroup2fs.
		cgRoot := t.TempDir()
		l := NewLauncher(WithCgroupRoot(cgRoot))
		launch, err := l.Launch(context.Background(), Spec{
			Principal: "agent:coder",
			Kind:      KindAgent,
			OSUser:    usr,
			Exe:       "/bin/sh",
			Args:      []string{"-c", "sleep 10"},
			Caps:      Caps{MemBytes: 256 * 1024 * 1024, Procs: 32, CPUPct: 50},
		})
		if err != nil {
			t.Fatalf("Launch: %v", err)
		}
		t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })
		if launch.Caps.Enforced {
			t.Fatalf("expected Caps.Enforced=false on non-cgroup2 root, got %+v", launch.Caps)
		}
		if launch.Caps.MemBytes != 0 || launch.Caps.Procs != 0 || launch.Caps.CPUPct != 0 {
			t.Fatalf("expected zero applied caps, got %+v", launch.Caps)
		}
		if !strings.Contains(launch.Caps.Note, "caps not enforced") || !strings.Contains(launch.Caps.Note, "not cgroup2fs") {
			t.Fatalf("expected 'caps not enforced ... not cgroup2fs' note, got %q", launch.Caps.Note)
		}
		if _, err := os.Stat(filepath.Join(cgRoot, "agent:coder", "memory.max")); err == nil {
			t.Fatal("memory.max written on a non-cgroup2 root")
		}
	})

	t.Run("unwritable cgroup root records caps not enforced", func(t *testing.T) {
		parent := t.TempDir()
		roRoot := filepath.Join(parent, "ro-cgroup")
		if err := os.MkdirAll(roRoot, 0o555); err != nil {
			t.Fatalf("MkdirAll: %v", err)
		}
		t.Cleanup(func() { _ = os.Chmod(roRoot, 0o755) })

		l := NewLauncher(WithCgroupRoot(roRoot))
		launch, err := l.Launch(context.Background(), Spec{
			Principal: "agent:coder",
			Kind:      KindAgent,
			OSUser:    usr,
			Exe:       "/bin/sh",
			Args:      []string{"-c", "sleep 10"},
			Caps: Caps{
				MemBytes: 128 * 1024 * 1024,
				Procs:    16,
				CPUPct:   25,
			},
		})
		if err != nil {
			t.Fatalf("Launch: %v", err)
		}
		t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

		if launch.Caps.Enforced {
			t.Fatalf("expected Caps.Enforced=false, got %+v", launch.Caps)
		}
		if !strings.Contains(launch.Caps.Note, "caps not enforced") {
			t.Fatalf("expected Note to contain 'caps not enforced', got %q", launch.Caps.Note)
		}
		if launch.Caps.MemBytes != 0 || launch.Caps.Procs != 0 || launch.Caps.CPUPct != 0 {
			t.Fatalf("expected zero applied caps when not enforced, got %+v", launch.Caps)
		}
	})
}

func TestKeeperRestartBackoffDoublingTo60s(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	launcher := NewLauncher(WithLedger(w), WithClock(clk))

	var (
		mu       sync.Mutex
		restarts []RestartEvent
	)
	restartedCh := make(chan RestartEvent, 16)

	keeper, err := NewKeeper(KeeperConfig{
		Launcher:          launcher,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    1 * time.Second,
		MaxBackoff:        60 * time.Second,
		CrashWindow:       2 * time.Minute,
		CrashThreshold:    20, // allow enough restarts to reach 60s cap
		OnRestart: func(ev RestartEvent) {
			mu.Lock()
			restarts = append(restarts, ev)
			mu.Unlock()
			restartedCh <- ev
		},
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	spec := Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "/bin/sh",
		Args:      []string{"-c", "exit 1"},
	}
	if _, err := keeper.Start(context.Background(), spec); err != nil {
		t.Fatalf("Keeper.Start: %v", err)
	}

	wantBackoffs := []time.Duration{
		1 * time.Second,
		2 * time.Second,
		4 * time.Second,
		8 * time.Second,
		16 * time.Second,
		32 * time.Second,
		60 * time.Second,
		60 * time.Second,
	}

	for i, want := range wantBackoffs {
		if !clk.WaitForTimerDuration(want, 2*time.Second) {
			t.Fatalf("step %d: timed out waiting for backoff timer %v", i, want)
		}
		clk.Advance(want)
		select {
		case ev := <-restartedCh:
			if ev.Backoff != want {
				t.Fatalf("restart %d backoff = %v, want %v", i+1, ev.Backoff, want)
			}
			if ev.Attempt != i+1 {
				t.Fatalf("restart %d attempt = %d, want %d", i+1, ev.Attempt, i+1)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("step %d: timed out waiting for restart", i)
		}
	}

	// Verify ledger integrity and proc.restarted events.
	evs := readLedgerEvents(t, w)
	restartedCount := 0
	for _, ev := range evs {
		if ev.Kind == EventProcRestarted {
			restartedCount++
		}
	}
	if restartedCount != len(wantBackoffs) {
		t.Fatalf("proc.restarted count = %d, want %d", restartedCount, len(wantBackoffs))
	}
}

func TestKeeperHeartbeatAndMissedBeatsKillRestart(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	launcher := NewLauncher(WithLedger(w), WithClock(clk))

	restartedCh := make(chan RestartEvent, 4)
	keeper, err := NewKeeper(KeeperConfig{
		Launcher:          launcher,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    1 * time.Second,
		MaxBackoff:        60 * time.Second,
		OnRestart: func(ev RestartEvent) {
			restartedCh <- ev
		},
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	initial, err := keeper.Start(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "/bin/sh",
		Args:      []string{"-c", "sleep 30"},
	})
	if err != nil {
		t.Fatalf("Keeper.Start: %v", err)
	}

	// Beat every 4s for 20s: process must stay alive with same launch ID.
	for i := 0; i < 5; i++ {
		if !clk.WaitForTimers(1, 2*time.Second) {
			t.Fatalf("beat %d: timed out waiting for heartbeat timer", i)
		}
		clk.Advance(4 * time.Second)
		if err := keeper.Beat(initial.ID); err != nil {
			t.Fatalf("Beat(%s) at step %d: %v", initial.ID, i, err)
		}
	}
	if _, ok := launcher.Lookup(initial.PID); !ok {
		t.Fatalf("initial pid %d died despite heartbeats", initial.PID)
	}

	// Now miss 2 beats (10s): must still be alive.
	if !clk.WaitForTimers(1, 2*time.Second) {
		t.Fatal("timed out waiting for heartbeat timer")
	}
	seq := clk.Scheduled()
	clk.Advance(10 * time.Second)
	if !clk.WaitForScheduled(seq+1, 2*time.Second) {
		t.Fatal("timed out waiting for keeper to reschedule after 2 missed beats")
	}
	if _, ok := launcher.Lookup(initial.PID); !ok {
		t.Fatalf("initial pid %d killed after only 2 missed beats", initial.PID)
	}

	// 3rd missed beat (+5s = 15s total without beat): must kill and schedule restart.
	clk.Advance(5 * time.Second)

	// Wait for the old launch to exit.
	watchCh, err := launcher.Watch(initial.ID)
	if err != nil {
		t.Fatalf("Watch: %v", err)
	}
	select {
	case <-watchCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for missed-heartbeat kill")
	}

	// Wait for backoff timer (1s) and advance to trigger restart.
	if !clk.WaitForTimerDuration(1*time.Second, 2*time.Second) {
		t.Fatal("timed out waiting for restart backoff timer")
	}
	clk.Advance(1 * time.Second)

	select {
	case ev := <-restartedCh:
		if ev.PrevLaunchID != initial.ID {
			t.Fatalf("PrevLaunchID = %q, want %q", ev.PrevLaunchID, initial.ID)
		}
		if ev.NewLaunch.ID == initial.ID || ev.NewLaunch.PID == initial.PID {
			t.Fatalf("expected new launch after restart, got %+v", ev.NewLaunch)
		}
		// Stale Beat on old launch ID must fail.
		assertErrCode(t, keeper.Beat(initial.ID), errs.E_NOT_FOUND)
		// Beat on new launch ID must succeed.
		if err := keeper.Beat(ev.NewLaunch.ID); err != nil {
			t.Fatalf("Beat(newID): %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for restart after missed-heartbeat kill")
	}
}

func TestKeeperCrashloopAfterMoreThan5CrashesIn2Min(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	launcher := NewLauncher(WithLedger(w), WithClock(clk))

	crashloopCh := make(chan CrashloopEvent, 1)
	restartedCh := make(chan RestartEvent, 10)

	keeper, err := NewKeeper(KeeperConfig{
		Launcher:          launcher,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    1 * time.Second,
		MaxBackoff:        60 * time.Second,
		CrashWindow:       2 * time.Minute,
		CrashThreshold:    5, // >5 crashes in 2 min => 6th crash triggers crashloop
		OnRestart: func(ev RestartEvent) {
			restartedCh <- ev
		},
		OnCrashloop: func(ev CrashloopEvent) {
			crashloopCh <- ev
		},
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	_, err = keeper.Start(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "/bin/sh",
		Args:      []string{"-c", "exit 2"},
	})
	if err != nil {
		t.Fatalf("Keeper.Start: %v", err)
	}

	// Crashes 1..5 trigger restarts (backoffs 1s, 2s, 4s, 8s, 16s).
	backoffs := []time.Duration{
		1 * time.Second,
		2 * time.Second,
		4 * time.Second,
		8 * time.Second,
		16 * time.Second,
	}
	for i, d := range backoffs {
		if !clk.WaitForTimerDuration(d, 2*time.Second) {
			t.Fatalf("crash %d: timed out waiting for backoff timer %v", i+1, d)
		}
		clk.Advance(d)
		select {
		case <-restartedCh:
		case <-time.After(2 * time.Second):
			t.Fatalf("crash %d: timed out waiting for restart", i+1)
		}
	}

	// Crash 6 (>5 crashes in 2 min) must transition to 'crashloop' and invoke callback.
	select {
	case ev := <-crashloopCh:
		if ev.Principal != "aux" {
			t.Fatalf("CrashloopEvent.Principal = %q, want aux", ev.Principal)
		}
		if ev.Crashes != 6 {
			t.Fatalf("CrashloopEvent.Crashes = %d, want 6", ev.Crashes)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for OnCrashloop callback")
	}

	st, ok := keeper.Status("aux")
	if !ok {
		t.Fatal("Status(aux) = false, want true")
	}
	if st.State != KeeperStateCrashloop {
		t.Fatalf("State = %q, want %q", st.State, KeeperStateCrashloop)
	}

	// Verify proc.crashloop event in ledger with valid hash chain.
	evs := readLedgerEvents(t, w)
	var foundCrashloop bool
	for _, ev := range evs {
		if ev.Kind == EventProcCrashloop {
			foundCrashloop = true
			var payload map[string]any
			if err := json.Unmarshal(ev.Payload, &payload); err != nil {
				t.Fatalf("unmarshal crashloop payload: %v", err)
			}
			if int(payload["crashes"].(float64)) != 6 {
				t.Fatalf("crashloop payload crashes = %v, want 6", payload["crashes"])
			}
		}
	}
	if !foundCrashloop {
		t.Fatalf("missing %s event in ledger (got %d events)", EventProcCrashloop, len(evs))
	}

	// Ensure no further restarts occur even if fake clock advances.
	clk.Advance(2 * time.Minute)
	select {
	case extra := <-restartedCh:
		t.Fatalf("unexpected restart after crashloop: %+v", extra)
	default:
	}
	_ = fmt.Sprintf("") // keep fmt available if needed
}

func TestKeeperStopAndStartAfterCrashloop(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	launcher := NewLauncher(WithLedger(w), WithClock(clk))

	crashloopCh := make(chan CrashloopEvent, 1)
	restartedCh := make(chan RestartEvent, 10)
	keeper, err := NewKeeper(KeeperConfig{
		Launcher:          launcher,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    1 * time.Second,
		MaxBackoff:        60 * time.Second,
		CrashWindow:       2 * time.Minute,
		CrashThreshold:    5,
		OnRestart: func(ev RestartEvent) {
			restartedCh <- ev
		},
		OnCrashloop: func(ev CrashloopEvent) {
			crashloopCh <- ev
		},
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	usr := currentUsername(t)
	badSpec := Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    usr,
		Exe:       "/bin/sh",
		Args:      []string{"-c", "exit 3"},
	}
	if _, err := keeper.Start(context.Background(), badSpec); err != nil {
		t.Fatalf("Keeper.Start: %v", err)
	}

	for _, d := range []time.Duration{
		1 * time.Second,
		2 * time.Second,
		4 * time.Second,
		8 * time.Second,
		16 * time.Second,
	} {
		if !clk.WaitForTimerDuration(d, 2*time.Second) {
			t.Fatalf("timed out waiting for backoff %v", d)
		}
		clk.Advance(d)
		select {
		case <-restartedCh:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for restart at backoff %v", d)
		}
	}

	select {
	case <-crashloopCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for crashloop")
	}

	// Stop transitions crashloop -> stopped so a rolled-back spec can be started.
	if err := keeper.Stop(context.Background(), "aux"); err != nil {
		t.Fatalf("Keeper.Stop after crashloop: %v", err)
	}
	st, ok := keeper.Status("aux")
	if !ok {
		t.Fatal("Status(aux) = false after Stop")
	}
	if st.State != KeeperStateStopped {
		t.Fatalf("State after Stop = %q, want %q", st.State, KeeperStateStopped)
	}

	goodSpec := Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    usr,
		Exe:       "/bin/sh",
		Args:      []string{"-c", "sleep 30"},
	}
	relaunched, err := keeper.Start(context.Background(), goodSpec)
	if err != nil {
		t.Fatalf("Keeper.Start after crashloop+Stop: %v", err)
	}
	if _, ok := launcher.Lookup(relaunched.PID); !ok {
		t.Fatalf("Lookup(%d) = false after relaunch", relaunched.PID)
	}
	if err := keeper.Beat(relaunched.ID); err != nil {
		t.Fatalf("Beat(%s) after relaunch: %v", relaunched.ID, err)
	}
}

type hookedLauncher struct {
	*Launcher
	mu       sync.Mutex
	calls    int
	onLaunch func(call int, ctx context.Context, spec Spec) (*Launch, error)
}

func (h *hookedLauncher) Launch(ctx context.Context, spec Spec) (*Launch, error) {
	h.mu.Lock()
	h.calls++
	call := h.calls
	fn := h.onLaunch
	h.mu.Unlock()
	if fn != nil {
		return fn(call, ctx, spec)
	}
	return h.Launcher.Launch(ctx, spec)
}

func TestKeeperStopDuringInFlightRestartDoesNotLeakChild(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	realLauncher := NewLauncher(WithLedger(w), WithClock(clk))

	inSecondLaunch := make(chan struct{})
	releaseSecondLaunch := make(chan struct{})
	var secondLaunch *Launch
	var secondMu sync.Mutex

	hl := &hookedLauncher{
		Launcher: realLauncher,
		onLaunch: func(call int, ctx context.Context, spec Spec) (*Launch, error) {
			if call == 2 {
				close(inSecondLaunch)
				<-releaseSecondLaunch
				// Swap in a long-running process on restart so a leak stays alive if not killed.
				spec.Args = []string{"-c", "sleep 30"}
				l, err := realLauncher.Launch(ctx, spec)
				if err == nil {
					secondMu.Lock()
					secondLaunch = l
					secondMu.Unlock()
				}
				return l, err
			}
			return realLauncher.Launch(ctx, spec)
		},
	}

	keeper, err := NewKeeper(KeeperConfig{
		Launcher:          hl,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    1 * time.Second,
		MaxBackoff:        60 * time.Second,
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	if _, err := keeper.Start(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "/bin/sh",
		Args:      []string{"-c", "exit 1"},
	}); err != nil {
		t.Fatalf("Keeper.Start: %v", err)
	}

	if !clk.WaitForTimerDuration(1*time.Second, 2*time.Second) {
		t.Fatal("timed out waiting for 1s backoff timer")
	}
	clk.Advance(1 * time.Second)

	select {
	case <-inSecondLaunch:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for restart Launch to start")
	}

	stopDone := make(chan error, 1)
	go func() {
		stopDone <- keeper.Stop(context.Background(), "aux")
	}()

	// Give Stop a moment to close stopCh and enter wait on doneCh before unblocking Launch.
	time.Sleep(30 * time.Millisecond)
	close(releaseSecondLaunch)

	select {
	case err := <-stopDone:
		if err != nil {
			t.Fatalf("Keeper.Stop: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for Keeper.Stop")
	}

	secondMu.Lock()
	leaked := secondLaunch
	secondMu.Unlock()
	if leaked == nil {
		t.Fatal("expected secondLaunch to have been created during in-flight race")
	}

	// The child spawned during the in-flight restart must be dead and reaped when Stop returns.
	if _, ok := realLauncher.Lookup(leaked.PID); ok {
		t.Fatalf("Lookup(%d) = true after Stop returned; child leaked!", leaked.PID)
	}
	got, ok := realLauncher.Get(leaked.ID)
	if !ok || got.State != StateExited {
		t.Fatalf("secondLaunch state = %+v (ok=%v), want exited", got, ok)
	}
}

func TestKeeperConcurrentStartSamePrincipal(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	realLauncher := NewLauncher(WithLedger(w), WithClock(clk))

	inFirstLaunch := make(chan struct{})
	releaseFirstLaunch := make(chan struct{})
	hl := &hookedLauncher{
		Launcher: realLauncher,
		onLaunch: func(call int, ctx context.Context, spec Spec) (*Launch, error) {
			if call == 1 {
				close(inFirstLaunch)
				<-releaseFirstLaunch
			}
			return realLauncher.Launch(ctx, spec)
		},
	}

	keeper, err := NewKeeper(KeeperConfig{
		Launcher:          hl,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	spec := Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    currentUsername(t),
		Exe:       "/bin/sh",
		Args:      []string{"-c", "sleep 30"},
	}

	firstDone := make(chan error, 1)
	go func() {
		_, err := keeper.Start(context.Background(), spec)
		firstDone <- err
	}()

	select {
	case <-inFirstLaunch:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for first Start to enter Launch")
	}

	// Concurrent Start for the same principal must immediately fail with E_CONFLICT.
	_, err = keeper.Start(context.Background(), spec)
	assertErrCode(t, err, errs.E_CONFLICT)

	close(releaseFirstLaunch)
	select {
	case err := <-firstDone:
		if err != nil {
			t.Fatalf("first Start failed: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for first Start")
	}

	hl.mu.Lock()
	calls := hl.calls
	hl.mu.Unlock()
	if calls != 1 {
		t.Fatalf("Launcher.Launch calls = %d, want 1", calls)
	}
}

func TestKeeperOnCrashloopSynchronousStopAndRelaunch(t *testing.T) {
	t.Parallel()
	w := openTestLedger(t)
	clk := NewFakeClock(time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC))
	launcher := NewLauncher(WithLedger(w), WithClock(clk))
	usr := currentUsername(t)

	var keeper *Keeper
	restartedCh := make(chan RestartEvent, 10)
	rolledBackCh := make(chan *Launch, 1)

	var err error
	keeper, err = NewKeeper(KeeperConfig{
		Launcher:          launcher,
		Ledger:            w,
		Clock:             clk,
		HeartbeatInterval: 5 * time.Second,
		MissedBeatLimit:   3,
		InitialBackoff:    1 * time.Second,
		MaxBackoff:        60 * time.Second,
		CrashWindow:       2 * time.Minute,
		CrashThreshold:    5,
		OnRestart: func(ev RestartEvent) {
			restartedCh <- ev
		},
		OnCrashloop: func(ev CrashloopEvent) {
			// T016 rollback pattern: synchronously Stop and Start the rolled-back slot.
			if err := keeper.Stop(context.Background(), ev.Principal); err != nil {
				t.Errorf("Stop inside OnCrashloop: %v", err)
				return
			}
			l, err := keeper.Start(context.Background(), Spec{
				Principal: ev.Principal,
				Kind:      KindAux,
				OSUser:    usr,
				Exe:       "/bin/sh",
				Args:      []string{"-c", "sleep 30"},
			})
			if err != nil {
				t.Errorf("Start inside OnCrashloop: %v", err)
				return
			}
			rolledBackCh <- l
		},
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	t.Cleanup(func() { _ = keeper.StopAll(context.Background()) })

	if _, err := keeper.Start(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    usr,
		Exe:       "/bin/sh",
		Args:      []string{"-c", "exit 4"},
	}); err != nil {
		t.Fatalf("Keeper.Start: %v", err)
	}

	for _, d := range []time.Duration{
		1 * time.Second,
		2 * time.Second,
		4 * time.Second,
		8 * time.Second,
		16 * time.Second,
	} {
		if !clk.WaitForTimerDuration(d, 2*time.Second) {
			t.Fatalf("timed out waiting for backoff %v", d)
		}
		clk.Advance(d)
		select {
		case <-restartedCh:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for restart at %v", d)
		}
	}

	select {
	case l := <-rolledBackCh:
		if _, ok := launcher.Lookup(l.PID); !ok {
			t.Fatalf("Lookup(%d) = false for rolled-back launch", l.PID)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for synchronous rollback inside OnCrashloop")
	}
}

func TestLinuxCgroup2FSDetectionAndUnprivilegedFallback(t *testing.T) {
	t.Parallel()
	if isCgroup2FS(t.TempDir()) {
		t.Fatal("isCgroup2FS(TempDir) = true, want false")
	}
	if !isCgroupPlacementErr(unix.EACCES) || !isCgroupPlacementErr(unix.EPERM) || isCgroupPlacementErr(unix.ENOENT) {
		t.Fatal("unexpected isCgroupPlacementErr classification")
	}

	if os.Geteuid() != 0 {
		if _, err := os.Stat("/sys/fs/cgroup"); err == nil && isCgroup2FS("/sys/fs/cgroup") {
			l := NewLauncher(WithCgroupRoot("/sys/fs/cgroup/trellis-test-nonexistent-unpriv"))
			launch, err := l.Launch(context.Background(), Spec{
				Principal: "aux",
				Kind:      KindAux,
				OSUser:    currentUsername(t),
				Exe:       "/bin/sh",
				Args:      []string{"-c", "sleep 5"},
				Caps:      Caps{MemBytes: 64 * 1024 * 1024, Procs: 8, CPUPct: 25},
			})
			if err != nil {
				t.Fatalf("Launch with unwritable cgroup2fs: %v", err)
			}
			t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })
			if launch.Caps.Enforced {
				t.Fatalf("expected Caps.Enforced=false, got %+v", launch.Caps)
			}
			if !strings.Contains(launch.Caps.Note, "caps not enforced") {
				t.Fatalf("expected 'caps not enforced' note, got %q", launch.Caps.Note)
			}
		}
	}
}
