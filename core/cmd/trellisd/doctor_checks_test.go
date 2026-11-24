// Tests for trellisd doctor host/environment checks (specs/010-ops-setup/spec.md scenario 7, design decision 9).
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/vault"
)

func baseDoctorDeps() doctorDeps {
	return doctorDeps{
		goos: "linux",
		probeSandbox: func(sandbox.Mode) sandbox.Mechanism {
			return sandbox.Mechanism{Name: sandbox.ModeBwrap, Reason: "bwrap usable"}
		},
		checkFence: func([]fence.UserRange, int, bool) (fence.Status, error) {
			return fence.Status{}, nil
		},
		listAgents: func(context.Context) ([]accounts.Agent, error) {
			return nil, nil
		},
	}
}

func pinTestOverlord(t *testing.T, stateDir string) {
	t.Helper()
	ovDir := t.TempDir()
	if _, err := vault.Open(ovDir); err != nil {
		t.Fatal(err)
	}
	w, err := ledger.Open(filepath.Join(ovDir, "ledger.db"), "n-ov")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	id, err := realm.CreateOnce(context.Background(), ovDir, "n-ov", w)
	if err != nil {
		t.Fatal(err)
	}
	pinPath := filepath.Join(t.TempDir(), "pin.json")
	if err := realm.Export(pinPath, id, "nodekey:ov", "100.64.0.1", "trellis-overlord-o"); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(stateDir, pinPath, false); err != nil {
		t.Fatal(err)
	}
}

