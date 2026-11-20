// Spike W2: Windows fixed-path self-replace and last-known-good restore
// (docs/spec/03-architecture.md §5.1 K0, §12 ADR-006, §14 Spike W2; docs/spec/01-prd.md E25-S01, E24-S03).
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"trellis.dev/core/internal/version"
)

const (
	defaultVersion           = "v1.0.0-spike"
	defaultWindowsBaseDir    = `C:\ProgramData\trellis-test-w2`
	defaultHeartbeatInterval = 500 * time.Millisecond
	defaultHeartbeatTimeout  = 10 * time.Second
	maxFailedStarts          = 3
)

// Version and FailFast can be overridden at build time via -ldflags "-X main.Version=... -X main.FailFast=true".
var (
	Version  = defaultVersion
	FailFast = "false"
)

func resolvedVersion() string {
	if Version != "" && Version != defaultVersion {
		return Version
	}
	if version.Version != "" && version.Version != "dev" {
		return version.Version
	}
	if Version != "" {
		return Version
	}
	return defaultVersion
}

// ErrorClass classifies OS file/process errors for Windows retry telemetry.
type ErrorClass struct {
	Retryable      bool
	OSError        int
	IsAccessDenied bool // Windows ERROR_ACCESS_DENIED (5)
	IsSharingViol  bool // Windows ERROR_SHARING_VIOLATION (32)
}

func classifyRetryableError(err error) ErrorClass {
	if err == nil {
		return ErrorClass{}
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		switch int(errno) {
		case 5: // ERROR_ACCESS_DENIED
			return ErrorClass{Retryable: true, OSError: 5, IsAccessDenied: true}
		case 32: // ERROR_SHARING_VIOLATION
			return ErrorClass{Retryable: true, OSError: 32, IsSharingViol: true}
		case 33: // ERROR_LOCK_VIOLATION
			return ErrorClass{Retryable: true, OSError: 33}
		}
	}
	return ErrorClass{}
}

// RetryPolicy configures bounded exponential backoff for transient OS error 5/32 locks.
type RetryPolicy struct {
	MaxWait      time.Duration
	InitialDelay time.Duration
	MaxDelay     time.Duration
}

func defaultRetryPolicy() RetryPolicy {
	return RetryPolicy{
		MaxWait:      10 * time.Second,
		InitialDelay: 25 * time.Millisecond,
		MaxDelay:     500 * time.Millisecond,
	}
}

// RetryEvent records a single transient error encountered during a retried step.
type RetryEvent struct {
	Attempt int    `json:"attempt"`
	OSError int    `json:"os_error"`
	Error   string `json:"error"`
	DelayMs int64  `json:"delay_ms"`
}

// StepMetrics holds timing and Windows error 5/32 retry telemetry for one spike step.
type StepMetrics struct {
	Name              string       `json:"name"`
	DurationMs        int64        `json:"duration_ms"`
	Retries           int          `json:"retries"`
	AccessDeniedCount int          `json:"access_denied_count"`
	SharingViolCount  int          `json:"sharing_violation_count"`
	OtherRetryErrors  int          `json:"other_retry_errors"`
	RetryEvents       []RetryEvent `json:"retry_events,omitempty"`
	Detail            string       `json:"detail,omitempty"`
	Passed            bool         `json:"passed"`
	Error             string       `json:"error,omitempty"`
}

// Report is the JSON output emitted by w2-selfreplace.
type Report struct {
	Spike                  string        `json:"spike"`
	GOOS                   string        `json:"goos"`
	GOARCH                 string        `json:"goarch"`
	WorkDir                string        `json:"work_dir"`
	InitialVersion         string        `json:"initial_version"`
	NextVersion            string        `json:"next_version"`
	RestoredVersion        string        `json:"restored_version"`
	FailedStartCount       int           `json:"failed_start_count"`
	TotalDurationMs        int64         `json:"total_duration_ms"`
	TotalRetries           int           `json:"total_retries"`
	TotalAccessDeniedCount int           `json:"total_access_denied_count"`
	TotalSharingViolCount  int           `json:"total_sharing_violation_count"`
	CleanupOK              bool          `json:"cleanup_ok"`
	CleanupError           string        `json:"cleanup_error,omitempty"`
	Passed                 bool          `json:"passed"`
	Steps                  []StepMetrics `json:"steps"`
}

