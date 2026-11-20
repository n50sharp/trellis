// Spike W2 tests: heartbeat, Windows error 5/32 retry classification, and ADR-006 swap + LKG restore workflow.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestClassifyOSError(t *testing.T) {
	cases := []struct {
		name           string
		err            error
		wantRetryable  bool
		wantOSError    int
		wantDenied     bool
		wantSharingVio bool
	}{
		{
			name:          "windows access denied (os error 5)",
			err:           &os.PathError{Op: "rename", Path: "trellisd.exe", Err: syscall.Errno(5)},
			wantRetryable: true,
			wantOSError:   5,
			wantDenied:    true,
		},
		{
			name:           "windows sharing violation (os error 32)",
			err:            &os.PathError{Op: "open", Path: "trellisd.exe", Err: syscall.Errno(32)},
			wantRetryable:  true,
			wantOSError:    32,
			wantSharingVio: true,
		},
		{
			name:          "windows lock violation (os error 33)",
			err:           &os.PathError{Op: "open", Path: "trellisd.exe", Err: syscall.Errno(33)},
			wantRetryable: true,
			wantOSError:   33,
		},
		{
			name:          "not exist is fatal",
			err:           os.ErrNotExist,
			wantRetryable: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := classifyRetryableError(tc.err)
			if got.Retryable != tc.wantRetryable {
				t.Fatalf("Retryable = %v, want %v", got.Retryable, tc.wantRetryable)
			}
			if got.OSError != tc.wantOSError {
				t.Fatalf("OSError = %d, want %d", got.OSError, tc.wantOSError)
			}
			if got.IsAccessDenied != tc.wantDenied {
				t.Fatalf("IsAccessDenied = %v, want %v", got.IsAccessDenied, tc.wantDenied)
			}
			if got.IsSharingViol != tc.wantSharingVio {
				t.Fatalf("IsSharingViol = %v, want %v", got.IsSharingViol, tc.wantSharingVio)
			}
		})
	}
}

func TestRetryOpCountsErrorsAndRetries(t *testing.T) {
	attempts := 0
	policy := RetryPolicy{
		MaxWait:      2 * time.Second,
		InitialDelay: 1 * time.Millisecond,
		MaxDelay:     5 * time.Millisecond,
	}

	var step StepMetrics
	err := retryOp(context.Background(), policy, &step, func() error {
		attempts++
		switch attempts {
		case 1:
			return &os.PathError{Op: "rename", Path: "trellisd.exe", Err: syscall.Errno(5)}
		case 2:
			return &os.PathError{Op: "rename", Path: "trellisd.exe", Err: syscall.Errno(32)}
		case 3:
			return &os.PathError{Op: "rename", Path: "trellisd.exe", Err: syscall.Errno(5)}
		default:
			return nil
		}
	})
	if err != nil {
		t.Fatalf("retryOp failed: %v", err)
	}
	if attempts != 4 {
		t.Fatalf("attempts = %d, want 4", attempts)
	}
	if step.Retries != 3 {
		t.Fatalf("Retries = %d, want 3", step.Retries)
	}
	if step.AccessDeniedCount != 2 {
		t.Fatalf("AccessDeniedCount = %d, want 2", step.AccessDeniedCount)
	}
	if step.SharingViolCount != 1 {
		t.Fatalf("SharingViolCount = %d, want 1", step.SharingViolCount)
	}
	if len(step.RetryEvents) != 3 {
		t.Fatalf("len(RetryEvents) = %d, want 3", len(step.RetryEvents))
	}

	var fatalStep StepMetrics
	fatalErr := errors.New("boom")
	err = retryOp(context.Background(), policy, &fatalStep, func() error {
		return fatalErr
	})
	if !errors.Is(err, fatalErr) {
		t.Fatalf("got err %v, want %v", err, fatalErr)
	}
	if fatalStep.Retries != 0 {
		t.Fatalf("fatalStep.Retries = %d, want 0", fatalStep.Retries)
	}
}