func TestDoctorChecks(t *testing.T) {
	t.Run("low disk fails with fix and exits 1", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := baseDoctorDeps()
		deps.checks = checkDeps{
			diskFree:       func(string) (uint64, error) { return 512 << 20, nil },
			listenLoopback: func() error { return nil },
		}
		code := runDoctorWithDeps(context.Background(), []string{"--state-dir", t.TempDir()}, &stdout, &stderr, deps)
		if code != 1 {
			t.Fatalf("code = %d, want 1", code)
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		var found *doctorCheck
		for i := range rep.Checks {
			if rep.Checks[i].Name == "disk" {
				found = &rep.Checks[i]
			}
		}
		if found == nil || found.OK || found.Fix == "" {
			t.Fatalf("expected failing disk check with fix, got %+v (all=%+v)", found, rep.Checks)
		}
		if !strings.Contains(stderr.String(), found.Fix) {
			t.Fatalf("stderr %q missing fix %q", stderr.String(), found.Fix)
		}
	})

	t.Run("10013 error maps to windows antivirus fix on linux", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := baseDoctorDeps()
		deps.goos = "windows"
		deps.checks = checkDeps{
			diskFree:       func(string) (uint64, error) { return 10 << 30, nil },
			listenLoopback: func() error { return syscall.Errno(10013) },
			exePath:        func() string { return `C:\Program Files\Trellis\bin\trellisd.exe` },
		}
		code := runDoctorWithDeps(context.Background(), []string{"--state-dir", t.TempDir()}, &stdout, &stderr, deps)
		if code != 1 {
			t.Fatalf("code = %d, want 1", code)
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		wantFix := "Windows blocked Trellis from opening a local port (error 10013): add an antivirus exclusion for C:\\Program Files\\Trellis\\bin\\trellisd.exe, or check `netsh int ipv4 show excludedportrange protocol=tcp`"
		var found *doctorCheck
		for i := range rep.Checks {
			if rep.Checks[i].Name == "loopback" {
				found = &rep.Checks[i]
			}
		}
		if found == nil || found.OK || found.Fix != wantFix {
			t.Fatalf("loopback check = %+v, want fix %q", found, wantFix)
		}
		if !strings.Contains(stderr.String(), wantFix) {
			t.Fatalf("stderr %q missing antivirus fix", stderr.String())
		}
	})

	t.Run("non-windows loopback error gets plain fix", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := baseDoctorDeps()
		deps.checks = checkDeps{
			diskFree:       func(string) (uint64, error) { return 10 << 30, nil },
			listenLoopback: func() error { return syscall.EACCES },
		}
		code := runDoctorWithDeps(context.Background(), []string{"--state-dir", t.TempDir()}, &stdout, &stderr, deps)
		if code != 1 {
			t.Fatalf("code = %d, want 1", code)
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		for _, c := range rep.Checks {
			if c.Name == "loopback" {
				if c.OK || c.Fix == "" || strings.Contains(c.Fix, "10013") {
					t.Fatalf("unexpected non-windows loopback check: %+v", c)
				}
			}
		}
	})

	t.Run("clock skew over 5 min fails and within 5 min passes", func(t *testing.T) {
		stateDir := t.TempDir()
		pinTestOverlord(t, stateDir)

		serverNow := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Date", serverNow.Format(http.TimeFormat))
			w.WriteHeader(http.StatusOK)
		}))
		defer ts.Close()
		addr := ts.Listener.Addr().String()

		runWithOffset := func(offset time.Duration) (int, DoctorReport, string) {
			var stdout, stderr bytes.Buffer
			deps := baseDoctorDeps()
			deps.checks = checkDeps{
				diskFree:       func(string) (uint64, error) { return 10 << 30, nil },
				listenLoopback: func() error { return nil },
				now:            func() time.Time { return serverNow.Add(offset) },
				fleetStatus: func(string, string) (bool, fleetd.Status, error) {
					return true, fleetd.Status{Role: "minion", Link: "up", Overlord: "nodekey:ov"}, nil
				},
				frontDoorDate: func(ctx context.Context, _ string) (time.Time, error) {
					return fetchFrontDoorDate(ctx, addr)
				},
			}
			code := runDoctorWithDeps(context.Background(), []string{"--state-dir", stateDir}, &stdout, &stderr, deps)
			var rep DoctorReport
			if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
				t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
			}
			return code, rep, stderr.String()
		}

		code, rep, errOut := runWithOffset(6 * time.Minute)
		if code != 1 {
			t.Fatalf("skew 6m code = %d, want 1", code)
		}
		var clk *doctorCheck
		for i := range rep.Checks {
			if rep.Checks[i].Name == "clock" {
				clk = &rep.Checks[i]
			}
		}
		if clk == nil || clk.OK || clk.Fix == "" {
			t.Fatalf("expected failing clock check with fix, got %+v", clk)
		}
		if !strings.Contains(errOut, clk.Fix) {
			t.Fatalf("stderr %q missing clock fix %q", errOut, clk.Fix)
		}

		code, rep, _ = runWithOffset(2 * time.Minute)
		if code != 0 {
			t.Fatalf("skew 2m code = %d, want 0 (checks=%+v)", code, rep.Checks)
		}
		for _, c := range rep.Checks {
			if !c.OK {
				t.Fatalf("expected all checks OK, got %+v", c)
			}
		}
	})

	t.Run("clock skipped when core unreachable", func(t *testing.T) {
		stateDir := t.TempDir()
		pinTestOverlord(t, stateDir)
		var stdout, stderr bytes.Buffer
		deps := baseDoctorDeps()
		deps.checks = checkDeps{
			diskFree:       func(string) (uint64, error) { return 10 << 30, nil },
			listenLoopback: func() error { return nil },
			fleetStatus: func(string, string) (bool, fleetd.Status, error) {
				return false, fleetd.Status{}, nil
			},
		}
		code := runDoctorWithDeps(context.Background(), []string{"--state-dir", stateDir}, &stdout, &stderr, deps)
		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q)", code, stderr.String())
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		for _, c := range rep.Checks {
			if c.Name == "clock" {
				if !c.OK || !strings.HasPrefix(c.Detail, "skipped:") {
					t.Fatalf("expected skipped clock check, got %+v", c)
				}
			}
		}
	})

	t.Run("real disk and loopback checks succeed on nonexistent subdir", func(t *testing.T) {
		var stdout, stderr bytes.Buffer
		deps := baseDoctorDeps()
		stateDir := filepath.Join(t.TempDir(), "nested", "state")
		code := runDoctorWithDeps(context.Background(), []string{"--state-dir", stateDir}, &stdout, &stderr, deps)
		if code != 0 {
			t.Fatalf("code = %d, want 0 (stderr=%q)", code, stderr.String())
		}
		var rep DoctorReport
		if err := json.Unmarshal(stdout.Bytes(), &rep); err != nil {
			t.Fatalf("unmarshal(%q): %v", stdout.String(), err)
		}
		if len(rep.Checks) != 3 {
			t.Fatalf("expected 3 checks, got %+v", rep.Checks)
		}
		for _, c := range rep.Checks {
			if !c.OK {
				t.Fatalf("expected check %+v OK", c)
			}
		}
	})
}
