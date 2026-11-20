package supervisor

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

func openTestLedger(t *testing.T) *ledger.Writer {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	t.Cleanup(func() { _ = w.Close() })
	return w
}

func assertErrCode(t *testing.T, err error, wantCode string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with code %s, got nil", wantCode)
	}
	var e *errs.Error
	if !errors.As(err, &e) {
		t.Fatalf("expected *errs.Error with code %s, got %T (%v)", wantCode, err, err)
	}
	if e.Code != wantCode {
		t.Fatalf("error code = %q, want %q (err=%v)", e.Code, wantCode, err)
	}
}

func TestSpecValidation(t *testing.T) {
	t.Parallel()
	l := NewLauncher()
	ctx := context.Background()

	cases := []struct {
		name string
		spec Spec
	}{
		{
			name: "missing principal",
			spec: Spec{Kind: KindAgent, OSUser: "nobody", Exe: "/bin/sh"},
		},
		{
			name: "invalid kind",
			spec: Spec{Principal: "agent:coder", Kind: "bogus", OSUser: "nobody", Exe: "/bin/sh"},
		},
		{
			name: "missing os_user",
			spec: Spec{Principal: "agent:coder", Kind: KindAgent, Exe: "/bin/sh"},
		},
		{
			name: "missing exe",
			spec: Spec{Principal: "agent:coder", Kind: KindAgent, OSUser: "nobody"},
		},
		{
			name: "malformed env",
			spec: Spec{Principal: "agent:coder", Kind: KindAgent, OSUser: "nobody", Exe: "/bin/sh", Env: []string{"NO_EQUALS"}},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := l.Launch(ctx, tc.spec)
			assertErrCode(t, err, errs.E_BAD_REQUEST)
		})
	}
}

func TestFakeClock(t *testing.T) {
	t.Parallel()
	start := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	clk := NewFakeClock(start)

	if got := clk.Now(); !got.Equal(start) {
		t.Fatalf("Now = %v, want %v", got, start)
	}

	tm := clk.NewTimer(5 * time.Second)
	select {
	case <-tm.C():
		t.Fatal("timer fired before advance")
	default:
	}

	clk.Advance(4 * time.Second)
	select {
	case <-tm.C():
		t.Fatal("timer fired too early")
	default:
	}

	clk.Advance(1 * time.Second)
	select {
	case got := <-tm.C():
		want := start.Add(5 * time.Second)
		if !got.Equal(want) {
			t.Fatalf("timer fired at %v, want %v", got, want)
		}
	default:
		t.Fatal("timer did not fire at deadline")
	}
}

func TestUnknownLaunchWatchAndSignal(t *testing.T) {
	t.Parallel()
	l := NewLauncher()

	if _, ok := l.Lookup(999999); ok {
		t.Fatal("Lookup(999999) = true, want false")
	}
	if _, ok := l.Get("l-missing"); ok {
		t.Fatal("Get(l-missing) = true, want false")
	}
	if _, err := l.Watch("l-missing"); err == nil {
		t.Fatal("Watch(l-missing) succeeded, want error")
	} else {
		assertErrCode(t, err, errs.E_NOT_FOUND)
	}
	if err := l.Signal("l-missing", SignalKill); err == nil {
		t.Fatal("Signal(l-missing) succeeded, want error")
	} else {
		assertErrCode(t, err, errs.E_NOT_FOUND)
	}
}
