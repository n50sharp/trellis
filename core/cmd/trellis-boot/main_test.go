// Implements tests for trellis-boot CLI (docs/spec/03-architecture.md section 5.1 K0, docs/spec/05-design.md section 6.3 and 9).
package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/boot"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/version"
)

var testCores struct {
	dir  string
	okV1 string
	okV2 string
}

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "trellis-boot-cli-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "mkdtemp: %v\n", err)
		os.Exit(1)
	}
	testCores.dir = dir

	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	build := func(name, ver string) string {
		out := filepath.Join(dir, name+ext)
		ldflags := fmt.Sprintf("-X main.defaultMode=ok -X main.versionStr=%s", ver)
		cmd := exec.Command("go", "build", "-ldflags", ldflags, "-o", out, "../../internal/boot/testdata/fakecore")
		if b, err := cmd.CombinedOutput(); err != nil {
			fmt.Fprintf(os.Stderr, "build %s: %v\n%s\n", name, err, string(b))
			os.RemoveAll(dir)
			os.Exit(1)
		}
		return out
	}
	testCores.okV1 = build("fakecore-ok-v1", "0.1.0")
	testCores.okV2 = build("fakecore-ok-v2", "0.2.0")

	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

func TestRun(t *testing.T) {
	wantVersion := fmt.Sprintf("trellis-boot %s (%s) %s/%s\n", version.Version, version.Commit, runtime.GOOS, runtime.GOARCH)
	badJSON := filepath.Join(t.TempDir(), "bad.json")
	if err := os.WriteFile(badJSON, []byte(fmt.Sprintf(`{"owner-release-2026":%q}`, base64.StdEncoding.EncodeToString([]byte("short")))), 0600); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name       string
		args       []string
		wantCode   int
		wantStdout string
		wantStderr string
	}{
		{
			name:       "version subcommand",
			args:       []string{"version"},
			wantCode:   0,
			wantStdout: wantVersion,
		},
		{
			name:       "no arguments prints usage to stderr and exits 2",
			args:       nil,
			wantCode:   2,
			wantStderr: "usage: trellis-boot",
		},
		{
			name:       "unknown command prints usage to stderr and exits 2",
			args:       []string{"bogus"},
			wantCode:   2,
			wantStderr: "usage: trellis-boot",
		},
		{
			name:       "extra arguments to version rejected with exit 2",
			args:       []string{"version", "extra"},
			wantCode:   2,
			wantStderr: "usage: trellis-boot",
		},
		{
			name:       "run missing core binary exits 1",
			args:       []string{"run", "--bin-dir", t.TempDir()},
			wantCode:   1,
			wantStderr: "trellis-boot:",
		},
		{
			name:       "run unknown flag exits 2",
			args:       []string{"run", "--unknown-flag"},
			wantCode:   2,
			wantStderr: "flag provided but not defined",
		},
		{
			name:       "run missing owner keys file exits 1",
			args:       []string{"run", "--mode", "system", "--bin-dir", t.TempDir(), "--owner-keys", filepath.Join(t.TempDir(), "missing.json")},
			wantCode:   1,
			wantStderr: "read owner keys",
		},
		{
			name:       "run invalid owner key length exits 1",
			args:       []string{"run", "--bin-dir", t.TempDir(), "--owner-keys", badJSON},
			wantCode:   1,
			wantStderr: "invalid ed25519 public key",
		},
		{
			name:       "run invalid inline JSON owner key exits 1",
			args:       []string{"run", "--bin-dir", t.TempDir(), "--owner-keys", `{bad json`},
			wantCode:   1,
			wantStderr: "parse owner keys JSON",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(tc.args, &stdout, &stderr)
			if code != tc.wantCode {
				t.Fatalf("run(%v) code = %d, want %d (stdout=%q, stderr=%q)", tc.args, code, tc.wantCode, stdout.String(), stderr.String())
			}
			if stdout.String() != tc.wantStdout {
				t.Errorf("run(%v) stdout = %q, want %q", tc.args, stdout.String(), tc.wantStdout)
			}
			if tc.wantStderr == "" && stderr.Len() != 0 {
				t.Errorf("run(%v) unexpected stderr = %q", tc.args, stderr.String())
			}
			if tc.wantStderr != "" && !strings.Contains(stderr.String(), tc.wantStderr) {
				t.Errorf("run(%v) stderr = %q, want substring %q", tc.args, stderr.String(), tc.wantStderr)
			}
		})
	}
}

