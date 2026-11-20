// Tests for package boot (docs/spec/03-architecture.md section 5.1 K0, ADR-006,
// docs/spec/05-design.md section 6.3 and 7.1).
package boot_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/boot"
	"trellis.dev/core/internal/envelope"
)

var testBins struct {
	dir            string
	okV1           string
	okV2           string
	exit1V2        string
	slowReadyV2    string
	exitAfterRdyV2 string
	crashOnceV1    string
}

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "trellis-boot-fakecore-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "mkdtemp: %v\n", err)
		os.Exit(1)
	}
	testBins.dir = dir

	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}

	build := func(name, mode, ver string) string {
		out := filepath.Join(dir, name+ext)
		ldflags := fmt.Sprintf("-X main.defaultMode=%s -X main.versionStr=%s", mode, ver)
		cmd := exec.Command("go", "build", "-ldflags", ldflags, "-o", out, "./testdata/fakecore")
		if b, err := cmd.CombinedOutput(); err != nil {
			fmt.Fprintf(os.Stderr, "build %s: %v\n%s\n", name, err, string(b))
			os.RemoveAll(dir)
			os.Exit(1)
		}
		return out
	}

	testBins.okV1 = build("fakecore-ok-v1", "ok", "0.1.0")
	testBins.okV2 = build("fakecore-ok-v2", "ok", "0.2.0")
	testBins.exit1V2 = build("fakecore-exit1-v2", "exit1", "0.2.0")
	testBins.slowReadyV2 = build("fakecore-slow-v2", "slow-ready", "0.2.0")
	testBins.exitAfterRdyV2 = build("fakecore-ear-v2", "exit-after-ready", "0.2.0")
	testBins.crashOnceV1 = build("fakecore-crash-v1", "crash-once", "0.1.0")

	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

func coreName() string {
	if runtime.GOOS == "windows" {
		return "trellisd.exe"
	}
	return "trellisd"
}

func copyFile(t *testing.T, src, dst string, mode os.FileMode) []byte {
	t.Helper()
	b, err := os.ReadFile(src)
	if err != nil {
		t.Fatalf("read %s: %v", src, err)
	}
	if err := os.WriteFile(dst, b, mode); err != nil {
		t.Fatalf("write %s: %v", dst, err)
	}
	return b
}

func signNext(t *testing.T, binDir, srcBin, version, kind, keyID string, priv ed25519.PrivateKey, expires time.Time) {
	t.Helper()
	nextPath := filepath.Join(binDir, "trellisd.next")
	b := copyFile(t, srcBin, nextPath, 0755)
	meta := envelope.ArtifactSig{
		V:       envelope.CurrentVersion,
		Kind:    kind,
		Name:    "trellisd",
		Version: version,
		Expires: expires.UTC().Format(time.RFC3339),
	}
	signed, err := envelope.SignArtifact(meta, b, keyID, priv)
	if err != nil {
		t.Fatalf("SignArtifact: %v", err)
	}
	sigBytes, err := json.MarshalIndent(signed, "", "  ")
	if err != nil {
		t.Fatalf("marshal sig: %v", err)
	}
	if err := os.WriteFile(filepath.Join(binDir, "trellisd.next.sig.json"), sigBytes, 0600); err != nil {
		t.Fatalf("write sig: %v", err)
	}
}

func mustKey(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	return pub, priv
}

func readLogLines(t *testing.T, logPath string) []string {
	t.Helper()
	b, err := os.ReadFile(logPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("read log %s: %v", logPath, err)
	}
	trimmed := strings.TrimSpace(string(b))
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "\n")
}

func waitCondition(t *testing.T, timeout time.Duration, desc string, fn func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if fn() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out after %s waiting for: %s", timeout, desc)
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func readBootStatus(t *testing.T, stateDir string) boot.Status {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(stateDir, "boot.status"))
	if err != nil {
		t.Fatalf("read boot.status: %v", err)
	}
	var st boot.Status
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatalf("unmarshal boot.status (%q): %v", string(b), err)
	}
	return st
}

