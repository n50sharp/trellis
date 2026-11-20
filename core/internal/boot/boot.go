// Package boot implements K0 (docs/spec/03-architecture.md §5.1, ADR-006, 05-design.md §6.3, §7.1).
package boot

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"trellis.dev/core/internal/envelope"
)

// Config configures boot.Run (K0).
type Config struct {
	Ctx                                                               context.Context
	BinDir, StateDir, NotifySocket, ServiceName                       string
	CoreArgs                                                          []string
	OwnerKeys                                                         map[string]ed25519.PublicKey
	ReadyTimeout, BackoffMin, BackoffMax, WatchdogInterval, StopGrace time.Duration
	MaxFailedStarts                                                   int
	Stderr                                                            io.Writer
}

// Status is written atomically to <StateDir>/boot.status.
type Status struct {
	CoreVersion  string `json:"core_version"`
	LKGVersion   string `json:"lkg_version"`
	FailedStarts int    `json:"failed_starts"`
	LastRestore  string `json:"last_restore"`
}

func def[T comparable](p *T, v T) {
	if *p == *new(T) {
		*p = v
	}
}

// Run supervises <BinDir>/trellisd serve, swaps verified trellisd.next updates,
// restores trellisd.lkg after MaxFailedStarts failed starts, and notifies systemd.
func Run(cfg Config) error {
	if cfg.BinDir == "" {
		return errors.New("boot: BinDir is required")
	}
	def(&cfg.StateDir, cfg.BinDir)
	def(&cfg.ReadyTimeout, 60*time.Second)
	def(&cfg.MaxFailedStarts, 3)
	def(&cfg.BackoffMin, time.Second)
	def(&cfg.BackoffMax, 30*time.Second)
	def(&cfg.StopGrace, 5*time.Second)
	def(&cfg.NotifySocket, os.Getenv("NOTIFY_SOCKET"))
	def(&cfg.WatchdogInterval, 10*time.Second)
	if u, err := strconv.ParseInt(os.Getenv("WATCHDOG_USEC"), 10, 64); err == nil && u > 0 && cfg.WatchdogInterval == 10*time.Second {
		cfg.WatchdogInterval = max(time.Duration(u/2)*time.Microsecond, 10*time.Millisecond)
	}
	if cfg.Stderr == nil {
		cfg.Stderr = os.Stderr
	}
	if err := os.MkdirAll(cfg.StateDir, 0700); err != nil {
		return fmt.Errorf("boot: mkdir state dir: %w", err)
	}
	if cfg.Ctx == nil {
		var stop context.CancelFunc
		cfg.Ctx, stop = signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
	}
	j := func(n string) string { return filepath.Join(cfg.BinDir, n) }
	corePath, lkgPath, coreSig, lkgSig, statusPath := j(coreExeName), j("trellisd.lkg"), j("trellisd.sig.json"), j("trellisd.lkg.sig.json"), filepath.Join(cfg.StateDir, "boot.status")
	var st Status
	if b, err := os.ReadFile(statusPath); err == nil {
		_ = json.Unmarshal(b, &st)
	}
	st.CoreVersion = readVersion(corePath, coreSig, st.CoreVersion)
	st.LKGVersion = readVersion(lkgPath, lkgSig, st.LKGVersion)
	backoff, fails, skipSwap := cfg.BackoffMin, st.FailedStarts, false
	wd := time.NewTicker(cfg.WatchdogInterval)
	defer wd.Stop()
	for cfg.Ctx.Err() == nil {
		if !skipSwap {
			if ver, ok, err := maybeSwapNext(cfg, j); err != nil {
				fmt.Fprintf(cfg.Stderr, "boot: staged swap rejected: %v\n", err)
			} else if ok {
				def(&st.CoreVersion, readVersion(lkgPath, lkgSig, ""))
				st.LKGVersion, st.CoreVersion, st.FailedStarts, fails, backoff = st.CoreVersion, ver, 0, 0, cfg.BackoffMin
				_ = writeStatus(statusPath, st)
			}
		}
		skipSwap = false
		healthy, cancelled, err := false, false, error(nil)
		if _, err = os.Stat(corePath); err != nil && !exists(lkgPath) {
			return fmt.Errorf("boot: core binary %q: %w", corePath, err)
		} else if err != nil {
			fails = cfg.MaxFailedStarts - 1 // core missing (e.g. failed Windows swap): restore the LKG now
		} else {
			healthy, cancelled, err = runCoreAttempt(cfg, corePath, statusPath, &st, wd.C)
		}
		if cancelled {
			break
		}
		if err != nil {
			fmt.Fprintf(cfg.Stderr, "boot: core start error: %v\n", err)
		}
		if healthy {
			st.FailedStarts, fails, backoff = 0, 0, cfg.BackoffMin
		} else if fails++; fails < cfg.MaxFailedStarts {
			st.FailedStarts = fails
		} else if !exists(lkgPath) {
			fails, st.FailedStarts = 0, 0
		} else if err := restoreCore(corePath, lkgPath); err != nil {
			st.FailedStarts = fails
			fmt.Fprintf(cfg.Stderr, "boot: LKG restore failed: %v\n", err)
		} else {
			replaceSig(lkgSig, coreSig)
			st.CoreVersion = readVersion(corePath, coreSig, st.LKGVersion)
			st.FailedStarts, st.LastRestore = fails, time.Now().UTC().Format(time.RFC3339Nano)
			_ = writeStatus(statusPath, st)
			fails, backoff, skipSwap = 0, cfg.BackoffMin, true
			continue
		}
		_ = writeStatus(statusPath, st)
		for t, wait := time.NewTimer(backoff), true; wait; {
			select {
			case <-cfg.Ctx.Done():
				t.Stop()
				wait = false
			case <-wd.C:
				_ = sdNotify(cfg.NotifySocket, "WATCHDOG=1")
			case <-t.C:
				wait = false
			}
		}
		backoff = min(backoff*2, cfg.BackoffMax)
	}
	_ = sdNotify(cfg.NotifySocket, "STOPPING=1")
	return nil
}
func maybeSwapNext(cfg Config, j func(string) string) (string, bool, error) {
	nextPath, nextSig, coreSig := j("trellisd.next"), j("trellisd.next.sig.json"), j("trellisd.sig.json")
	nextBytes, err := os.ReadFile(nextPath)
	if os.IsNotExist(err) {
		return "", false, nil
	} else if err != nil {
		return "", false, err
	}
	sigJSON, err := os.ReadFile(nextSig)
	if err != nil {
		return "", false, err
	}
	ids := make([]string, 0, len(cfg.OwnerKeys))
	for k := range cfg.OwnerKeys {
		ids = append(ids, k)
	}
	meta, err := envelope.VerifyArtifact(sigJSON, nextBytes, envelope.ArtifactTrust{Keys: cfg.OwnerKeys, AllowedSigners: map[string][]string{"core": ids}}, time.Now())
	if err != nil {
		return "", false, err
	}
	if err := swapCore(j(coreExeName), nextPath, j("trellisd.lkg"), nextBytes); err != nil {
		return "", false, err
	}
	replaceSig(coreSig, j("trellisd.lkg.sig.json"))
	if writeAtomic(coreSig, sigJSON, 0600) == nil {
		_ = os.Remove(nextSig)
	}
	return meta.Version, true, nil
}
func runCoreAttempt(cfg Config, corePath, statusPath string, st *Status, wdCh <-chan time.Time) (bool, bool, error) {
	pr, pw, err := os.Pipe()
	if err != nil {
		return false, false, err
	}
	cmd := exec.Command(corePath, append([]string{"serve"}, cfg.CoreArgs...)...)
	cmd.Stdout, cmd.Stderr = pw, cfg.Stderr
	prepareCoreCmd(cmd)
	if err := cmd.Start(); err != nil {
		_ = pr.Close()
		_ = pw.Close()
		return false, false, err
	}
	_ = pw.Close()
	lineCh, waitCh, done := make(chan string, 16), make(chan error, 1), make(chan struct{})
	defer close(done)
	go func() {
		for sc := bufio.NewScanner(pr); sc.Scan(); {
			select { // after the attempt ends nobody reads lineCh: keep draining the pipe, drop lines
			case lineCh <- sc.Text():
			case <-done:
			}
		}
		_ = pr.Close()
		close(lineCh)
	}()
	go func() { waitCh <- cmd.Wait() }()
	start, ready, timer := time.Now(), false, time.NewTimer(cfg.ReadyTimeout)
	defer timer.Stop()
	timerC := timer.C
	stop := func() {
		signalTerm(cmd)
		select {
		case <-waitCh:
		case <-time.After(cfg.StopGrace):
			if cmd.Process != nil {
				_ = cmd.Process.Kill()
			}
			<-waitCh
		}
	}
	for {
		select {
		case <-cfg.Ctx.Done():
			stop()
			return false, true, nil
		case <-wdCh:
			_ = sdNotify(cfg.NotifySocket, "WATCHDOG=1")
		case line, ok := <-lineCh:
			if !ok {
				lineCh = nil
			} else if s := strings.TrimSpace(line); (s == "READY" || s == "READY=1") && !ready {
				ready = true
				_ = sdNotify(cfg.NotifySocket, "READY=1")
				_ = writeStatus(statusPath, *st)
			} else if s == "WATCHDOG=1" || s == "PING" {
				_ = sdNotify(cfg.NotifySocket, "WATCHDOG=1")
			}
		case <-timerC:
			timerC = nil
			if !ready {
				stop()
				return false, false, errors.New("readiness timeout")
			}
			if st.FailedStarts != 0 {
				st.FailedStarts = 0
				_ = writeStatus(statusPath, *st)
			}
		case err := <-waitCh:
			return ready && time.Since(start) >= cfg.ReadyTimeout, false, err
		}
	}
}
func readVersion(binPath, sigPath, fallback string) string {
	var m envelope.ArtifactSig
	if b, err := os.ReadFile(sigPath); err == nil && json.Unmarshal(b, &m) == nil && m.Version != "" {
		return m.Version
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if out, err := exec.CommandContext(ctx, binPath, "version").Output(); err == nil {
		if f := strings.Fields(string(out)); len(f) >= 2 && f[0] == "trellisd" {
			return f[1]
		}
	}
	return fallback
}
func writeStatus(path string, st Status) error {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return writeAtomic(path, append(b, '\n'), 0600)
}
func writeAtomic(path string, data []byte, mode os.FileMode) error {
	if err := os.WriteFile(path+".tmp", data, mode); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}
func exists(p string) bool { _, err := os.Stat(p); return err == nil }
func replaceSig(src, dst string) {
	if os.Rename(src, dst) != nil {
		_ = os.Remove(dst)
	}
}
