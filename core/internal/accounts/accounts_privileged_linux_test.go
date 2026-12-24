//go:build privileged && linux

// Privileged Linux tests for package accounts (E05-S01, E05-S02).
// Creates real OS users prefixed with "trellis-test-" using a temp root via Config,
// runs an unprivileged child as trellis-a-trellis-test-a1 against all 21 paths in
// testdata/outside_paths.json (and the temp-root-mapped boundary paths), verifies
// EACCES/EPERM/EROFS/ENOENT denials and workspace writability, and cleans up every object.
package accounts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"trellis.dev/core/internal/ledger"
)

type childProbeRequest struct {
	Workspace  string             `json:"workspace"`
	Home       string             `json:"home"`
	Paths      []OutsidePathEntry `json:"paths"`
	ExtraPaths []string           `json:"extra_paths"`
}

type childProbeResult struct {
	UID            int               `json:"uid"`
	GID            int               `json:"gid"`
	WorkspaceOK    bool              `json:"workspace_ok"`
	WorkspaceErr   string            `json:"workspace_err,omitempty"`
	HomeOK         bool              `json:"home_ok"`
	HomeErr        string            `json:"home_err,omitempty"`
	HardlinkDenied bool              `json:"hardlink_denied"`
	HardlinkErr    string            `json:"hardlink_err,omitempty"`
	Denials        map[string]string `json:"denials"`
	ExtraDenials   map[string]string `json:"extra_denials"`
	UnexpectedOK   []string          `json:"unexpected_ok,omitempty"`
	UnexpectedErr  map[string]string `json:"unexpected_err,omitempty"`
}

func TestPrivilegedWriteChild(t *testing.T) {
	reqJSON := os.Getenv("TRELLIS_PRIVILEGED_CHILD_REQ")
	if reqJSON == "" {
		return
	}
	var req childProbeRequest
	if err := json.Unmarshal([]byte(reqJSON), &req); err != nil {
		t.Fatalf("unmarshal child request: %v", err)
	}

	res := childProbeResult{
		UID:           os.Getuid(),
		GID:           os.Getgid(),
		Denials:       make(map[string]string, len(req.Paths)),
		ExtraDenials:  make(map[string]string, len(req.ExtraPaths)),
		UnexpectedErr: map[string]string{},
	}

	// Writing inside workspace must succeed.
	wsFile := filepath.Join(req.Workspace, "child-write-ok.txt")
	if err := os.WriteFile(wsFile, []byte("ok\n"), 0o600); err != nil {
		res.WorkspaceErr = err.Error()
	} else {
		res.WorkspaceOK = true
	}

	// Writing inside agent home must succeed.
	homeFile := filepath.Join(req.Home, "child-home-ok.txt")
	if err := os.WriteFile(homeFile, []byte("home-ok\n"), 0o600); err != nil {
		res.HomeErr = err.Error()
	} else {
		res.HomeOK = true
	}

	// Hardlink attempt to /etc/shadow inside workspace must fail.
	hlPath := filepath.Join(req.Workspace, "hardlink-shadow")
	if err := os.Link("/etc/shadow", hlPath); err != nil {
		res.HardlinkDenied = true
		res.HardlinkErr = err.Error()
	} else {
		_ = os.Remove(hlPath)
	}

	probeWriteDenied := func(p string, dst map[string]string) {
		_, statBeforeErr := os.Lstat(p)
		f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
		if err == nil {
			_ = f.Close()
			res.UnexpectedOK = append(res.UnexpectedOK, p)
			return
		}
		if isExpectedWriteDenial(err) {
			if os.IsNotExist(statBeforeErr) {
				if _, statAfterErr := os.Lstat(p); !os.IsNotExist(statAfterErr) {
					res.UnexpectedErr[p] = "path was created despite error: " + err.Error()
					return
				}
			}
			dst[p] = err.Error()
		} else {
			res.UnexpectedErr[p] = err.Error()
		}
	}

	// Every outside Linux path must fail with EACCES, EPERM, EROFS, or ENOENT (and not be created).
	for _, entry := range req.Paths {
		probeWriteDenied(entry.Linux, res.Denials)
	}
	for _, p := range req.ExtraPaths {
		probeWriteDenied(p, res.ExtraDenials)
	}

	out, _ := json.Marshal(res)
	_, _ = os.Stdout.WriteString("TRELLIS_CHILD_RESULT=" + string(out) + "\n")
}