// Heartbeat is the JSON payload written by serve-fake every 500 ms.
type Heartbeat struct {
	Version   string `json:"version"`
	PID       int    `json:"pid"`
	Seq       int    `json:"seq"`
	Timestamp string `json:"timestamp"`
}

// SpikeConfig parameterizes a run of the W2 self-replace spike.
type SpikeConfig struct {
	SelfExe           string
	NextExe           string
	BadNextExe        string
	BaseDir           string
	HeartbeatInterval time.Duration
	HeartbeatTimeout  time.Duration
	RetryPolicy       RetryPolicy
	KeepTemp          bool
}

type spikeOps struct {
	renameFn    func(src, dst string) error
	copyFn      func(src, dst string) error
	removeFn    func(path string) error
	mkdirAllFn  func(path string) error
	removeAllFn func(path string) error
	commandFn   func(ctx context.Context, exePath string, args ...string) *exec.Cmd
	versionFn   func(exePath string) (string, error)
}

func newLocalOps() spikeOps {
	ops := spikeOps{
		renameFn: os.Rename,
		removeFn: os.Remove,
		mkdirAllFn: func(path string) error {
			return os.MkdirAll(path, 0o755)
		},
		removeAllFn: os.RemoveAll,
		commandFn:   exec.CommandContext,
	}
	ops.copyFn = func(src, dst string) error {
		return copyExecutableFile(ops.renameFn, src, dst)
	}
	ops.versionFn = func(exePath string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		cmd := ops.commandFn(ctx, exePath, "version")
		out, err := cmd.Output()
		if err != nil {
			return "", fmt.Errorf("query %s version: %w", exePath, err)
		}
		return strings.TrimSpace(string(out)), nil
	}
	return ops
}

func copyExecutableFile(renameFn func(src, dst string) error, src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	tmp := dst + ".tmp." + strconv.Itoa(os.Getpid())
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := renameFn(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func retryOp(ctx context.Context, policy RetryPolicy, step *StepMetrics, fn func() error) error {
	if policy.MaxWait <= 0 {
		policy.MaxWait = 10 * time.Second
	}
	if policy.InitialDelay <= 0 {
		policy.InitialDelay = 25 * time.Millisecond
	}
	if policy.MaxDelay <= 0 {
		policy.MaxDelay = 500 * time.Millisecond
	}

	deadline := time.Now().Add(policy.MaxWait)
	delay := policy.InitialDelay
	attempt := 0

	for {
		attempt++
		err := fn()
		if err == nil {
			return nil
		}

		cls := classifyRetryableError(err)
		if !cls.Retryable || !time.Now().Before(deadline) {
			return err
		}

		step.Retries++
		if cls.IsAccessDenied {
			step.AccessDeniedCount++
		} else if cls.IsSharingViol {
			step.SharingViolCount++
		} else {
			step.OtherRetryErrors++
		}

		wait := delay
		if remaining := time.Until(deadline); wait > remaining {
			wait = remaining
		}
		step.RetryEvents = append(step.RetryEvents, RetryEvent{
			Attempt: attempt,
			OSError: cls.OSError,
			Error:   err.Error(),
			DelayMs: wait.Milliseconds(),
		})

		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}

		delay *= 2
		if delay > policy.MaxDelay {
			delay = policy.MaxDelay
		}
	}
}

func writeHeartbeatAtomic(ctx context.Context, policy RetryPolicy, step *StepMetrics, hbPath string, hb Heartbeat) error {
	payload, err := json.Marshal(hb)
	if err != nil {
		return err
	}
	tmpPath := hbPath + ".tmp." + strconv.Itoa(os.Getpid())

	if err := retryOp(ctx, policy, step, func() error {
		f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return err
		}
		if _, err := f.Write(payload); err != nil {
			_ = f.Close()
			return err
		}
		if err := f.Sync(); err != nil {
			_ = f.Close()
			return err
		}
		return f.Close()
	}); err != nil {
		return err
	}

	return retryOp(ctx, policy, step, func() error {
		return os.Rename(tmpPath, hbPath)
	})
}