func TestRunCLIStagedSwap(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	_, wrongPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey wrong: %v", err)
	}
	pubB64 := base64.StdEncoding.EncodeToString(pub)

	coreName := "trellisd"
	if runtime.GOOS == "windows" {
		coreName = "trellisd.exe"
	}

	setupBinDir := func(t *testing.T, signer ed25519.PrivateKey) string {
		t.Helper()
		dir := t.TempDir()
		v1, err := os.ReadFile(testCores.okV1)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, coreName), v1, 0755); err != nil {
			t.Fatal(err)
		}
		v2, err := os.ReadFile(testCores.okV2)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "trellisd.next"), v2, 0755); err != nil {
			t.Fatal(err)
		}
		sig, err := envelope.SignArtifact(envelope.ArtifactSig{
			V:       envelope.CurrentVersion,
			Kind:    "core",
			Name:    "trellisd",
			Version: "0.2.0",
			Expires: time.Now().Add(time.Hour).UTC().Format(time.RFC3339),
		}, v2, "owner-release-2026", signer)
		if err != nil {
			t.Fatal(err)
		}
		sigJSON, err := json.Marshal(sig)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "trellisd.next.sig.json"), sigJSON, 0600); err != nil {
			t.Fatal(err)
		}
		return dir
	}

	waitStatus := func(t *testing.T, stateDir string, wantCore string) boot.Status {
		t.Helper()
		deadline := time.Now().Add(1800 * time.Millisecond)
		for {
			b, err := os.ReadFile(filepath.Join(stateDir, "boot.status"))
			if err == nil {
				var st boot.Status
				if json.Unmarshal(b, &st) == nil && st.CoreVersion == wantCore {
					return st
				}
			}
			if time.Now().After(deadline) {
				t.Fatalf("timed out waiting for boot.status core_version=%q (last read err=%v)", wantCore, err)
			}
			time.Sleep(15 * time.Millisecond)
		}
	}

	t.Run("flag JSON file swaps signed next", func(t *testing.T) {
		dir := setupBinDir(t, priv)
		keyFile := filepath.Join(t.TempDir(), "keys.json")
		if err := os.WriteFile(keyFile, []byte(fmt.Sprintf(`{"owner-release-2026":%q}`, pubB64)), 0600); err != nil {
			t.Fatal(err)
		}
		runSwapCase(t, dir, []string{"run", "--bin-dir", dir, "--state-dir", dir, "--owner-keys", keyFile}, waitStatus)
	})

	t.Run("flag wrapped keys JSON swaps signed next", func(t *testing.T) {
		dir := setupBinDir(t, priv)
		keyFile := filepath.Join(t.TempDir(), "trust.json")
		if err := os.WriteFile(keyFile, []byte(fmt.Sprintf(`{"keys":{"owner-release-2026":%q}}`, pubB64)), 0600); err != nil {
			t.Fatal(err)
		}
		runSwapCase(t, dir, []string{"run", "--bin-dir", dir, "--state-dir", dir, "--owner-keys", keyFile}, waitStatus)
	})

	t.Run("flag inline JSON swaps signed next", func(t *testing.T) {
		dir := setupBinDir(t, priv)
		runSwapCase(t, dir, []string{"run", "--bin-dir", dir, "--state-dir", dir, "--owner-keys", fmt.Sprintf(`{"owner-release-2026":%q}`, pubB64)}, waitStatus)
	})

	t.Run("system owner-keys.json config path swaps signed next", func(t *testing.T) {
		dir := setupBinDir(t, priv)
		sysFile := filepath.Join(t.TempDir(), "owner-keys.json")
		if err := os.WriteFile(sysFile, []byte(fmt.Sprintf(`{"owner-release-2026":%q}`, pubB64)), 0600); err != nil {
			t.Fatal(err)
		}
		prev := systemOwnerKeysPath
		systemOwnerKeysPath = sysFile
		t.Cleanup(func() { systemOwnerKeysPath = prev })
		runSwapCase(t, dir, []string{"run", "--bin-dir", dir, "--state-dir", dir}, waitStatus)
	})

	t.Run("writable bin-dir, state-dir, and env owner keys are ignored", func(t *testing.T) {
		dir := setupBinDir(t, priv)
		stateDir := t.TempDir()
		rogue := fmt.Sprintf(`{"owner-release-2026":%q}`, pubB64)
		if err := os.WriteFile(filepath.Join(dir, "owner-keys.json"), []byte(rogue), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(stateDir, "owner-keys.json"), []byte(rogue), 0600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("TRELLIS_OWNER_KEYS", fmt.Sprintf(`{"owner-release-2026":%q}`, pubB64))
		prevSys := systemOwnerKeysPath
		systemOwnerKeysPath = filepath.Join(t.TempDir(), "nonexistent.json")
		t.Cleanup(func() { systemOwnerKeysPath = prevSys })

		logPath := filepath.Join(dir, "core.log")
		t.Setenv("FAKECORE_LOG", logPath)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		var stdout, stderr bytes.Buffer
		codeCh := make(chan int, 1)
		go func() {
			codeCh <- runContext(ctx, []string{"run", "--bin-dir", dir, "--state-dir", stateDir}, &stdout, &stderr)
		}()

		st := waitStatus(t, stateDir, "0.1.0")
		if st.LKGVersion != "" {
			t.Errorf("lkg_version = %q, want empty when only writable dir/env keys exist", st.LKGVersion)
		}
		cancel()
		if code := <-codeCh; code != 0 {
			t.Fatalf("runContext exit = %d, want 0 (stderr=%q)", code, stderr.String())
		}
		if !strings.Contains(stderr.String(), "staged swap rejected") {
			t.Errorf("stderr = %q, want staged swap rejected", stderr.String())
		}
	})

	t.Run("pinnedOwnerKeys ldflags fallback swaps signed next", func(t *testing.T) {
		dir := setupBinDir(t, priv)
		prev := pinnedOwnerKeys
		pinnedOwnerKeys = fmt.Sprintf(`{"owner-release-2026":%q}`, pubB64)
		t.Cleanup(func() { pinnedOwnerKeys = prev })
		runSwapCase(t, dir, []string{"run", "--bin-dir", dir, "--state-dir", dir}, waitStatus)
	})

	t.Run("wrong signer rejected by CLI", func(t *testing.T) {
		dir := setupBinDir(t, wrongPriv)
		logPath := filepath.Join(dir, "core.log")
		t.Setenv("FAKECORE_LOG", logPath)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		var stdout, stderr bytes.Buffer
		codeCh := make(chan int, 1)
		go func() {
			codeCh <- runContext(ctx, []string{"run", "--bin-dir", dir, "--state-dir", dir, "--owner-keys", fmt.Sprintf(`{"owner-release-2026":%q}`, pubB64)}, &stdout, &stderr)
		}()

		st := waitStatus(t, dir, "0.1.0")
		if st.LKGVersion != "" {
			t.Errorf("lkg_version = %q, want empty on rejected swap", st.LKGVersion)
		}
		cancel()
		if code := <-codeCh; code != 0 {
			t.Fatalf("runContext exit = %d, want 0 (stderr=%q)", code, stderr.String())
		}
		if !strings.Contains(stderr.String(), "staged swap rejected") {
			t.Errorf("stderr = %q, want staged swap rejected", stderr.String())
		}
	})
}

func runSwapCase(t *testing.T, dir string, args []string, waitStatus func(*testing.T, string, string) boot.Status) {
	t.Helper()
	logPath := filepath.Join(dir, "core.log")
	t.Setenv("FAKECORE_LOG", logPath)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var stdout, stderr bytes.Buffer
	codeCh := make(chan int, 1)
	go func() {
		codeCh <- runContext(ctx, args, &stdout, &stderr)
	}()

	deadline := time.Now().Add(1800 * time.Millisecond)
	for {
		if b, err := os.ReadFile(logPath); err == nil && strings.Contains(string(b), "0.2.0 ok serve") {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("timed out waiting for core.log 0.2.0 ok serve (stderr=%q)", stderr.String())
		}
		time.Sleep(15 * time.Millisecond)
	}
	st := waitStatus(t, dir, "0.2.0")
	if st.LKGVersion != "0.1.0" {
		t.Errorf("lkg_version = %q, want 0.1.0", st.LKGVersion)
	}
	cancel()
	if code := <-codeCh; code != 0 {
		t.Fatalf("runContext exit = %d, want 0 (stderr=%q)", code, stderr.String())
	}
}
