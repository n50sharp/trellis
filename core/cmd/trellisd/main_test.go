// Implements tests for trellisd CLI (docs/spec/03-architecture.md section 4.1, docs/spec/05-design.md section 2, 9).
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/version"
)

func TestRun(t *testing.T) {
	wantVersion := fmt.Sprintf("trellisd %s (%s) %s/%s\n", version.Version, version.Commit, runtime.GOOS, runtime.GOARCH)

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
			wantStderr: "usage: trellisd",
		},
		{
			name:       "unknown command prints usage to stderr and exits 2",
			args:       []string{"unknown"},
			wantCode:   2,
			wantStderr: "usage: trellisd",
		},
		{
			name:       "extra arguments to version rejected with exit 2",
			args:       []string{"version", "extra"},
			wantCode:   2,
			wantStderr: "usage: trellisd",
		},
		{
			name:       "serve missing required flags exits 2",
			args:       []string{"serve"},
			wantCode:   2,
			wantStderr: "serve",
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

func TestServeSubcommand(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("unix socket test runs on linux")
	}

	dir := t.TempDir()
	ledgerPath := filepath.Join(dir, "ledger.db")
	sockPath := filepath.Join(dir, "core.sock")
	policyDir := filepath.Join("..", "..", "..", "policy")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var stdout, stderr bytes.Buffer
	codeCh := make(chan int, 1)
	go func() {
		codeCh <- runContext(ctx, []string{
			"serve",
			"--ledger", ledgerPath,
			"--socket", sockPath,
			"--policy", policyDir,
		}, &stdout, &stderr)
	}()

	// Wait for socket to appear (max 1.5s).
	deadline := time.Now().Add(1500 * time.Millisecond)
	for {
		if _, err := os.Stat(sockPath); err == nil {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("socket %s did not appear (stderr=%q)", sockPath, stderr.String())
		}
		time.Sleep(10 * time.Millisecond)
	}

	conn, err := net.Dial("unix", sockPath)
	if err != nil {
		cancel()
		t.Fatalf("net.Dial(%s): %v", sockPath, err)
	}
	defer conn.Close()

	req := `{"jsonrpc":"2.0","id":1,"method":"core.hello","params":{"client_version":"0.1.0","api":["core.v1"]}}` + "\n"
	if _, err := conn.Write([]byte(req)); err != nil {
		t.Fatalf("conn.Write: %v", err)
	}
	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil {
		t.Fatalf("ReadBytes: %v", err)
	}
	var resp struct {
		Result struct {
			CoreVersion string   `json:"core_version"`
			APIVersions []string `json:"api_versions"`
		} `json:"result"`
		Error any `json:"error"`
	}
	if err := json.Unmarshal(line, &resp); err != nil {
		t.Fatalf("Unmarshal(%q): %v", string(line), err)
	}
	if resp.Error != nil {
		t.Fatalf("unexpected rpc error: %v", resp.Error)
	}
	if len(resp.Result.APIVersions) != 1 || resp.Result.APIVersions[0] != "core.v1" {
		t.Fatalf("unexpected api_versions: %v", resp.Result.APIVersions)
	}

	_ = conn.Close()
	cancel()

	select {
	case code := <-codeCh:
		if code != 0 {
			t.Fatalf("trellisd serve exited with code %d (stderr=%q)", code, stderr.String())
		}
		if stdout.String() != "READY\n" {
			t.Fatalf("stdout = %q, want the trellis-boot readiness line \"READY\\n\"", stdout.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("trellisd serve did not exit within 2s after context cancel")
	}
}

func TestServePrincipal(t *testing.T) {
	resolve := servePrincipal(1000)
	if p, err := resolve(api.Peer{UID: 1000, PID: 42}); err != nil || p != "aux" {
		t.Fatalf("same uid: got (%q, %v), want (aux, nil)", p, err)
	}
	if p, err := resolve(api.Peer{UID: 0, PID: 1}); err == nil {
		t.Fatalf("root on the aux socket: got %q, want error", p)
	}
	if p, err := resolve(api.Peer{UID: 1001, PID: 7}); err == nil {
		t.Fatalf("other uid: got %q, want error", p)
	}
	// Windows peers carry no uid (-1); the pipe DACL already limits who can connect.
	if p, err := resolve(api.Peer{UID: -1, PID: 9, SID: "S-1-5-21-1"}); err != nil || p != "aux" {
		t.Fatalf("windows peer: got (%q, %v), want (aux, nil)", p, err)
	}
}

func TestServeRejectsBothEndpoints(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := run([]string{"serve", "--ledger", "l.db", "--policy", "p", "--socket", "a.sock", "--pipe", "b"}, &stdout, &stderr)
	if code != 2 {
		t.Fatalf("code = %d, want 2 (stderr=%q)", code, stderr.String())
	}
}

func TestCtlAgentRefusesNonAdmin(t *testing.T) {
	t.Run("hooked non-admin", func(t *testing.T) {
		orig := currentIsAdmin
		currentIsAdmin = func() bool { return false }
		t.Cleanup(func() { currentIsAdmin = orig })

		for _, args := range [][]string{
			{"ctl", "agent", "list"},
			{"ctl", "agent", "create", "coder"},
			{"ctl", "agent", "remove", "coder"},
			{"ctl", "status"},
			{"ctl", "rollback"},
			{"ctl", "quarantine", "b"},
			{"ctl", "stop"},
			{"ctl", "flight-recorder"},
		} {
			var stdout, stderr bytes.Buffer
			code := run(args, &stdout, &stderr)
			if code == 0 {
				t.Fatalf("run(%v) code = 0 as non-admin, want non-zero", args)
			}
			if !strings.Contains(stderr.String(), "E_FORBIDDEN") {
				t.Errorf("run(%v) stderr = %q, want E_FORBIDDEN", args, stderr.String())
			}
			if !strings.Contains(stderr.String(), "root") && !strings.Contains(stderr.String(), "Administrator") {
				t.Errorf("run(%v) stderr = %q, want root/Administrator refusal", args, stderr.String())
			}
		}
	})

	t.Run("real OS check", func(t *testing.T) {
		if isAdmin() {
			t.Skip("already running as admin/root")
		}
		for _, args := range [][]string{
			{"ctl", "agent", "list"},
			{"ctl", "agent", "create", "coder"},
			{"ctl", "agent", "remove", "coder"},
			{"ctl", "status"},
			{"ctl", "rollback"},
			{"ctl", "quarantine", "b"},
			{"ctl", "stop"},
			{"ctl", "flight-recorder"},
		} {
			var stdout, stderr bytes.Buffer
			code := run(args, &stdout, &stderr)
			if code == 0 {
				t.Fatalf("run(%v) code = 0 as non-admin, want non-zero", args)
			}
			if !strings.Contains(stderr.String(), "root") && !strings.Contains(stderr.String(), "Administrator") {
				t.Errorf("run(%v) stderr = %q, want root/Administrator refusal", args, stderr.String())
			}
		}
	})
}

func TestCtlAgentUsageAndValidation(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	cases := []struct {
		name string
		args []string
		want int
	}{
		{"ctl no args", []string{"ctl"}, 2},
		{"ctl unknown", []string{"ctl", "nope"}, 2},
		{"ctl agent no args", []string{"ctl", "agent"}, 2},
		{"ctl agent unknown", []string{"ctl", "agent", "nope"}, 2},
		{"ctl agent create no name", []string{"ctl", "agent", "create"}, 2},
		{"ctl agent create extra arg", []string{"ctl", "agent", "create", "a", "b"}, 2},
		{"ctl agent remove no name", []string{"ctl", "agent", "remove"}, 2},
		{"ctl agent create bad name", []string{"ctl", "agent", "create", "--ledger", "", "BAD_NAME"}, 1},
		{"ctl agent remove bad name", []string{"ctl", "agent", "remove", "--ledger", "", "BAD_NAME"}, 1},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(tc.args, &stdout, &stderr)
			if code != tc.want {
				t.Fatalf("run(%v) code = %d, want %d (stdout=%q, stderr=%q)", tc.args, code, tc.want, stdout.String(), stderr.String())
			}
		})
	}
}