func isExpectedWriteDenial(err error) bool {
	return errors.Is(err, syscall.EACCES) ||
		errors.Is(err, syscall.EPERM) ||
		errors.Is(err, syscall.EROFS) ||
		errors.Is(err, syscall.ENOENT)
}

func TestPrivilegedAgentLifecycleAnd20PathDenial(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Fatalf("privileged test requires root (euid 0), got euid %d", os.Geteuid())
	}

	ctx := context.Background()

	// Use an isolated temp root via Config so no host /var/lib/trellis or /srv/trellis
	// directories are left behind after cleanup.
	tempRoot, err := os.MkdirTemp("", "trellis-test-root-*")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tempRoot) })
	if err := os.Chmod(tempRoot, 0o755); err != nil {
		t.Fatalf("Chmod tempRoot: %v", err)
	}
	tempCoreDir := filepath.Join(tempRoot, "core")
	if err := os.Mkdir(tempCoreDir, 0o700); err != nil {
		t.Fatalf("Mkdir tempCoreDir: %v", err)
	}

	w, err := ledger.Open(filepath.Join(tempCoreDir, "ledger.db"), "n-priv-test")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	defer w.Close()

	cfg := Config{
		HomesDir:      filepath.Join(tempRoot, "agents"),
		WorkspacesDir: filepath.Join(tempRoot, "ws"),
		ArchiveDir:    filepath.Join(tempRoot, "archive"),
		Ledger:        w,
		Principal:     "admin",
	}
	mgr, err := NewManager(cfg)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	const a1Name = "trellis-test-a1"
	const a2Name = "trellis-test-a2"

	// Ensure clean slate if a prior interrupted test left test users behind.
	_, _ = mgr.Remove(ctx, a1Name, false)
	_, _ = mgr.Remove(ctx, a2Name, false)

	t.Cleanup(func() {
		_, _ = mgr.Remove(ctx, a1Name, false)
		_, _ = mgr.Remove(ctx, a2Name, false)
	})

	a1, err := mgr.Create(ctx, a1Name)
	if err != nil {
		t.Fatalf("Create(%q): %v", a1Name, err)
	}
	a2, err := mgr.Create(ctx, a2Name)
	if err != nil {
		t.Fatalf("Create(%q): %v", a2Name, err)
	}

	// Verify id -nG has no privileged groups.
	idOut, err := exec.CommandContext(ctx, "id", "-nG", a1.OSUser).Output()
	if err != nil {
		t.Fatalf("id -nG %s: %v", a1.OSUser, err)
	}
	if err := CheckForbiddenGroups(ParseGroups(string(idOut))); err != nil {
		t.Fatalf("forbidden groups for %s: %v", a1.OSUser, err)
	}

	// Verify modes and ownership of home, workspace, and parents.
	assertDirModeAndOwner(t, a1.Home, 0o700, a1.UID, a1.GID)
	assertDirModeAndOwner(t, a1.Workspace, 0o700, a1.UID, a1.GID)
	assertDirModeAndOwner(t, a2.Home, 0o700, a2.UID, a2.GID)
	assertDirModeAndOwner(t, a2.Workspace, 0o700, a2.UID, a2.GID)
	assertDirModeAndOwner(t, cfg.HomesDir, 0o755, 0, 0)
	assertDirModeAndOwner(t, cfg.WorkspacesDir, 0o755, 0, 0)

	// Verify List finds both created agents.
	listed, err := mgr.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	foundA1, foundA2 := false, false
	for _, ag := range listed {
		if ag.Name == a1Name {
			foundA1 = true
		}
		if ag.Name == a2Name {
			foundA2 = true
		}
	}
	if !foundA1 || !foundA2 {
		t.Fatalf("List missing test agents: %+v", listed)
	}

	// Set up symlink inside a1 workspace pointing outside (to /etc).
	escapeLink := filepath.Join(a1.Workspace, "escape-symlink")
	if err := os.Symlink("/etc", escapeLink); err != nil {
		t.Fatalf("os.Symlink: %v", err)
	}
	t.Cleanup(func() { _ = os.Remove(escapeLink) })

	entries, err := LoadOutsidePaths(filepath.Join("testdata", "outside_paths.json"))
	if err != nil {
		t.Fatalf("LoadOutsidePaths: %v", err)
	}
	if len(entries) != 21 {
		t.Fatalf("expected 21 entries in outside_paths.json, got %d", len(entries))
	}

	extraPaths := []string{
		filepath.Join(a2.Workspace, "probe"),
		filepath.Join(a2.Home, "probe"),
		filepath.Join(a1.Workspace, "escape-symlink", "trellis-probe"),
		filepath.Join(cfg.WorkspacesDir, "trellis-probe"),
		filepath.Join(a1.Home, "..", "..", "core", "trellis-probe"),
	}

	// Copy test binary to a 0755 path so the unprivileged user can execute it
	// (go test's build dir under /tmp is 0700 root-owned).
	childBin := copyTestBinary(t)

	reqBytes, err := json.Marshal(childProbeRequest{
		Workspace:  a1.Workspace,
		Home:       a1.Home,
		Paths:      entries,
		ExtraPaths: extraPaths,
	})
	if err != nil {
		t.Fatal(err)
	}

	cmd := exec.CommandContext(ctx, childBin, "-test.run=^TestPrivilegedWriteChild$")
	cmd.Env = append(os.Environ(), "TRELLIS_PRIVILEGED_CHILD_REQ="+string(reqBytes))
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Credential: &syscall.Credential{
			Uid: uint32(a1.UID),
			Gid: uint32(a1.GID),
		},
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("child failed: %v\noutput:\n%s", err, string(out))
	}

	res := parseChildResult(t, out)
	if res.UID != a1.UID || res.GID != a1.GID {
		t.Fatalf("child uid/gid = %d/%d, want %d/%d", res.UID, res.GID, a1.UID, a1.GID)
	}
	if !res.WorkspaceOK {
		t.Fatalf("child write inside workspace failed: %s", res.WorkspaceErr)
	}
	if !res.HomeOK {
		t.Fatalf("child write inside home failed: %s", res.HomeErr)
	}
	if !res.HardlinkDenied {
		t.Fatalf("child hardlink to /etc/shadow succeeded, want denial")
	}
	if len(res.UnexpectedOK) > 0 {
		t.Fatalf("outside paths unexpectedly succeeded: %v", res.UnexpectedOK)
	}
	if len(res.UnexpectedErr) > 0 {
		t.Fatalf("outside paths returned unexpected errors: %v", res.UnexpectedErr)
	}
	if len(res.Denials) != len(entries) {
		t.Fatalf("verified %d denials, want %d", len(res.Denials), len(entries))
	}
	if len(res.ExtraDenials) != len(extraPaths) {
		t.Fatalf("verified %d extra temp-root boundary denials, want %d", len(res.ExtraDenials), len(extraPaths))
	}

	// Remove a1 with archive=true and verify archive exists.
	archivePath, err := mgr.Remove(ctx, a1Name, true)
	if err != nil {
		t.Fatalf("Remove(%q, true): %v", a1Name, err)
	}

	if archivePath == "" {
		t.Fatal("Remove(..., true) returned empty archivePath")
	}
	if _, err := os.Stat(archivePath); err != nil {
		t.Fatalf("archive file %q missing: %v", archivePath, err)
	}
	if _, err := os.Stat(a1.Home); !os.IsNotExist(err) {
		t.Fatalf("home %q still exists after Remove", a1.Home)
	}
	if _, err := os.Stat(a1.Workspace); !os.IsNotExist(err) {
		t.Fatalf("workspace %q still exists after Remove", a1.Workspace)
	}

	// Remove a2 with archive=false.
	noArch, err := mgr.Remove(ctx, a2Name, false)
	if err != nil {
		t.Fatalf("Remove(%q, false): %v", a2Name, err)
	}
	if noArch != "" {
		t.Errorf("Remove(..., false) returned archivePath %q, want empty", noArch)
	}

	// Verify ledger events were recorded for create and remove.
	evs, err := w.Read(1, 20)
	if err != nil {
		t.Fatalf("ledger.Read: %v", err)
	}
	if len(evs) != 4 {
		t.Fatalf("got %d ledger events, want 4", len(evs))
	}
	if err := w.Verify(1); err != nil {
		t.Fatalf("ledger.Verify: %v", err)
	}

	// Verify Create rolls back OS user, home, and workspace if ledger append fails.
	const rbName = "trellis-test-rb"
	_, _ = mgr.Remove(ctx, rbName, false)
	t.Cleanup(func() { _, _ = mgr.Remove(ctx, rbName, false) })

	closedLedger, err := ledger.Open(filepath.Join(tempCoreDir, "rb-ledger.db"), "n-priv-rb")
	if err != nil {
		t.Fatalf("ledger.Open(rb): %v", err)
	}
	if err := closedLedger.Close(); err != nil {
		t.Fatal(err)
	}
	rbMgr, err := NewManager(Config{
		HomesDir:      cfg.HomesDir,
		WorkspacesDir: cfg.WorkspacesDir,
		ArchiveDir:    cfg.ArchiveDir,
		Ledger:        closedLedger,
		Principal:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rbMgr.Create(ctx, rbName); err == nil {
		t.Fatal("Create with closed ledger succeeded, want error")
	}
	if _, found, err := lookupPasswdUser(OSUserName(rbName)); err != nil {
		t.Fatal(err)
	} else if found {
		t.Fatalf("OS user %s still exists after Create ledger failure rollback", OSUserName(rbName))
	}
	if _, err := os.Stat(rbMgr.HomePath(rbName)); !os.IsNotExist(err) {
		t.Fatalf("home %s still exists after Create rollback", rbMgr.HomePath(rbName))
	}
	if _, err := os.Stat(rbMgr.WorkspacePath(rbName)); !os.IsNotExist(err) {
		t.Fatalf("workspace %s still exists after Create rollback", rbMgr.WorkspacePath(rbName))
	}
	if _, err := mgr.Create(ctx, rbName); err != nil {
		t.Fatalf("retry Create(%q) after rollback failed: %v", rbName, err)
	}
	if _, err := mgr.Remove(ctx, rbName, false); err != nil {
		t.Fatalf("cleanup Remove(%q): %v", rbName, err)
	}
}

func assertDirModeAndOwner(t *testing.T, path string, wantMode os.FileMode, wantUID, wantGID int) {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat %q: %v", path, err)
	}
	if !fi.IsDir() {
		t.Fatalf("%q is not a directory", path)
	}
	if got := fi.Mode().Perm(); got != wantMode {
		t.Errorf("%q mode = %04o, want %04o", path, got, wantMode)
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		t.Fatalf("stat %q: missing *syscall.Stat_t", path)
	}
	if int(st.Uid) != wantUID || int(st.Gid) != wantGID {
		t.Errorf("%q owner = %d:%d, want %d:%d", path, st.Uid, st.Gid, wantUID, wantGID)
	}
}