func readHeartbeat(hbPath string) (Heartbeat, error) {
	data, err := os.ReadFile(hbPath)
	if err != nil {
		return Heartbeat{}, err
	}
	var hb Heartbeat
	if err := json.Unmarshal(bytes.TrimSpace(data), &hb); err != nil {
		return Heartbeat{}, err
	}
	return hb, nil
}

func runServeFake(args []string, ver string, bakedFailFast bool) int {
	fs := flag.NewFlagSet("serve-fake", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	hbPath := fs.String("heartbeat", "", "path to heartbeat JSON file")
	interval := fs.Duration("interval", defaultHeartbeatInterval, "heartbeat interval")
	failFast := fs.Bool("fail-fast", false, "exit 1 immediately")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	if bakedFailFast || *failFast {
		return 1
	}
	if *hbPath == "" {
		fmt.Fprintln(os.Stderr, "serve-fake: -heartbeat is required")
		return 2
	}
	if *interval <= 0 {
		*interval = defaultHeartbeatInterval
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Exit cleanly when parent closes stdin.
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		stop()
	}()

	policy := RetryPolicy{
		MaxWait:      2 * time.Second,
		InitialDelay: 10 * time.Millisecond,
		MaxDelay:     100 * time.Millisecond,
	}
	var scratch StepMetrics
	pid := os.Getpid()
	seq := 0

	emit := func() error {
		seq++
		return writeHeartbeatAtomic(ctx, policy, &scratch, *hbPath, Heartbeat{
			Version:   ver,
			PID:       pid,
			Seq:       seq,
			Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		})
	}

	if err := emit(); err != nil && ctx.Err() == nil {
		fmt.Fprintf(os.Stderr, "serve-fake initial heartbeat error: %v\n", err)
		return 1
	}

	ticker := time.NewTicker(*interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return 0
		case <-ticker.C:
			if err := emit(); err != nil && ctx.Err() == nil {
				fmt.Fprintf(os.Stderr, "serve-fake heartbeat error: %v\n", err)
				return 1
			}
		}
	}
}

type runningProc struct {
	cmd       *exec.Cmd
	stdin     io.WriteCloser
	waitCh    chan error
	pid       int
	stderrBuf bytes.Buffer
}

func startProcWithRetry(ctx context.Context, policy RetryPolicy, step *StepMetrics, ops spikeOps, exePath string, args ...string) (*runningProc, error) {
	var proc *runningProc
	err := retryOp(ctx, policy, step, func() error {
		cmd := ops.commandFn(ctx, exePath, args...)
		stdin, err := cmd.StdinPipe()
		if err != nil {
			return err
		}
		rp := &runningProc{
			cmd:    cmd,
			stdin:  stdin,
			waitCh: make(chan error, 1),
		}
		cmd.Stderr = &rp.stderrBuf
		if err := cmd.Start(); err != nil {
			_ = stdin.Close()
			return err
		}
		rp.pid = cmd.Process.Pid
		go func() {
			rp.waitCh <- cmd.Wait()
		}()
		proc = rp
		return nil
	})
	return proc, err
}

func (p *runningProc) stop() error {
	if p == nil {
		return nil
	}
	if p.stdin != nil {
		_ = p.stdin.Close()
	}
	select {
	case err := <-p.waitCh:
		return err
	case <-time.After(2 * time.Second):
	}
	if p.cmd.Process != nil {
		_ = p.cmd.Process.Kill()
	}
	return <-p.waitCh
}