func TestEnsureLedgerDirPreservesTraversableParent(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX modes; Windows access is set by ACLs (T014)")
	}
	tmp := t.TempDir()
	ledgerPath := filepath.Join(tmp, "trellis", "core", "ledger.db")

	if err := ensureLedgerDir(ledgerPath); err != nil {
		t.Fatalf("ensureLedgerDir: %v", err)
	}

	parentInfo, err := os.Stat(filepath.Join(tmp, "trellis"))
	if err != nil {
		t.Fatal(err)
	}
	if got := parentInfo.Mode().Perm(); got != 0o755 {
		t.Errorf("trellis parent dir mode = %04o, want 0755", got)
	}

	coreInfo, err := os.Stat(filepath.Join(tmp, "trellis", "core"))
	if err != nil {
		t.Fatal(err)
	}
	if got := coreInfo.Mode().Perm(); got != 0o700 {
		t.Errorf("core dir mode = %04o, want 0700", got)
	}
}

func TestCtlAgentRefusesWhileServeHoldsLedgerAndMatchesNodeID(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("unix socket test runs on linux")
	}

	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	// Use /tmp-backed temp dir to stay well under Linux sun_path (107 bytes).
	dir, err := os.MkdirTemp("/tmp", "trellis-ctl-lock-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	ledgerPath := filepath.Join(dir, "trellis", "core", "ledger.db")
	sockPath := filepath.Join(dir, "core.sock")
	policyDir := filepath.Join("..", "..", "..", "policy")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var serveOut, serveErr bytes.Buffer
	codeCh := make(chan int, 1)
	go func() {
		codeCh <- runContext(ctx, []string{
			"serve",
			"--ledger", ledgerPath,
			"--socket", sockPath,
			"--policy", policyDir,
			"--node-id", "n-serve-01",
		}, &serveOut, &serveErr)
	}()

	deadline := time.Now().Add(1500 * time.Millisecond)
	for {
		if _, err := os.Stat(sockPath); err == nil {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("socket %s did not appear (stderr=%q)", sockPath, serveErr.String())
		}
		time.Sleep(10 * time.Millisecond)
	}

	// While serve is running, ctl agent create/remove must refuse before touching OS users.
	for _, sub := range []string{"create", "remove"} {
		var stdout, stderr bytes.Buffer
		code := run([]string{"ctl", "agent", sub, "--ledger", ledgerPath, "coder"}, &stdout, &stderr)
		if code == 0 {
			t.Fatalf("ctl agent %s succeeded while serve held ledger", sub)
		}
		if !strings.Contains(stderr.String(), "E_CONFLICT") && !strings.Contains(stderr.String(), "held") {
			t.Errorf("ctl agent %s stderr = %q, want lock conflict message", sub, stderr.String())
		}
	}

	// Append one event via serve so ledger.db records node_id = "n-serve-01".
	conn, err := net.Dial("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	req := `{"jsonrpc":"2.0","id":1,"method":"ledger.append","params":{"events":[{"kind":"config_change","sensitivity":"public","payload":{"file":"a","key":"k","old_hash":"h1","new_hash":"h2","by":"aux"}}]}}` + "\n"
	if _, err := conn.Write([]byte(req)); err != nil {
		t.Fatal(err)
	}
	if _, err := bufio.NewReader(conn).ReadBytes('\n'); err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	// Stop serve so the lock is released.
	cancel()
	select {
	case code := <-codeCh:
		if code != 0 {
			t.Fatalf("serve exited %d (stderr=%q)", code, serveErr.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("serve did not stop")
	}

	// Now openCtlLedger without explicit --node-id should adopt "n-serve-01".
	w, lock, err := openCtlLedger(ledgerPath, "n-local", false)
	if err != nil {
		t.Fatalf("openCtlLedger(implicit): %v", err)
	}
	_ = w.Close()
	_ = lock.Close()

	// Explicit conflicting --node-id must be refused.
	if w, lock, err := openCtlLedger(ledgerPath, "n-other", true); err == nil {
		_ = w.Close()
		_ = lock.Close()
		t.Fatal("openCtlLedger with explicit conflicting node_id succeeded, want error")
	}
}

// TestServeWiresPane: `serve` with [pane] enabled registers pane.cdp (missing pane_id is
// E_BAD_REQUEST); with no [pane] section the method stays E_NOT_FOUND (e2e008 root cause).
func TestServeWiresPane(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("unix socket test runs on linux")
	}
	for _, tc := range []struct {
		cfg, want string
	}{
		{"[pane]\nenabled = true\nchromium_path = \"/opt/chrome/chrome-headless-shell\"\nchromium_sha256 = \"" + strings.Repeat("ab", 32) + "\"\n", "E_BAD_REQUEST"},
		{"", "E_NOT_FOUND"},
	} {
		t.Run(tc.want, func(t *testing.T) {
			dir := t.TempDir()
			sockPath, cfgPath := filepath.Join(dir, "core.sock"), filepath.Join(dir, "core.toml")
			if err := os.WriteFile(cfgPath, []byte(tc.cfg), 0o600); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var stdout, stderr bytes.Buffer
			codeCh := make(chan int, 1)
			go func() {
				codeCh <- runContext(ctx, []string{"serve", "--ledger", filepath.Join(dir, "ledger.db"), "--socket", sockPath,
					"--policy", filepath.Join("..", "..", "..", "policy"), "--core-config", cfgPath}, &stdout, &stderr)
			}()
			var conn net.Conn
			for deadline := time.Now().Add(3 * time.Second); ; time.Sleep(10 * time.Millisecond) {
				var err error
				if conn, err = net.Dial("unix", sockPath); err == nil {
					break
				}
				if time.Now().After(deadline) {
					t.Fatalf("serve not listening (stderr=%q)", stderr.String())
				}
			}
			defer conn.Close()
			rd := bufio.NewReader(conn)
			for _, req := range []string{
				`{"jsonrpc":"2.0","id":1,"method":"core.hello","params":{"client_version":"0.1.0","api":["core.v1"]}}`,
				`{"jsonrpc":"2.0","id":2,"method":"pane.cdp","params":{}}`,
			} {
				if _, err := conn.Write([]byte(req + "\n")); err != nil {
					t.Fatal(err)
				}
				line, err := rd.ReadBytes('\n')
				if err != nil {
					t.Fatal(err)
				}
				if strings.Contains(req, "pane.cdp") && !strings.Contains(string(line), tc.want) {
					t.Fatalf("pane.cdp answer %s, want %s", line, tc.want)
				}
			}
			cancel()
			if code := <-codeCh; code != 0 {
				t.Fatalf("serve exit %d (stderr=%q)", code, stderr.String())
			}
		})
	}
}

// serve must point policy.PackagedDir at --policy: the version store (policy.versions, GET /mission/api/rules)
// reads version 0 from it and answered "open policy/schema.cedarschema: no such file" when it stayed "policy".
func TestServeSetsPackagedPolicyDir(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("unix socket test runs on linux")
	}
	old := policy.PackagedDir
	t.Cleanup(func() { policy.PackagedDir = old })
	policy.PackagedDir = "policy"

	dir := t.TempDir()
	sockPath := filepath.Join(dir, "core.sock")
	policyDir := filepath.Join("..", "..", "..", "policy")
	ctx, cancel := context.WithCancel(context.Background())
	var stdout, stderr bytes.Buffer
	codeCh := make(chan int, 1)
	go func() {
		codeCh <- runContext(ctx, []string{"serve", "--ledger", filepath.Join(dir, "ledger.db"), "--socket", sockPath, "--policy", policyDir}, &stdout, &stderr)
	}()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, err := os.Stat(sockPath); err == nil {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			t.Fatalf("socket did not appear (stderr=%q)", stderr.String())
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-codeCh
	if policy.PackagedDir != policyDir {
		t.Fatalf("policy.PackagedDir = %q, want %q", policy.PackagedDir, policyDir)
	}
	res, err := policy.Versions(dir, "")
	if err != nil || res.Current.Version != "0" {
		t.Fatalf("policy.Versions after serve = %+v, %v", res, err)
	}
}