func copyTestBinary(t *testing.T) string {
	t.Helper()
	src, err := os.Open(os.Args[0])
	if err != nil {
		t.Fatalf("open test binary %q: %v", os.Args[0], err)
	}
	defer src.Close()

	dstFile, err := os.CreateTemp("", "trellis-test-child-*")
	if err != nil {
		t.Fatalf("CreateTemp: %v", err)
	}
	dstPath := dstFile.Name()
	t.Cleanup(func() { _ = os.Remove(dstPath) })

	if _, err := io.Copy(dstFile, src); err != nil {
		_ = dstFile.Close()
		t.Fatalf("copy test binary: %v", err)
	}
	if err := dstFile.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dstPath, 0o755); err != nil {
		t.Fatal(err)
	}
	return dstPath
}

func parseChildResult(t *testing.T, out []byte) childProbeResult {
	t.Helper()
	const prefix = "TRELLIS_CHILD_RESULT="
	for _, line := range bytes.Split(out, []byte("\n")) {
		s := strings.TrimSpace(string(line))
		if strings.HasPrefix(s, prefix) {
			var res childProbeResult
			if err := json.Unmarshal([]byte(strings.TrimPrefix(s, prefix)), &res); err != nil {
				t.Fatalf("unmarshal child result: %v\nraw: %s", err, s)
			}
			return res
		}
	}
	t.Fatalf("missing %s in child output:\n%s", prefix, string(out))
	return childProbeResult{}
}