func TestHeartbeatWriteAndRead(t *testing.T) {
	dir := t.TempDir()
	hbPath := filepath.Join(dir, "heartbeat.json")
	policy := defaultRetryPolicy()
	var step StepMetrics

	want := Heartbeat{
		Version:   "v2.0.0-spike",
		PID:       4242,
		Seq:       3,
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
	}
	if err := writeHeartbeatAtomic(context.Background(), policy, &step, hbPath, want); err != nil {
		t.Fatalf("writeHeartbeatAtomic: %v", err)
	}

	got, err := readHeartbeat(hbPath)
	if err != nil {
		t.Fatalf("readHeartbeat: %v", err)
	}
	if got.Version != want.Version || got.PID != want.PID || got.Seq != want.Seq {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}

// TestHelperServeFake acts as a real child subprocess for TestRunSpikeWorkflow,
// running the real serve-fake and fail-fast handlers in a separate OS process.
func TestHelperServeFake(t *testing.T) {
	if os.Getenv("W2_TEST_HELPER") != "1" {
		return
	}
	args := os.Args
	idx := -1
	for i, a := range args {
		if a == "--" {
			idx = i + 1
			break
		}
	}
	if idx < 0 || idx >= len(args) {
		os.Exit(2)
	}
	subArgs := args[idx:]

	ver := os.Getenv("W2_TEST_VERSION")
	if ver == "" {
		ver = "v1.0.0-test"
	}

	// Read baked version tag from executable marker if present.
	if exe, err := os.Executable(); err == nil {
		if data, err := os.ReadFile(exe + ".ver"); err == nil {
			ver = strings.TrimSpace(string(data))
		}
	}

	switch subArgs[0] {
	case "version":
		fmt.Println(ver)
		os.Exit(0)
	case "fail-fast":
		os.Exit(1)
	case "serve-fake":
		os.Exit(runServeFake(subArgs[1:], ver, false))
	default:
		os.Exit(2)
	}
}

func TestRunSpikeWorkflow(t *testing.T) {
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	baseDir := filepath.Join(t.TempDir(), "trellis-test-w2")
	stageDir := t.TempDir()
	v1Bin := filepath.Join(stageDir, "w2-v1.bin")
	v2Bin := filepath.Join(stageDir, "w2-v2.bin")

	// Copy the test binary as two distinct source executables with sidecar version markers
	// so the subprocess helper reports distinct versions after copy/rename.
	if err := copyFileSimple(selfExe, v1Bin); err != nil {
		t.Fatalf("copy v1: %v", err)
	}
	if err := copyFileSimple(selfExe, v2Bin); err != nil {
		t.Fatalf("copy v2: %v", err)
	}

	ops := newLocalOps()
	ops.renameFn = func(src, dst string) error {
		if err := os.Rename(src, dst); err != nil {
			return err
		}
		// Keep version marker paired across rename (models embedded -X version string).
		if _, err := os.Stat(src + ".ver"); err == nil {
			_ = os.Rename(src+".ver", dst+".ver")
		}
		return nil
	}
	ops.copyFn = func(src, dst string) error {
		if err := copyFileSimple(src, dst); err != nil {
			return err
		}
		if src == v1Bin {
			return os.WriteFile(dst+".ver", []byte("v1.0.0-test\n"), 0o644)
		}
		if src == v2Bin {
			return os.WriteFile(dst+".ver", []byte("v2.0.0-test\n"), 0o644)
		}
		if data, err := os.ReadFile(src + ".ver"); err == nil {
			return os.WriteFile(dst+".ver", data, 0o644)
		}
		return nil
	}
	ops.removeFn = func(path string) error {
		_ = os.Remove(path + ".ver")
		return os.Remove(path)
	}
	ops.commandFn = func(ctx context.Context, exePath string, args ...string) *exec.Cmd {
		cmdArgs := append([]string{"-test.run=TestHelperServeFake", "--"}, args...)
		cmd := exec.CommandContext(ctx, exePath, cmdArgs...)
		cmd.Env = append(os.Environ(), "W2_TEST_HELPER=1", "W2_TEST_VERSION=v1.0.0-test")
		return cmd
	}
	ops.versionFn = func(exePath string) (string, error) {
		if data, err := os.ReadFile(exePath + ".ver"); err == nil {
			return strings.TrimSpace(string(data)), nil
		}
		if exePath == v1Bin {
			return "v1.0.0-test", nil
		}
		if exePath == v2Bin {
			return "v2.0.0-test", nil
		}
		return "v1.0.0-test", nil
	}

	cfg := SpikeConfig{
		SelfExe:           v1Bin,
		NextExe:           v2Bin,
		BaseDir:           baseDir,
		HeartbeatInterval: 30 * time.Millisecond,
		HeartbeatTimeout:  1500 * time.Millisecond,
		RetryPolicy: RetryPolicy{
			MaxWait:      1500 * time.Millisecond,
			InitialDelay: 5 * time.Millisecond,
			MaxDelay:     25 * time.Millisecond,
		},
	}

	report, err := runSpike(context.Background(), cfg, ops)
	if err != nil {
		raw, _ := json.MarshalIndent(report, "", "  ")
		t.Fatalf("runSpike failed: %v\nreport:\n%s", err, string(raw))
	}
	if !report.Passed {
		t.Fatalf("expected report.Passed=true, got false: %+v", report)
	}
	if report.InitialVersion != "v1.0.0-test" {
		t.Fatalf("InitialVersion = %q, want v1.0.0-test", report.InitialVersion)
	}
	if report.NextVersion != "v2.0.0-test" {
		t.Fatalf("NextVersion = %q, want v2.0.0-test", report.NextVersion)
	}
	if report.RestoredVersion != "v2.0.0-test" {
		t.Fatalf("RestoredVersion = %q, want v2.0.0-test", report.RestoredVersion)
	}
	if report.FailedStartCount != 3 {
		t.Fatalf("FailedStartCount = %d, want 3", report.FailedStartCount)
	}
	if !report.CleanupOK {
		t.Fatalf("expected CleanupOK=true, got err=%q", report.CleanupError)
	}
	if _, err := os.Stat(baseDir); !os.IsNotExist(err) {
		t.Fatalf("expected baseDir %s to be cleaned up, stat err=%v", baseDir, err)
	}

	// Verify JSON marshaling works cleanly.
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatalf("json.Marshal(report): %v", err)
	}
	var roundTrip Report
	if err := json.Unmarshal(raw, &roundTrip); err != nil {
		t.Fatalf("json.Unmarshal(report): %v", err)
	}
	if len(roundTrip.Steps) < 10 {
		t.Fatalf("expected detailed steps in report, got %d", len(roundTrip.Steps))
	}
}