func TestStagedSwapValidAndStatus(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "core.log")
	t.Setenv("FAKECORE_LOG", logPath)

	pub, priv := mustKey(t)
	copyFile(t, testBins.okV1, filepath.Join(dir, coreName()), 0755)
	signNext(t, dir, testBins.okV2, "0.2.0", "core", "owner-release-2026", priv, time.Now().Add(time.Hour))

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var stderr bytes.Buffer
	errCh := make(chan error, 1)
	go func() {
		errCh <- boot.Run(boot.Config{
			Ctx:             ctx,
			BinDir:          dir,
			StateDir:        dir,
			OwnerKeys:       map[string]ed25519.PublicKey{"owner-release-2026": pub},
			ReadyTimeout:    500 * time.Millisecond,
			MaxFailedStarts: 3,
			BackoffMin:      20 * time.Millisecond,
			BackoffMax:      80 * time.Millisecond,
			Stderr:          &stderr,
		})
	}()

	waitCondition(t, 1500*time.Millisecond, "v0.2.0 core started", func() bool {
		lines := readLogLines(t, logPath)
		return len(lines) >= 1 && strings.HasPrefix(lines[0], "0.2.0 ok serve")
	})

	cancel()
	if err := <-errCh; err != nil {
		t.Fatalf("boot.Run returned %v (stderr=%q)", err, stderr.String())
	}

	// Verify LKG was saved as v0.1.0 and core is v0.2.0.
	lkgBytes, err := os.ReadFile(filepath.Join(dir, "trellisd.lkg"))
	if err != nil {
		t.Fatalf("read trellisd.lkg: %v", err)
	}
	v1Bytes, _ := os.ReadFile(testBins.okV1)
	if !bytes.Equal(lkgBytes, v1Bytes) {
		t.Fatalf("trellisd.lkg does not match original v0.1.0 binary")
	}
	if _, err := os.Stat(filepath.Join(dir, "trellisd.next")); !os.IsNotExist(err) {
		t.Fatalf("trellisd.next should be removed after swap, stat err=%v", err)
	}

	st := readBootStatus(t, dir)
	if st.CoreVersion != "0.2.0" || st.LKGVersion != "0.1.0" || st.FailedStarts != 0 || st.LastRestore != "" {
		t.Fatalf("unexpected boot.status: %+v", st)
	}
}