func waitForHeartbeat(ctx context.Context, proc *runningProc, hbPath, wantVersion string, minSeq int, timeout time.Duration) (Heartbeat, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return Heartbeat{}, ctx.Err()
		case waitErr := <-proc.waitCh:
			return Heartbeat{}, fmt.Errorf("process exited prematurely (%v): stderr=%s", waitErr, strings.TrimSpace(proc.stderrBuf.String()))
		default:
		}

		hb, err := readHeartbeat(hbPath)
		if err == nil && hb.PID == proc.pid && hb.Version == wantVersion && hb.Seq >= minSeq {
			return hb, nil
		}
		time.Sleep(25 * time.Millisecond)
	}
	return Heartbeat{}, fmt.Errorf("timed out waiting for heartbeat version=%q pid=%d seq>=%d", wantVersion, proc.pid, minSeq)
}

func runSpike(ctx context.Context, cfg SpikeConfig, ops spikeOps) (report Report, err error) {
	if cfg.HeartbeatInterval <= 0 {
		cfg.HeartbeatInterval = defaultHeartbeatInterval
	}
	if cfg.HeartbeatTimeout <= 0 {
		cfg.HeartbeatTimeout = defaultHeartbeatTimeout
	}
	if cfg.RetryPolicy.MaxWait <= 0 {
		cfg.RetryPolicy = defaultRetryPolicy()
	}

	report = Report{
		Spike:  "W2",
		GOOS:   runtime.GOOS,
		GOARCH: runtime.GOARCH,
	}
	totalStart := time.Now()

	var workDir string
	var activeProc *runningProc

	recordStep := func(name string, fn func(step *StepMetrics) error) error {
		step := StepMetrics{Name: name}
		start := time.Now()
		err := fn(&step)
		step.DurationMs = time.Since(start).Milliseconds()
		step.Passed = err == nil
		if err != nil {
			step.Error = err.Error()
		}
		report.Steps = append(report.Steps, step)
		report.TotalRetries += step.Retries
		report.TotalAccessDeniedCount += step.AccessDeniedCount
		report.TotalSharingViolCount += step.SharingViolCount
		return err
	}

	defer func() {
		if activeProc != nil {
			_ = activeProc.stop()
			activeProc = nil
		}
		if workDir != "" && !cfg.KeepTemp {
			cleanupErr := recordStep("cleanup", func(step *StepMetrics) error {
				err := retryOp(context.Background(), cfg.RetryPolicy, step, func() error {
					return ops.removeAllFn(workDir)
				})
				if err != nil {
					return err
				}
				// Remove parent base dir only if empty (no error if other files remain).
				_ = os.Remove(cfg.BaseDir)
				return nil
			})
			report.CleanupOK = cleanupErr == nil
			if cleanupErr != nil {
				report.CleanupError = cleanupErr.Error()
			}
		} else {
			report.CleanupOK = true
		}
		report.TotalDurationMs = time.Since(totalStart).Milliseconds()
	}()

	// Step 1: Create temp dir under BaseDir (C:\ProgramData\trellis-test-w2 on Windows).
	if err := recordStep("setup_temp_dir", func(step *StepMetrics) error {
		if err := ops.mkdirAllFn(cfg.BaseDir); err != nil {
			return fmt.Errorf("mkdir %s: %w", cfg.BaseDir, err)
		}
		dir, err := os.MkdirTemp(cfg.BaseDir, "run-*")
		if err != nil {
			return fmt.Errorf("mkdtemp under %s: %w", cfg.BaseDir, err)
		}
		workDir = dir
		report.WorkDir = workDir
		step.Detail = workDir
		return nil
	}); err != nil {
		return report, err
	}

	exePath := filepath.Join(workDir, "trellisd.exe")
	nextPath := filepath.Join(workDir, "trellisd.next")
	lkgPath := filepath.Join(workDir, "trellisd.lkg")
	hbPath := filepath.Join(workDir, "heartbeat.json")

	// Step 2: Copy self as trellisd.exe.
	if err := recordStep("copy_initial_exe", func(step *StepMetrics) error {
		ver, err := ops.versionFn(cfg.SelfExe)
		if err != nil {
			return err
		}
		report.InitialVersion = ver
		if err := retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.copyFn(cfg.SelfExe, exePath)
		}); err != nil {
			return err
		}
		step.Detail = fmt.Sprintf("version=%s", ver)
		return nil
	}); err != nil {
		return report, err
	}

	// Step 3: Start trellisd.exe in serve-fake mode and verify heartbeats.
	if err := recordStep("start_initial_exe", func(step *StepMetrics) error {
		_ = ops.removeFn(hbPath)
		p, err := startProcWithRetry(ctx, cfg.RetryPolicy, step, ops, exePath,
			"serve-fake", "-heartbeat", hbPath, "-interval", cfg.HeartbeatInterval.String())
		if err != nil {
			return err
		}
		activeProc = p
		hb, err := waitForHeartbeat(ctx, activeProc, hbPath, report.InitialVersion, 2, cfg.HeartbeatTimeout)
		if err != nil {
			return err
		}
		step.Detail = fmt.Sprintf("pid=%d version=%s seq=%d", hb.PID, hb.Version, hb.Seq)
		return nil
	}); err != nil {
		return report, err
	}

	// Step 4: Stage trellisd.next (copy built with a different -X version string).
	if err := recordStep("stage_next_exe", func(step *StepMetrics) error {
		ver, err := ops.versionFn(cfg.NextExe)
		if err != nil {
			return err
		}
		if ver == "" || ver == report.InitialVersion {
			return fmt.Errorf("next binary version %q must differ from initial version %q", ver, report.InitialVersion)
		}
		report.NextVersion = ver
		if err := retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.copyFn(cfg.NextExe, nextPath)
		}); err != nil {
			return err
		}
		step.Detail = fmt.Sprintf("version=%s", ver)
		return nil
	}); err != nil {
		return report, err
	}

	// Step 5: ADR-006 swap part 1 — rename RUNNING trellisd.exe -> trellisd.lkg.
	if err := recordStep("swap_rename_running_to_lkg", func(step *StepMetrics) error {
		return retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.renameFn(exePath, lkgPath)
		})
	}); err != nil {
		return report, err
	}

	// Step 6: ADR-006 swap part 2 — copy trellisd.next -> trellisd.exe (while old process is still running).
	if err := recordStep("swap_copy_next_to_exe", func(step *StepMetrics) error {
		if err := retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.copyFn(nextPath, exePath)
		}); err != nil {
			return err
		}
		return retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.removeFn(nextPath)
		})
	}); err != nil {
		return report, err
	}

	// Step 7: Restart — stop old process (running from trellisd.lkg) and start new trellisd.exe.
	if err := recordStep("restart_new_exe", func(step *StepMetrics) error {
		if err := activeProc.stop(); err != nil && !errors.Is(err, context.Canceled) {
			// Wait returns exit status; on Windows Kill() returns non-nil exit status, which is expected if killed.
			_ = err
		}
		activeProc = nil
		_ = ops.removeFn(hbPath)

		p, err := startProcWithRetry(ctx, cfg.RetryPolicy, step, ops, exePath,
			"serve-fake", "-heartbeat", hbPath, "-interval", cfg.HeartbeatInterval.String())
		if err != nil {
			return err
		}
		activeProc = p
		step.Detail = fmt.Sprintf("pid=%d", p.pid)
		return nil
	}); err != nil {
		return report, err
	}

	// Step 8: Verify new version heartbeats.
	if err := recordStep("verify_new_heartbeat", func(step *StepMetrics) error {
		hb, err := waitForHeartbeat(ctx, activeProc, hbPath, report.NextVersion, 2, cfg.HeartbeatTimeout)
		if err != nil {
			return err
		}
		step.Detail = fmt.Sprintf("pid=%d version=%s seq=%d", hb.PID, hb.Version, hb.Seq)
		return nil
	}); err != nil {
		return report, err
	}

	// Step 9: Stage a 'bad' trellisd.next (mode that exits 1 at once).
	badSource := cfg.BadNextExe
	if badSource == "" {
		badSource = cfg.SelfExe
	}
	if err := recordStep("stage_bad_next", func(step *StepMetrics) error {
		return retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.copyFn(badSource, nextPath)
		})
	}); err != nil {
		return report, err
	}

	// Step 10: Swap running v2 trellisd.exe -> trellisd.lkg (replacing v1 LKG while v2 is running).
	if err := recordStep("bad_swap_rename_running_to_lkg", func(step *StepMetrics) error {
		return retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.renameFn(exePath, lkgPath)
		})
	}); err != nil {
		return report, err
	}

	// Step 11: Copy bad trellisd.next -> trellisd.exe.
	if err := recordStep("bad_swap_copy_next_to_exe", func(step *StepMetrics) error {
		if err := retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.copyFn(nextPath, exePath)
		}); err != nil {
			return err
		}
		return retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.removeFn(nextPath)
		})
	}); err != nil {
		return report, err
	}

	// Step 12: Stop v2, observe 3 failed starts of bad trellisd.exe (exits 1 at once).
	if err := recordStep("bad_observe_3_failed_starts", func(step *StepMetrics) error {
		_ = activeProc.stop()
		activeProc = nil

		for i := 1; i <= maxFailedStarts; i++ {
			var runErr error
			if err := retryOp(ctx, cfg.RetryPolicy, step, func() error {
				var cmd *exec.Cmd
				if cfg.BadNextExe != "" {
					cmd = ops.commandFn(ctx, exePath, "serve-fake", "-heartbeat", hbPath, "-interval", cfg.HeartbeatInterval.String())
				} else {
					cmd = ops.commandFn(ctx, exePath, "fail-fast")
				}
				runErr = cmd.Run()
				// Only retry if starting the executable hit Windows os error 5/32,
				// not when the child actually ran and exited 1.
				var exitErr *exec.ExitError
				if errors.As(runErr, &exitErr) {
					return nil
				}
				return runErr
			}); err != nil {
				return fmt.Errorf("attempt %d failed to launch: %w", i, err)
			}
			var exitErr *exec.ExitError
			if !errors.As(runErr, &exitErr) || exitErr.ExitCode() != 1 {
				return fmt.Errorf("attempt %d: expected exit code 1, got err=%v", i, runErr)
			}
			report.FailedStartCount++
		}
		step.Detail = fmt.Sprintf("failed_starts=%d", report.FailedStartCount)
		return nil
	}); err != nil {
		return report, err
	}

	// Step 13: Restore trellisd.lkg -> trellisd.exe.
	if err := recordStep("restore_lkg_to_exe", func(step *StepMetrics) error {
		return retryOp(ctx, cfg.RetryPolicy, step, func() error {
			return ops.copyFn(lkgPath, exePath)
		})
	}); err != nil {
		return report, err
	}

	// Step 14: Start restored trellisd.exe (serve-fake).
	if err := recordStep("restart_restored_exe", func(step *StepMetrics) error {
		_ = ops.removeFn(hbPath)
		p, err := startProcWithRetry(ctx, cfg.RetryPolicy, step, ops, exePath,
			"serve-fake", "-heartbeat", hbPath, "-interval", cfg.HeartbeatInterval.String())
		if err != nil {
			return err
		}
		activeProc = p
		step.Detail = fmt.Sprintf("pid=%d", p.pid)
		return nil
	}); err != nil {
		return report, err
	}

	// Step 15: Verify old (pre-bad LKG) version runs again and heartbeats, then stop it.
	if err := recordStep("verify_restored_heartbeat", func(step *StepMetrics) error {
		hb, err := waitForHeartbeat(ctx, activeProc, hbPath, report.NextVersion, 2, cfg.HeartbeatTimeout)
		if err != nil {
			return err
		}
		report.RestoredVersion = hb.Version
		step.Detail = fmt.Sprintf("pid=%d version=%s seq=%d", hb.PID, hb.Version, hb.Seq)
		_ = activeProc.stop()
		activeProc = nil
		return nil
	}); err != nil {
		return report, err
	}

	report.Passed = true
	return report, nil
}