func TestRunSpikeCountsTransientWindowsLocks(t *testing.T) {
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	baseDir := filepath.Join(t.TempDir(), "trellis-test-w2")
	stageDir := t.TempDir()
	v1Bin := filepath.Join(stageDir, "w2-v1.bin")
	v2Bin := filepath.Join(stageDir, "w2-v2.bin")
	if err := copyFileSimple(selfExe, v1Bin); err != nil {
		t.Fatalf("copy v1: %v", err)
	}
	if err := copyFileSimple(selfExe, v2Bin); err != nil {
		t.Fatalf("copy v2: %v", err)
	}

	var renameCalls, copyCalls int
	ops := newLocalOps()
	ops.renameFn = func(src, dst string) error {
		renameCalls++
		if renameCalls == 1 {
			return &os.PathError{Op: "rename", Path: src, Err: syscall.Errno(32)}
		}
		if err := os.Rename(src, dst); err != nil {
			return err
		}
		if _, err := os.Stat(src + ".ver"); err == nil {
			_ = os.Rename(src+".ver", dst+".ver")
		}
		return nil
	}
	ops.copyFn = func(src, dst string) error {
		copyCalls++
		if copyCalls == 3 {
			return &os.PathError{Op: "open", Path: dst, Err: syscall.Errno(5)}
		}
		if err := copyFileSimple(src, dst); err != nil {
			return err
		}
		if src == v1Bin {
			return os.WriteFile(dst+".ver", []byte("v1.0.0-test\n"), 0o644)
		}
		if src == v2Bin {
			return os.WriteFile(dst+".ver", []byte("v2.0.0-test\n"), 0o644)
		}
		if data, err := os.ReadFile(src + ".ver"); err == nil {
			return os.WriteFile(dst+".ver", data, 0o644)
		}
		return nil
	}
	ops.removeFn = func(path string) error {
		_ = os.Remove(path + ".ver")
		return os.Remove(path)
	}
	ops.commandFn = func(ctx context.Context, exePath string, args ...string) *exec.Cmd {
		cmdArgs := append([]string{"-test.run=TestHelperServeFake", "--"}, args...)
		cmd := exec.CommandContext(ctx, exePath, cmdArgs...)
		cmd.Env = append(os.Environ(), "W2_TEST_HELPER=1", "W2_TEST_VERSION=v1.0.0-test")
		return cmd
	}
	ops.versionFn = func(exePath string) (string, error) {
		if data, err := os.ReadFile(exePath + ".ver"); err == nil {
			return strings.TrimSpace(string(data)), nil
		}
		if exePath == v1Bin {
			return "v1.0.0-test", nil
		}
		if exePath == v2Bin {
			return "v2.0.0-test", nil
		}
		return "v1.0.0-test", nil
	}

	cfg := SpikeConfig{
		SelfExe:           v1Bin,
		NextExe:           v2Bin,
		BaseDir:           baseDir,
		HeartbeatInterval: 30 * time.Millisecond,
		HeartbeatTimeout:  1500 * time.Millisecond,
		RetryPolicy: RetryPolicy{
			MaxWait:      1500 * time.Millisecond,
			InitialDelay: 5 * time.Millisecond,
			MaxDelay:     25 * time.Millisecond,
		},
	}

	report, err := runSpike(context.Background(), cfg, ops)
	if err != nil {
		t.Fatalf("runSpike failed: %v", err)
	}
	if !report.Passed {
		t.Fatalf("expected Passed=true")
	}
	if report.TotalRetries != 2 {
		t.Fatalf("TotalRetries = %d, want 2", report.TotalRetries)
	}
	if report.TotalAccessDeniedCount != 1 {
		t.Fatalf("TotalAccessDeniedCount = %d, want 1", report.TotalAccessDeniedCount)
	}
	if report.TotalSharingViolCount != 1 {
		t.Fatalf("TotalSharingViolCount = %d, want 1", report.TotalSharingViolCount)
	}
}

func copyFileSimple(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	tmp := dst + ".tmp." + strconv.Itoa(os.Getpid())
	if err := os.WriteFile(tmp, data, 0o755); err != nil {
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