func TestStagedSwapSignatureRejection(t *testing.T) {
	pub, priv := mustKey(t)
	_, wrongPriv := mustKey(t)

	tests := []struct {
		name  string
		setup func(t *testing.T, dir string)
	}{
		{
			name: "wrong signer key",
			setup: func(t *testing.T, dir string) {
				signNext(t, dir, testBins.okV2, "0.2.0", "core", "owner-release-2026", wrongPriv, time.Now().Add(time.Hour))
			},
		},
		{
			name: "tampered next binary",
			setup: func(t *testing.T, dir string) {
				signNext(t, dir, testBins.okV2, "0.2.0", "core", "owner-release-2026", priv, time.Now().Add(time.Hour))
				f, err := os.OpenFile(filepath.Join(dir, "trellisd.next"), os.O_WRONLY|os.O_APPEND, 0755)
				if err != nil {
					t.Fatal(err)
				}
				_, _ = f.Write([]byte("tamper"))
				_ = f.Close()
			},
		},
		{
			name: "expired signature",
			setup: func(t *testing.T, dir string) {
				signNext(t, dir, testBins.okV2, "0.2.0", "core", "owner-release-2026", priv, time.Now().Add(-time.Hour))
			},
		},
		{
			name: "wrong artifact kind",
			setup: func(t *testing.T, dir string) {
				signNext(t, dir, testBins.okV2, "0.2.0", "aux", "owner-release-2026", priv, time.Now().Add(time.Hour))
			},
		},
		{
			name: "missing sig file",
			setup: func(t *testing.T, dir string) {
				copyFile(t, testBins.okV2, filepath.Join(dir, "trellisd.next"), 0755)
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			logPath := filepath.Join(dir, "core.log")
			t.Setenv("FAKECORE_LOG", logPath)

			copyFile(t, testBins.okV1, filepath.Join(dir, coreName()), 0755)
			tc.setup(t, dir)

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()

			errCh := make(chan error, 1)
			go func() {
				errCh <- boot.Run(boot.Config{
					Ctx:             ctx,
					BinDir:          dir,
					StateDir:        dir,
					OwnerKeys:       map[string]ed25519.PublicKey{"owner-release-2026": pub},
					ReadyTimeout:    400 * time.Millisecond,
					MaxFailedStarts: 3,
					BackoffMin:      20 * time.Millisecond,
					BackoffMax:      80 * time.Millisecond,
					Stderr:          io.Discard,
				})
			}()

			waitCondition(t, 1500*time.Millisecond, "original v0.1.0 started", func() bool {
				lines := readLogLines(t, logPath)
				return len(lines) >= 1 && strings.HasPrefix(lines[0], "0.1.0 ok")
			})

			cancel()
			if err := <-errCh; err != nil {
				t.Fatalf("boot.Run returned %v", err)
			}

			if _, err := os.Stat(filepath.Join(dir, "trellisd.lkg")); !os.IsNotExist(err) {
				t.Fatalf("trellisd.lkg should not exist when swap was rejected")
			}
		})
	}
}

func TestRestoreLKGAfterThreeFailedStarts(t *testing.T) {
	tests := []struct {
		name    string
		badBin  string
		badMode string
		timeout time.Duration
	}{
		{name: "exit1", badBin: testBins.exit1V2, badMode: "exit1", timeout: 400 * time.Millisecond},
		{name: "slow-ready", badBin: testBins.slowReadyV2, badMode: "slow-ready", timeout: 150 * time.Millisecond},
		{name: "exit-after-ready", badBin: testBins.exitAfterRdyV2, badMode: "exit-after-ready", timeout: 250 * time.Millisecond},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			logPath := filepath.Join(dir, "core.log")
			t.Setenv("FAKECORE_LOG", logPath)

			pub, priv := mustKey(t)
			copyFile(t, testBins.okV1, filepath.Join(dir, coreName()), 0755)
			signNext(t, dir, tc.badBin, "0.2.0", "core", "owner-release-2026", priv, time.Now().Add(time.Hour))

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()

			var stderr bytes.Buffer
			errCh := make(chan error, 1)
			go func() {
				errCh <- boot.Run(boot.Config{
					Ctx:             ctx,
					BinDir:          dir,
					StateDir:        dir,
					OwnerKeys:       map[string]ed25519.PublicKey{"owner-release-2026": pub},
					ReadyTimeout:    tc.timeout,
					MaxFailedStarts: 3,
					BackoffMin:      15 * time.Millisecond,
					BackoffMax:      40 * time.Millisecond,
					Stderr:          &stderr,
				})
			}()

			// Expect 3 bad starts followed by restored v0.1.0 ok start.
			waitCondition(t, 2*time.Second, "3 failed starts then restored v0.1.0", func() bool {
				lines := readLogLines(t, logPath)
				return len(lines) >= 4 && strings.HasPrefix(lines[3], "0.1.0 ok")
			})

			cancel()
			if err := <-errCh; err != nil {
				t.Fatalf("boot.Run returned %v (stderr=%q)", err, stderr.String())
			}

			lines := readLogLines(t, logPath)
			for i := 0; i < 3; i++ {
				if !strings.HasPrefix(lines[i], "0.2.0 "+tc.badMode) {
					t.Fatalf("attempt %d = %q, want prefix 0.2.0 %s", i+1, lines[i], tc.badMode)
				}
			}

			st := readBootStatus(t, dir)
			if st.FailedStarts != 3 {
				t.Errorf("failed_starts = %d, want 3", st.FailedStarts)
			}
			if st.CoreVersion != "0.1.0" {
				t.Errorf("core_version = %q, want 0.1.0", st.CoreVersion)
			}
			if st.LKGVersion != "0.1.0" {
				t.Errorf("lkg_version = %q, want 0.1.0", st.LKGVersion)
			}
			if st.LastRestore == "" {
				t.Errorf("last_restore is empty, want RFC3339 timestamp")
			} else if _, err := time.Parse(time.RFC3339Nano, st.LastRestore); err != nil {
				t.Errorf("last_restore %q is not valid RFC3339Nano: %v", st.LastRestore, err)
			}
		})
	}
}

