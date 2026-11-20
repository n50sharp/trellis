//go:build privileged && windows

// Privileged Windows Service Control Manager lifecycle test for trellis-boot.
package boot_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
	"trellis.dev/core/internal/boot"
)

const privilegedTestService = "trellis-test-boot"

func TestWindowsServiceLifecycle(t *testing.T) {
	// Ensure no stale service from a prior aborted run remains.
	_ = boot.UninstallService(privilegedTestService)
	defer func() {
		_ = boot.UninstallService(privilegedTestService)
	}()

	tmpDir := t.TempDir()
	bootExe := filepath.Join(tmpDir, "trellis-boot.exe")
	buildCmd := exec.Command("go", "build", "-o", bootExe, "../../cmd/trellis-boot")
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("build trellis-boot.exe: %v\n%s", err, string(out))
	}

	copyFile(t, testBins.okV1, filepath.Join(tmpDir, "trellisd.exe"), 0755)

	if err := boot.InstallService(privilegedTestService, bootExe, "run", "--bin-dir", tmpDir, "--state-dir", tmpDir); err != nil {
		t.Fatalf("InstallService: %v", err)
	}

	m, err := mgr.Connect()
	if err != nil {
		t.Fatalf("mgr.Connect: %v", err)
	}
	defer m.Disconnect()

	s, err := m.OpenService(privilegedTestService)
	if err != nil {
		t.Fatalf("OpenService: %v", err)
	}
	defer s.Close()

	cfg, err := s.Config()
	if err != nil {
		t.Fatalf("s.Config: %v", err)
	}
	if cfg.StartType != mgr.StartAutomatic {
		t.Errorf("StartType = %d, want StartAutomatic (%d)", cfg.StartType, mgr.StartAutomatic)
	}
	if cfg.ServiceStartName != "LocalSystem" {
		t.Errorf("ServiceStartName = %q, want LocalSystem", cfg.ServiceStartName)
	}
	actions, err := s.RecoveryActions()
	if err != nil {
		t.Fatalf("RecoveryActions: %v", err)
	}
	if len(actions) == 0 || actions[0].Type != mgr.ServiceRestart {
		t.Errorf("RecoveryActions = %+v, want ServiceRestart", actions)
	}
	rp, err := s.ResetPeriod()
	if err != nil {
		t.Fatalf("ResetPeriod: %v", err)
	}
	if rp != windows.INFINITE {
		t.Errorf("ResetPeriod = %d, want INFINITE (%d)", rp, windows.INFINITE)
	}

	if err := s.Start(); err != nil {
		t.Fatalf("s.Start: %v", err)
	}

	waitServiceState(t, s, svc.Running, 10*time.Second)

	// Verify core started and boot.status was written.
	waitCondition(t, 5*time.Second, "boot.status created by running service", func() bool {
		_, err := os.Stat(filepath.Join(tmpDir, "boot.status"))
		return err == nil
	})

	if _, err := s.Control(svc.Stop); err != nil {
		t.Fatalf("s.Control(Stop): %v", err)
	}
	waitServiceState(t, s, svc.Stopped, 10*time.Second)

	s.Close()
	if err := boot.UninstallService(privilegedTestService); err != nil {
		t.Fatalf("UninstallService: %v", err)
	}
}

func waitServiceState(t *testing.T, s *mgr.Service, want svc.State, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		st, err := s.Query()
		if err != nil {
			t.Fatalf("s.Query: %v", err)
		}
		if st.State == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for service state %d (current %d)", want, st.State)
		}
		time.Sleep(100 * time.Millisecond)
	}
}
