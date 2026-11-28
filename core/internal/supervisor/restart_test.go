package supervisor

import (
	"context"
	"errors"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func TestValidateRestartTarget(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want RestartTarget
		ok   bool
	}{
		{"aux", RestartTargetAux, true},
		{" ALL ", RestartTargetAll, true},
		{"", "", false},
		{"core", "", false},
	} {
		got, err := ValidateRestartTarget(tc.in)
		if tc.ok && (err != nil || got != tc.want) {
			t.Fatalf("ValidateRestartTarget(%q) = (%q, %v), want (%q, nil)", tc.in, got, err, tc.want)
		}
		if !tc.ok && err == nil {
			t.Fatalf("ValidateRestartTarget(%q) = nil error, want error", tc.in)
		}
	}
}

type fakeAuxLauncher struct {
	mu       sync.Mutex
	seq      int
	launches []string
	signals  []string
	watches  map[string]chan ExitEvent
}

func newFakeAuxLauncher() *fakeAuxLauncher {
	return &fakeAuxLauncher{watches: make(map[string]chan ExitEvent)}
}

func (f *fakeAuxLauncher) Launch(_ context.Context, spec Spec) (*Launch, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seq++
	id := spec.Principal + "-" + string(rune('0'+f.seq))
	f.launches = append(f.launches, id)
	f.watches[id] = make(chan ExitEvent, 1)
	return &Launch{ID: id, Principal: spec.Principal, Kind: spec.Kind, State: StateRunning}, nil
}

func (f *fakeAuxLauncher) Signal(id string, sig Signal) error {
	f.mu.Lock()
	f.signals = append(f.signals, id+":"+string(sig))
	ch := f.watches[id]
	f.mu.Unlock()
	if ch != nil {
		select {
		case ch <- ExitEvent{LaunchID: id, ExitCode: 0}:
		default:
		}
	}
	return nil
}

func (f *fakeAuxLauncher) Watch(id string) (<-chan ExitEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.watches[id], nil
}

func (f *fakeAuxLauncher) Lookup(_ int) (*Launch, bool) { return nil, false }
func (f *fakeAuxLauncher) List() []*Launch              { return nil }

func TestServiceManagerRestartCommandsAndKeeper(t *testing.T) {
	type call struct {
		detached bool
		name     string
		args     []string
	}
	var calls []call
	fl := newFakeAuxLauncher()
	keeper, err := NewKeeper(KeeperConfig{
		Launcher: fl,
	})
	if err != nil {
		t.Fatalf("NewKeeper: %v", err)
	}
	if _, err := keeper.Start(context.Background(), Spec{
		Principal: "aux",
		Kind:      KindAux,
		OSUser:    "trellis",
		Exe:       "/opt/trellis/bin/node",
		Args:      []string{"main.ts"},
	}); err != nil {
		t.Fatalf("keeper.Start(aux): %v", err)
	}
	defer func() { _ = keeper.StopAll(context.Background()) }()

	mgr := NewServiceManager(ServiceManagerConfig{
		AuxKeeper: keeper,
		Exec: func(_ context.Context, name string, args ...string) error {
			calls = append(calls, call{name: name, args: args})
			return nil
		},
		StartDetached: func(name string, args ...string) error {
			calls = append(calls, call{detached: true, name: name, args: args})
			return nil
		},
	})

	if err := mgr.Restart(context.Background(), RestartTargetAux); err != nil {
		t.Fatalf("Restart(aux) via keeper: %v", err)
	}
	fl.mu.Lock()
	numLaunches := len(fl.launches)
	numSignals := len(fl.signals)
	fl.mu.Unlock()
	if numLaunches != 2 || numSignals == 0 {
		t.Fatalf("keeper did not stop+start KindAux: launches=%d signals=%d", numLaunches, numSignals)
	}

	if err := mgr.Restart(context.Background(), RestartTargetAll); err != nil {
		t.Fatalf("Restart(all): %v", err)
	}

	if runtime.GOOS == "linux" {
		want := []call{
			{name: "systemctl", args: []string{"restart", "--no-block", "trellis-boot.service"}},
		}
		if !reflect.DeepEqual(calls, want) {
			t.Fatalf("linux calls = %+v, want %+v", calls, want)
		}
	} else if runtime.GOOS == "windows" {
		if len(calls) != 1 || !calls[0].detached || calls[0].name != "cmd.exe" || !strings.Contains(strings.Join(calls[0].args, " "), "TrellisBoot") {
			t.Fatalf("unexpected windows all call: %+v", calls)
		}
	}
}

func TestServiceManagerPropagatesError(t *testing.T) {
	boom := errors.New("systemctl failed")
	mgr := NewServiceManager(ServiceManagerConfig{
		Exec: func(_ context.Context, _ string, _ ...string) error {
			return boom
		},
		StartDetached: func(_ string, _ ...string) error {
			return boom
		},
	})
	if runtime.GOOS == "linux" {
		if err := mgr.Restart(context.Background(), RestartTargetAux); err == nil {
			t.Fatal("Restart(aux) without AuxKeeper/UnitAux = nil, want E_UNAVAILABLE")
		}
	}
	if err := mgr.Restart(context.Background(), RestartTargetAll); !errors.Is(err, boom) {
		t.Fatalf("Restart(all) err = %v, want %v", err, boom)
	}
	if err := mgr.Restart(context.Background(), "bad"); err == nil {
		t.Fatal("Restart(bad) = nil, want error")
	}
}

// The production default (no injected unit, no keeper) restarts aux through trellis-aux.service on Linux.
func TestServiceManagerDefaultAuxUnitLinux(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("linux only")
	}
	var got []string
	mgr := NewServiceManager(ServiceManagerConfig{Exec: func(_ context.Context, name string, args ...string) error {
		got = append([]string{name}, args...)
		return nil
	}})
	if err := mgr.Restart(context.Background(), RestartTargetAux); err != nil {
		t.Fatalf("Restart(aux) with defaults: %v", err)
	}
	line := strings.Join(got, " ")
	if !strings.Contains(line, "restart --no-block trellis-aux.service") {
		t.Fatalf("aux restart ran %q, want systemctl restart --no-block trellis-aux.service", line)
	}
	if strings.Contains(line, "--user") {
		t.Fatalf("system install must not use --user: %q", line)
	}
	user := NewServiceManager(ServiceManagerConfig{UserUnits: true, Exec: func(_ context.Context, name string, args ...string) error {
		got = append([]string{name}, args...)
		return nil
	}})
	if err := user.Restart(context.Background(), RestartTargetAux); err != nil || !strings.Contains(strings.Join(got, " "), "systemctl --user restart") {
		t.Fatalf("user-level install: %v %q", err, got)
	}
}