func TestRestartHealthyCrashWithBackoff(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "core.log")
	onceFile := filepath.Join(dir, "crashed.once")
	t.Setenv("FAKECORE_LOG", logPath)
	t.Setenv("FAKECORE_ONCE_FILE", onceFile)
	t.Setenv("FAKECORE_CRASH_DELAY_MS", "140")

	copyFile(t, testBins.crashOnceV1, filepath.Join(dir, coreName()), 0755)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		errCh <- boot.Run(boot.Config{
			Ctx:             ctx,
			BinDir:          dir,
			StateDir:        dir,
			ReadyTimeout:    80 * time.Millisecond, // core runs 140ms > 80ms -> healthy crash, not failed start
			MaxFailedStarts: 3,
			BackoffMin:      20 * time.Millisecond,
			BackoffMax:      80 * time.Millisecond,
			Stderr:          io.Discard,
		})
	}()

	waitCondition(t, 1500*time.Millisecond, "core restarted after healthy crash", func() bool {
		lines := readLogLines(t, logPath)
		return len(lines) >= 2
	})

	cancel()
	if err := <-errCh; err != nil {
		t.Fatalf("boot.Run returned %v", err)
	}

	st := readBootStatus(t, dir)
	if st.FailedStarts != 0 {
		t.Errorf("failed_starts = %d, want 0 after healthy crash recovery", st.FailedStarts)
	}
	if st.LastRestore != "" {
		t.Errorf("unexpected last_restore = %q", st.LastRestore)
	}
}

func TestPersistedFailedStartsAcrossShimRestart(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "core.log")
	t.Setenv("FAKECORE_LOG", logPath)

	pub, priv := mustKey(t)
	copyFile(t, testBins.okV1, filepath.Join(dir, coreName()), 0755)
	signNext(t, dir, testBins.exit1V2, "0.2.0", "core", "owner-release-2026", priv, time.Now().Add(time.Hour))

	runOnce := func(ctx context.Context) <-chan error {
		errCh := make(chan error, 1)
		go func() {
			errCh <- boot.Run(boot.Config{
				Ctx:             ctx,
				BinDir:          dir,
				StateDir:        dir,
				OwnerKeys:       map[string]ed25519.PublicKey{"owner-release-2026": pub},
				ReadyTimeout:    250 * time.Millisecond,
				MaxFailedStarts: 3,
				BackoffMin:      25 * time.Millisecond,
				BackoffMax:      50 * time.Millisecond,
				Stderr:          io.Discard,
			})
		}()
		return errCh
	}

	// First shim run fails twice, then is stopped before attempt 3.
	ctx1, cancel1 := context.WithCancel(context.Background())
	errCh1 := runOnce(ctx1)
	waitCondition(t, 1500*time.Millisecond, "2 failed starts persisted", func() bool {
		b, err := os.ReadFile(filepath.Join(dir, "boot.status"))
		if err != nil {
			return false
		}
		var st boot.Status
		return json.Unmarshal(b, &st) == nil && st.FailedStarts == 2
	})
	cancel1()
	if err := <-errCh1; err != nil {
		t.Fatalf("first boot.Run: %v", err)
	}

	// Second shim run starts fresh in memory; it must reload failed_starts=2
	// so 1 more failure triggers LKG restore.
	ctx2, cancel2 := context.WithCancel(context.Background())
	defer cancel2()
	errCh2 := runOnce(ctx2)
	waitCondition(t, 1500*time.Millisecond, "1 more failure restores v0.1.0", func() bool {
		lines := readLogLines(t, logPath)
		return len(lines) >= 4 && strings.HasPrefix(lines[3], "0.1.0 ok")
	})
	cancel2()
	if err := <-errCh2; err != nil {
		t.Fatalf("second boot.Run: %v", err)
	}

	lines := readLogLines(t, logPath)
	badCount := 0
	for _, l := range lines {
		if strings.HasPrefix(l, "0.2.0 exit1") {
			badCount++
		}
	}
	if badCount != 3 {
		t.Fatalf("got %d bad starts across restart, want 3 (lines=%v)", badCount, lines)
	}
	st := readBootStatus(t, dir)
	if st.CoreVersion != "0.1.0" || st.LastRestore == "" {
		t.Fatalf("unexpected boot.status after restart restore: %+v", st)
	}
}

