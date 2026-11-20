//go:build windows && privileged

// Privileged Windows host verification for Spike W2 (docs/spec/03-architecture.md §14, ADR-006).
// Builds v1 and v2 executables with distinct -X main.Version values and runs the full
// self-replace + LKG restore spike under C:\ProgramData\trellis-test-w2 with Defender active.
package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestPrivilegedWindowsSelfReplaceWithDefender(t *testing.T) {
	buildDir := t.TempDir()
	v1Exe := filepath.Join(buildDir, "w2-selfreplace-v1.exe")
	v2Exe := filepath.Join(buildDir, "w2-selfreplace-v2.exe")

	buildBinary := func(outPath, ver string) {
		t.Helper()
		cmd := exec.Command("go", "build",
			"-ldflags", "-X main.Version="+ver,
			"-o", outPath,
			".",
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("go build (%s): %v\n%s", ver, err, string(out))
		}
	}

	buildBinary(v1Exe, "v1.0.0-w2")
	buildBinary(v2Exe, "v2.0.0-w2")

	cmd := exec.Command(v1Exe, "-next", v2Exe)
	out, err := cmd.CombinedOutput()
	t.Logf("w2-selfreplace output:\n%s", string(out))
	if err != nil {
		t.Fatalf("w2-selfreplace failed: %v", err)
	}

	var report Report
	if err := json.Unmarshal(out, &report); err != nil {
		t.Fatalf("parse JSON report: %v", err)
	}
	if !report.Passed {
		t.Fatalf("spike report Passed=false: %+v", report)
	}
	if report.InitialVersion != "v1.0.0-w2" || report.NextVersion != "v2.0.0-w2" || report.RestoredVersion != "v2.0.0-w2" {
		t.Fatalf("unexpected versions in report: %+v", report)
	}
	if report.FailedStartCount != 3 {
		t.Fatalf("FailedStartCount = %d, want 3", report.FailedStartCount)
	}
	if !report.CleanupOK {
		t.Fatalf("CleanupOK=false: %s", report.CleanupError)
	}
	if _, err := os.Stat(defaultWindowsBaseDir); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be cleaned up, stat err=%v", defaultWindowsBaseDir, err)
	}
}
