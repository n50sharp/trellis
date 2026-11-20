package stop

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

func TestStopRoundTripPersistenceGuardAndLedger(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	stateDir := filepath.Join(dir, "core")
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	defer w.Close()

	now := time.Date(2026, 11, 20, 14, 0, 0, 0, time.UTC)
	st, err := NewStore(Config{
		StateDir: stateDir,
		Ledger:   w,
		Now:      func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	// Initially clear.
	if err := st.Guard(); err != nil {
		t.Fatalf("initial Guard() = %v, want nil", err)
	}
	status, err := st.Status()
	if err != nil {
		t.Fatalf("initial Status(): %v", err)
	}
	if status.Local || status.Fleet {
		t.Fatalf("initial Status = %+v, want cleared", status)
	}

	// Set stop.
	ctx := context.Background()
	if err := st.Set(ctx, "admin", true); err != nil {
		t.Fatalf("Set: %v", err)
	}

	// Verify file exists with expected JSON fields and no leftover temp files.
	raw, err := os.ReadFile(st.Path())
	if err != nil {
		t.Fatalf("ReadFile(%s): %v", st.Path(), err)
	}
	var rec Record
	if err := json.Unmarshal(raw, &rec); err != nil {
		t.Fatalf("Unmarshal stop.json: %v", err)
	}
	if rec.Scope != ScopeNode || rec.SetBy != "admin" || !rec.KillInflight || !rec.SetAt.Equal(now) {
		t.Fatalf("stop.json record = %+v, want scope=node set_by=admin kill_inflight=true set_at=%v", rec, now)
	}
	entries, err := os.ReadDir(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name() != FileName {
			t.Errorf("unexpected leftover file in stateDir: %s", e.Name())
		}
	}

	if runtime.GOOS != "windows" {
		info, err := os.Stat(st.Path())
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o600 {
			t.Errorf("stop.json perm = %04o, want 0600", perm)
		}
		dirInfo, err := os.Stat(stateDir)
		if err != nil {
			t.Fatal(err)
		}
		if perm := dirInfo.Mode().Perm(); perm != 0o700 {
			t.Errorf("stateDir perm = %04o, want 0700", perm)
		}
	}

	// Guard returns E_STOPPED.
	err = st.Guard()
	var e *errs.Error
	if !errors.As(err, &e) || e.Code != errs.E_STOPPED {
		t.Fatalf("Guard() = %v, want *errs.Error{Code: %s}", err, errs.E_STOPPED)
	}

	// Persists across restarts (new Store pointing to same StateDir).
	reopened, err := NewStore(Config{StateDir: stateDir})
	if err != nil {
		t.Fatalf("NewStore reopen: %v", err)
	}
	if err := reopened.Guard(); err == nil {
		t.Fatal("reopened.Guard() = nil, want E_STOPPED")
	}
	status, err = reopened.Status()
	if err != nil {
		t.Fatalf("reopened.Status(): %v", err)
	}
	if !status.Local || status.By != "admin" || !status.KillInflight || status.Since == nil || !status.Since.Equal(now) {
		t.Fatalf("reopened.Status() = %+v", status)
	}

	// Clear stop.
	if err := st.Clear(ctx, "admin"); err != nil {
		t.Fatalf("Clear: %v", err)
	}
	if err := st.Guard(); err != nil {
		t.Fatalf("Guard() after Clear = %v, want nil", err)
	}
	if _, err := os.Stat(st.Path()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stop.json still exists after Clear: %v", err)
	}

	// Ledger events stop_set and stop_cleared recorded and chain valid.
	evs, err := w.Read(1, 0)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	if len(evs) != 2 {
		t.Fatalf("got %d ledger events, want 2", len(evs))
	}
	if evs[0].Kind != events.KindStopSet || evs[1].Kind != events.KindStopCleared {
		t.Fatalf("event kinds = [%s, %s], want [stop_set, stop_cleared]", evs[0].Kind, evs[1].Kind)
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger.Verify: %v", err)
	}
}

func TestStopWatchDetectsExternalWrite(t *testing.T) {
	t.Parallel()
	stateDir := filepath.Join(t.TempDir(), "core")
	writerStore, err := NewStore(Config{StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}
	watcherStore, err := NewStore(Config{StateDir: stateDir})
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var (
		mu      sync.Mutex
		changes []Status
		gotSet  = make(chan Status, 4)
		gotClr  = make(chan Status, 4)
	)
	done := make(chan error, 1)
	go func() {
		done <- watcherStore.Watch(ctx, 25*time.Millisecond, func(st Status) {
			mu.Lock()
			changes = append(changes, st)
			mu.Unlock()
			if st.Local {
				select {
				case gotSet <- st:
				default:
				}
			} else {
				select {
				case gotClr <- st:
				default:
				}
			}
		})
	}()
	// Allow Watch to capture its initial baseline before external writes.
	time.Sleep(50 * time.Millisecond)

	if err := writerStore.Set(ctx, "ctl", true); err != nil {
		t.Fatalf("external Set: %v", err)
	}
	select {
	case st := <-gotSet:
		if !st.Local || !st.KillInflight || st.By != "ctl" {
			t.Fatalf("Watch set status = %+v", st)
		}
	case <-time.After(1 * time.Second):
		t.Fatal("Watch did not detect external stop write within 1s")
	}

	if err := writerStore.Clear(ctx, "ctl"); err != nil {
		t.Fatalf("external Clear: %v", err)
	}
	select {
	case st := <-gotClr:
		if st.Local {
			t.Fatalf("Watch clear status = %+v, want Local=false", st)
		}
	case <-time.After(1 * time.Second):
		t.Fatal("Watch did not detect external stop clear within 1s")
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Watch returned err = %v", err)
		}
	case <-time.After(1 * time.Second):
		t.Fatal("Watch did not exit on cancel")
	}
}