func TestGracefulStopUsesSignal(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "core.log")
	stopLogPath := filepath.Join(dir, "stop.log")
	t.Setenv("FAKECORE_LOG", logPath)
	t.Setenv("FAKECORE_STOP_LOG", stopLogPath)
	copyFile(t, testBins.okV1, filepath.Join(dir, coreName()), 0755)

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() {
		errCh <- boot.Run(boot.Config{
			Ctx:          ctx,
			BinDir:       dir,
			StateDir:     dir,
			ReadyTimeout: 500 * time.Millisecond,
			StopGrace:    1500 * time.Millisecond,
			Stderr:       io.Discard,
		})
	}()

	waitCondition(t, 1500*time.Millisecond, "core started", func() bool {
		lines := readLogLines(t, logPath)
		return len(lines) >= 1 && strings.HasPrefix(lines[0], "0.1.0 ok serve")
	})

	stopStart := time.Now()
	cancel()
	if err := <-errCh; err != nil {
		t.Fatalf("boot.Run: %v", err)
	}
	if elapsed := time.Since(stopStart); elapsed >= 1200*time.Millisecond {
		t.Fatalf("graceful stop took %s (likely hit kill timeout instead of signal)", elapsed)
	}
	stopLines := readLogLines(t, stopLogPath)
	if len(stopLines) != 1 || stopLines[0] != "0.1.0 stopped" {
		t.Fatalf("expected core to log signal stop, got %v", stopLines)
	}
}

// A missing core binary with trellisd.lkg present must restore the LKG and start it,
// not exit (review c3: a failed Windows swap could leave no trellisd.exe).
func TestMissingCoreRestoresLKG(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "core.log")
	t.Setenv("FAKECORE_LOG", logPath)
	copyFile(t, testBins.okV1, filepath.Join(dir, "trellisd.lkg"), 0755)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	errCh := make(chan error, 1)
	go func() {
		errCh <- boot.Run(boot.Config{
			Ctx: ctx, BinDir: dir, StateDir: dir,
			ReadyTimeout: 250 * time.Millisecond, MaxFailedStarts: 3,
			BackoffMin: 25 * time.Millisecond, BackoffMax: 50 * time.Millisecond,
			Stderr: io.Discard,
		})
	}()
	waitCondition(t, 2*time.Second, "LKG v0.1.0 started", func() bool {
		lines := readLogLines(t, logPath)
		return len(lines) >= 1 && strings.HasPrefix(lines[0], "0.1.0 ok")
	})
	cancel()
	if err := <-errCh; err != nil {
		t.Fatalf("boot.Run: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, coreName())); err != nil {
		t.Fatalf("core not restored: %v", err)
	}
	if st := readBootStatus(t, dir); st.LastRestore == "" {
		t.Fatalf("last_restore not recorded: %+v", st)
	}
}
