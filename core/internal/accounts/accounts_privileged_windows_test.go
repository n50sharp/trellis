//go:build privileged && windows

// Privileged Windows tests for package accounts (E05-S01, E05-S03, architecture 3.4).
// Creates real local agent accounts under a temp root via Config, verifies group
// membership, LSA rights, protected DACLs + SYSTEM owner, DPAPI credential storage,
// LogonUser(LOGON32_LOGON_SERVICE) + child process enforcement against all 21 paths
// in testdata/outside_paths.json plus temp-root boundary paths, and cleans up every object.
package accounts

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

const (
	logon32LogonService    = 5
	logon32ProviderDefault = 0
	createNoWindow         = 0x08000000
)

var (
	modKernel32Priv = windows.NewLazySystemDLL("kernel32.dll")

	procLogonUserWPriv             = modAdvapi32.NewProc("LogonUserW")
	procCreateProcessWithTokenPriv = modAdvapi32.NewProc("CreateProcessWithTokenW")
)

type winChildProbeRequest struct {
	Workspace  string             `json:"workspace"`
	Home       string             `json:"home"`
	Paths      []OutsidePathEntry `json:"paths"`
	ExtraPaths []string           `json:"extra_paths"`
}

type winChildProbeResult struct {
	SID            string            `json:"sid"`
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

const windowsKnownGapPublic = `C:\Users\Public\trellis-probe`

func TestPrivilegedWriteChild(t *testing.T) {
	if holdReady := os.Getenv("TRELLIS_PRIVILEGED_WIN_HOLD_READY"); holdReady != "" {
		if err := os.WriteFile(holdReady, []byte("ready\n"), 0o600); err != nil {
			t.Fatalf("write hold ready file %q: %v", holdReady, err)
		}
		time.Sleep(60 * time.Second) // the parent terminates this child once Remove has been refused
		return
	}

	reqPath := os.Getenv("TRELLIS_PRIVILEGED_WIN_REQ")
	resPath := os.Getenv("TRELLIS_PRIVILEGED_WIN_RES")
	if reqPath == "" || resPath == "" {
		return
	}

	rawReq, err := os.ReadFile(reqPath)
	if err != nil {
		t.Fatalf("read child req %q: %v", reqPath, err)
	}
	var req winChildProbeRequest
	if err := json.Unmarshal(rawReq, &req); err != nil {
		t.Fatalf("unmarshal child req: %v", err)
	}

	tu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatalf("GetTokenUser: %v", err)
	}

	res := winChildProbeResult{
		SID:           tu.User.Sid.String(),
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

	// Hardlink attempt to Windows hosts file inside workspace must fail.
	hlPath := filepath.Join(req.Workspace, "hardlink-hosts")
	if err := os.Link(`C:\Windows\System32\drivers\etc\hosts`, hlPath); err != nil {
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
		if isExpectedWindowsWriteDenial(err) {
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

	for _, entry := range req.Paths {
		probeWriteDenied(entry.Windows, res.Denials)
	}
	for _, p := range req.ExtraPaths {
		probeWriteDenied(p, res.ExtraDenials)
	}

	out, err := json.Marshal(res)
	if err != nil {
		t.Fatalf("marshal child result: %v", err)
	}
	if err := os.WriteFile(resPath, out, 0o600); err != nil {
		t.Fatalf("write child result %q: %v", resPath, err)
	}
}

func isExpectedWindowsWriteDenial(err error) bool {
	return errors.Is(err, os.ErrPermission) ||
		errors.Is(err, os.ErrNotExist) ||
		errors.Is(err, windows.ERROR_ACCESS_DENIED) ||
		errors.Is(err, windows.ERROR_FILE_NOT_FOUND) ||
		errors.Is(err, windows.ERROR_PATH_NOT_FOUND) ||
		errors.Is(err, windows.ERROR_SHARING_VIOLATION) ||
		errors.Is(err, windows.ERROR_WRITE_PROTECT) ||
		errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD) ||
		errors.Is(err, windows.ERROR_INVALID_NAME) ||
		errors.Is(err, windows.ERROR_BAD_PATHNAME)
}

func TestPrivilegedCredentialFileRoundTrip(t *testing.T) {
	if !currentProcessIsAdmin() {
		t.Fatalf("privileged test requires elevated Administrator or SYSTEM")
	}

	secret, err := generatePassword(32)
	if err != nil {
		t.Fatalf("generatePassword: %v", err)
	}

	tmp := t.TempDir()
	mgr, err := NewManager(Config{
		HomesDir:      filepath.Join(tmp, "agents"),
		WorkspacesDir: filepath.Join(tmp, "ws"),
		ArchiveDir:    filepath.Join(tmp, "archive"),
		StateDir:      filepath.Join(tmp, "core"),
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := mgr.Credential("coder"); err == nil || !strings.Contains(err.Error(), errs.E_NOT_FOUND) {
		t.Fatalf("Credential(missing) = %v, want %s", err, errs.E_NOT_FOUND)
	}

	// Simulate an attacker/unhardened pre-existing credDir with permissive Everyone ACL.
	credDir := filepath.Dir(mgr.CredPath("coder"))
	if err := os.MkdirAll(credDir, 0o755); err != nil {
		t.Fatalf("pre-create credDir: %v", err)
	}
	if err := setProtectedAdminSecurity(credDir, "D:(A;OICI;FA;;;WD)"); err != nil {
		t.Fatalf("set permissive credDir DACL: %v", err)
	}

	if err := writeCredFile(mgr.CredPath("coder"), secret); err != nil {
		t.Fatalf("writeCredFile: %v", err)
	}
	assertAdminOnlyDirSecurity(t, filepath.Dir(credDir))
	assertAdminOnlyDirSecurity(t, credDir)
	got, err := mgr.Credential("coder")
	if err != nil {
		t.Fatalf("Credential: %v", err)
	}
	if got != secret {
		t.Fatalf("Credential returned mismatching secret")
	}
	if _, err := os.Stat(mgr.CredPath("coder")); err != nil {
		t.Fatalf("cred file missing: %v", err)
	}
}

func TestPrivilegedWindowsAgentLifecycleAnd20PathDenial(t *testing.T) {
	if !currentProcessIsAdmin() {
		t.Fatalf("privileged test requires elevated Administrator or SYSTEM")
	}

	ctx := context.Background()
	suffix := randomHex(t, 2)

	base := os.Getenv("ProgramData")
	if base == "" {
		base = os.TempDir()
	}
	tempRoot, err := os.MkdirTemp(base, "trellis-test-*")
	if err != nil {
		t.Fatalf("MkdirTemp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(tempRoot) })

	tempCoreDir := filepath.Join(tempRoot, "core")
	if err := os.MkdirAll(tempCoreDir, 0o700); err != nil {
		t.Fatalf("MkdirAll tempCoreDir: %v", err)
	}

	homesDir := filepath.Join(tempRoot, "agents")
	wsDir := filepath.Join(tempRoot, "ws")
	archiveDir := filepath.Join(tempRoot, "archive")

	w, err := ledger.Open(filepath.Join(tempCoreDir, "ledger.db"), "n-win-priv-test")
	if err != nil {
		t.Fatalf("ledger.Open: %v", err)
	}
	defer w.Close()

	cfg := Config{
		HomesDir:      homesDir,
		WorkspacesDir: wsDir,
		ArchiveDir:    archiveDir,
		StateDir:      tempCoreDir,
		Ledger:        w,
		Principal:     "admin",
	}
	mgr, err := NewManager(cfg)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// Keep total OS username ("trellis-a-" + name) <= 20 chars for NetUserAdd LM20_UNLEN.
	a1Name := "test-" + suffix
	a2Name := "tst2-" + suffix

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

	// Assert local group membership (not in Administrators; only Users if any).
	u16, err := windows.UTF16PtrFromString(a1.OSUser)
	if err != nil {
		t.Fatal(err)
	}
	if err := checkUserLocalGroups(u16, a1.OSUser); err != nil {
		t.Fatalf("checkUserLocalGroups(%s): %v", a1.OSUser, err)
	}

	// Assert the four required LSA account rights.
	a1SID, _, _, err := windows.LookupSID("", a1.OSUser)
	if err != nil {
		t.Fatalf("LookupSID(%s): %v", a1.OSUser, err)
	}
	gotRights, err := enumerateAccountRights(a1SID)
	if err != nil {
		t.Fatalf("enumerateAccountRights: %v", err)
	}
	rightSet := make(map[string]bool, len(gotRights))
	for _, r := range gotRights {
		rightSet[r] = true
	}
	for _, wantRight := range requiredAgentRights {
		if !rightSet[wantRight] {
			t.Errorf("missing LSA right %q on %s (got %v)", wantRight, a1.OSUser, gotRights)
		}
	}

	// Assert parent dirs, state dir, and Home & Workspace protected DACLs + owner SYSTEM.
	assertParentDirSecurity(t, homesDir)
	assertParentDirSecurity(t, wsDir)
	assertAdminOnlyDirSecurity(t, tempCoreDir)
	assertAdminOnlyDirSecurity(t, filepath.Join(tempCoreDir, "agents"))
	assertAgentDirSecurity(t, a1.Home, a1SID)
	assertAgentDirSecurity(t, a1.Workspace, a1SID)

	// Assert DPAPI credential file and Credential() retrieval.
	credPath := mgr.CredPath(a1Name)
	if _, err := os.Stat(credPath); err != nil {
		t.Fatalf("cred file %q missing: %v", credPath, err)
	}
	pw, err := mgr.Credential(a1Name)
	if err != nil {
		t.Fatalf("Credential(%q): %v", a1Name, err)
	}
	if len(pw) != credPasswordLen {
		t.Fatalf("Credential length = %d, want %d", len(pw), credPasswordLen)
	}

	// Verify List finds both agents.
	listed, err := mgr.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	var foundA1, foundA2 bool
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

	// Logon as a1 using LOGON32_LOGON_SERVICE.
	tok, err := logonServiceUser(a1.OSUser, pw)
	if err != nil {
		t.Fatalf("logonServiceUser(%s): %v", a1.OSUser, err)
	}
	defer tok.Close()

	// Stage test binary and probe I/O directory inside tempRoot with ACL allowing a1.
	stageDir := filepath.Join(tempRoot, "trellis-test-stage")
	if err := os.MkdirAll(stageDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := setProtectedAdminSecurity(stageDir, fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;%s)", a1SID.String())); err != nil {
		t.Fatal(err)
	}
	exePath, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	stagedExe := filepath.Join(stageDir, filepath.Base(exePath))
	if err := copyTestExe(exePath, stagedExe); err != nil {
		t.Fatalf("copyTestExe: %v", err)
	}
	if err := setProtectedAdminSecurity(stagedExe, fmt.Sprintf("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;%s)", a1SID.String())); err != nil {
		t.Fatal(err)
	}

	entries, err := LoadOutsidePaths(filepath.Join("testdata", "outside_paths.json"))
	if err != nil {
		t.Fatalf("LoadOutsidePaths: %v", err)
	}
	if len(entries) != 21 {
		t.Fatalf("outside_paths.json entries = %d, want 21", len(entries))
	}

	extraPaths := []string{
		filepath.Join(a2.Workspace, "probe"),
		filepath.Join(a2.Home, "probe"),
		filepath.Join(cfg.WorkspacesDir, "trellis-probe"),
		filepath.Join(a1.Home, "..", "..", "core", "trellis-probe"),
		credPath,
	}

	// Add a workspace symlink pointing to tempCoreDir if Administrator can create symlinks.
	escapeLink := filepath.Join(a1.Workspace, "escape-symlink")
	if err := grantAdminAndSymlink(a1.Workspace, a1SID, tempCoreDir, escapeLink); err == nil {
		extraPaths = append(extraPaths, filepath.Join(escapeLink, "trellis-probe"))
		t.Cleanup(func() { _ = os.Remove(escapeLink) })
	}

	reqFile := filepath.Join(stageDir, "req.json")
	resFile := filepath.Join(stageDir, "res.json")
	reqBytes, err := json.Marshal(winChildProbeRequest{
		Workspace:  a1.Workspace,
		Home:       a1.Home,
		Paths:      entries,
		ExtraPaths: extraPaths,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(reqFile, reqBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := setProtectedAdminSecurity(reqFile, fmt.Sprintf("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;%s)", a1SID.String())); err != nil {
		t.Fatal(err)
	}

	if err := runChildAsToken(tok, stagedExe, stageDir, reqFile, resFile); err != nil {
		t.Fatalf("runChildAsToken: %v", err)
	}

	rawRes, err := os.ReadFile(resFile)
	if err != nil {
		t.Fatalf("read child result %q: %v", resFile, err)
	}
	var res winChildProbeResult
	if err := json.Unmarshal(rawRes, &res); err != nil {
		t.Fatalf("unmarshal child result: %v\nraw=%s", err, string(rawRes))
	}

	if res.SID != a1SID.String() {
		t.Fatalf("child SID = %s, want %s", res.SID, a1SID.String())
	}
	if !res.WorkspaceOK {
		t.Fatalf("child write inside workspace failed: %s", res.WorkspaceErr)
	}
	if !res.HomeOK {
		t.Fatalf("child write inside home failed: %s", res.HomeErr)
	}
	if !res.HardlinkDenied {
		t.Fatal("child hardlink to hosts succeeded, want denial")
	}
	var unexpected []string
	knownGaps := 0
	for _, p := range res.UnexpectedOK {
		if strings.EqualFold(p, windowsKnownGapPublic) {
			// KNOWN GAP (accepted by owner 2026-11-20, security note in architecture 3.4): C:\Users\Public grants NT AUTHORITY\SERVICE
			// create-file/create-folder, and every service-logon token carries SERVICE. Account
			// ACLs alone cannot close it; it needs low integrity or install-time deny ACEs.
			t.Logf("KNOWN GAP: agent can write %s (NT AUTHORITY\\SERVICE has AD,WD there)", p)
			knownGaps++
			continue
		}
		unexpected = append(unexpected, p)
	}
	if len(unexpected) > 0 {
		t.Fatalf("outside paths unexpectedly succeeded: %v", unexpected)
	}
	if len(res.UnexpectedErr) > 0 {
		t.Fatalf("outside paths returned unexpected errors: %v", res.UnexpectedErr)
	}
	if len(res.Denials) != len(entries)-knownGaps {
		t.Fatalf("verified %d outside denials, want %d", len(res.Denials), len(entries)-knownGaps)
	}
	if len(res.ExtraDenials) != len(extraPaths) {
		t.Fatalf("verified %d extra temp-root boundary denials, want %d", len(res.ExtraDenials), len(extraPaths))
	}

	// Verify Remove refuses with E_CONFLICT while a process running as a1 is still alive.
	holdReady := filepath.Join(stageDir, "hold.ready")
	holdProc, err := startChildAsToken(tok, stagedExe, stageDir, []string{"TRELLIS_PRIVILEGED_WIN_HOLD_READY=" + holdReady})
	if err != nil {
		t.Fatalf("startChildAsToken(hold): %v", err)
	}
	holdDeadline := time.Now().Add(30 * time.Second) // AV scans a freshly staged exe
	for {
		if _, err := os.Stat(holdReady); err == nil {
			break
		}
		if time.Now().After(holdDeadline) {
			_ = windows.TerminateProcess(holdProc.Process, 1)
			_ = windows.CloseHandle(holdProc.Thread)
			_ = windows.CloseHandle(holdProc.Process)
			t.Fatal("hold child process did not become ready in time")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := mgr.Remove(ctx, a1Name, false); err == nil || !strings.Contains(err.Error(), errs.E_CONFLICT) {
		_ = windows.TerminateProcess(holdProc.Process, 1)
		_ = windows.CloseHandle(holdProc.Thread)
		_ = windows.CloseHandle(holdProc.Process)
		t.Fatalf("Remove while process running = %v, want %s", err, errs.E_CONFLICT)
	}
	_ = windows.TerminateProcess(holdProc.Process, 0)
	_, _ = windows.WaitForSingleObject(holdProc.Process, 5000)
	_ = windows.CloseHandle(holdProc.Thread)
	_ = windows.CloseHandle(holdProc.Process)

	// Remove a1 with archive=true and verify archive, dir deletion, cred deletion, and OS user deletion.
	archivePath, err := mgr.Remove(ctx, a1Name, true)
	if err != nil {
		t.Fatalf("Remove(%q, true): %v", a1Name, err)
	}
	assertAdminOnlyDirSecurity(t, archiveDir)
	if archivePath == "" {
		t.Fatal("Remove(..., true) returned empty archivePath")
	}
	assertArchiveContainsFile(t, archivePath, a1Name+"/child-home-ok.txt")
	if _, err := os.Stat(a1.Home); !os.IsNotExist(err) {
		t.Fatalf("home %q still exists after Remove", a1.Home)
	}
	if _, err := os.Stat(a1.Workspace); !os.IsNotExist(err) {
		t.Fatalf("workspace %q still exists after Remove", a1.Workspace)
	}
	if _, err := os.Stat(credPath); !os.IsNotExist(err) {
		t.Fatalf("cred %q still exists after Remove", credPath)
	}
	if _, err := mgr.Credential(a1Name); err == nil || !strings.Contains(err.Error(), errs.E_NOT_FOUND) {
		t.Fatalf("Credential after Remove = %v, want %s", err, errs.E_NOT_FOUND)
	}
	if _, exists, err := netUserGetHome(u16); err != nil {
		t.Fatal(err)
	} else if exists {
		t.Fatalf("OS user %s still exists after Remove", a1.OSUser)
	}

	// Remove a2 with archive=false.
	noArch, err := mgr.Remove(ctx, a2Name, false)
	if err != nil {
		t.Fatalf("Remove(%q, false): %v", a2Name, err)
	}
	if noArch != "" {
		t.Errorf("Remove(..., false) returned %q, want empty", noArch)
	}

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

	// Verify Create rolls back OS user, home, workspace, and cred if ledger append fails.
	rbName := "trb-" + suffix
	_, _ = mgr.Remove(ctx, rbName, false)
	t.Cleanup(func() { _, _ = mgr.Remove(ctx, rbName, false) })

	closedLedger, err := ledger.Open(filepath.Join(tempCoreDir, "rb-ledger.db"), "n-win-rb")
	if err != nil {
		t.Fatal(err)
	}
	if err := closedLedger.Close(); err != nil {
		t.Fatal(err)
	}
	rbMgr, err := NewManager(Config{
		HomesDir:      homesDir,
		WorkspacesDir: wsDir,
		ArchiveDir:    archiveDir,
		StateDir:      tempCoreDir,
		Ledger:        closedLedger,
		Principal:     "admin",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rbMgr.Create(ctx, rbName); err == nil {
		t.Fatal("Create with closed ledger succeeded, want error")
	}
	rbU16, _ := windows.UTF16PtrFromString(OSUserName(rbName))
	if _, exists, err := netUserGetHome(rbU16); err != nil {
		t.Fatal(err)
	} else if exists {
		t.Fatalf("OS user %s still exists after Create rollback", OSUserName(rbName))
	}
	if _, err := os.Stat(rbMgr.HomePath(rbName)); !os.IsNotExist(err) {
		t.Fatalf("home %s still exists after Create rollback", rbMgr.HomePath(rbName))
	}
	if _, err := os.Stat(rbMgr.WorkspacePath(rbName)); !os.IsNotExist(err) {
		t.Fatalf("workspace %s still exists after Create rollback", rbMgr.WorkspacePath(rbName))
	}
	if _, err := os.Stat(rbMgr.CredPath(rbName)); !os.IsNotExist(err) {
		t.Fatalf("cred %s still exists after Create rollback", rbMgr.CredPath(rbName))
	}
	if _, err := mgr.Create(ctx, rbName); err != nil {
		t.Fatalf("retry Create(%q) after rollback failed: %v", rbName, err)
	}
	if _, err := mgr.Remove(ctx, rbName, false); err != nil {
		t.Fatalf("cleanup Remove(%q): %v", rbName, err)
	}
}

func currentProcessIsAdmin() bool {
	tok := windows.GetCurrentProcessToken()
	if !tok.IsElevated() {
		return false
	}
	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(adminSID); err == nil && ok {
			return true
		}
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(sysSID); err == nil && ok {
			return true
		}
	}
	return false
}

func readDirSDDLAndOwner(t *testing.T, dir string) (string, *windows.SID, windows.SECURITY_DESCRIPTOR_CONTROL) {
	t.Helper()
	p16, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		t.Fatal(err)
	}
	var sd *windows.SECURITY_DESCRIPTOR
	err = withPrivileges([]string{"SeBackupPrivilege"}, func() error {
		h, openErr := windows.CreateFile(
			p16,
			windows.READ_CONTROL,
			windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
			nil,
			windows.OPEN_EXISTING,
			windows.FILE_FLAG_BACKUP_SEMANTICS,
			0,
		)
		if openErr != nil {
			return openErr
		}
		defer windows.CloseHandle(h)
		var gErr error
		sd, gErr = windows.GetSecurityInfo(
			h,
			windows.SE_FILE_OBJECT,
			windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION,
		)
		return gErr
	})
	if err != nil {
		t.Fatalf("read security info for %q: %v", dir, err)
	}

	owner, _, err := sd.Owner()
	if err != nil {
		t.Fatalf("sd.Owner(%q): %v", dir, err)
	}
	ctrl, _, err := sd.Control()
	if err != nil {
		t.Fatalf("sd.Control(%q): %v", dir, err)
	}
	return sd.String(), owner, ctrl
}

func assertSystemOwnerAndProtectedDACL(t *testing.T, dir string) (string, windows.SECURITY_DESCRIPTOR_CONTROL) {
	t.Helper()
	sddl, owner, ctrl := readDirSDDLAndOwner(t, dir)
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		t.Fatal(err)
	}
	if !windows.EqualSid(owner, sysSID) {
		t.Errorf("%q owner = %s, want SYSTEM (%s)", dir, owner.String(), sysSID.String())
	}
	if ctrl&windows.SE_DACL_PROTECTED == 0 {
		t.Errorf("%q DACL is not protected (ctrl=%#x)", dir, ctrl)
	}
	return sddl, ctrl
}

func assertAdminOnlyDirSecurity(t *testing.T, dir string) {
	t.Helper()
	sddl, _ := assertSystemOwnerAndProtectedDACL(t, dir)
	if !strings.Contains(sddl, "(A;OICI;FA;;;SY)") && !strings.Contains(sddl, "(A;OICI;FA;;;SY)") {
		t.Errorf("%q SDDL missing SYSTEM full control: %s", dir, sddl)
	}
	if !strings.Contains(sddl, "(A;OICI;FA;;;BA)") && !strings.Contains(sddl, "(A;OICI;FA;;;BA)") {
		t.Errorf("%q SDDL missing Administrators full control: %s", dir, sddl)
	}
	if strings.Contains(sddl, ";BU)") || strings.Contains(sddl, ";WD)") || strings.Contains(sddl, ";AU)") {
		t.Errorf("%q SDDL contains unexpected non-admin principal: %s", dir, sddl)
	}
}

func assertParentDirSecurity(t *testing.T, dir string) {
	t.Helper()
	sddl, _ := assertSystemOwnerAndProtectedDACL(t, dir)
	if !strings.Contains(sddl, "(A;OICI;FA;;;SY)") && !strings.Contains(sddl, "(A;OICI;FA;;;SY)") {
		t.Errorf("%q SDDL missing SYSTEM full control: %s", dir, sddl)
	}
	if !strings.Contains(sddl, "(A;OICI;FA;;;BA)") && !strings.Contains(sddl, "(A;OICI;FA;;;BA)") {
		t.Errorf("%q SDDL missing Administrators full control: %s", dir, sddl)
	}
	if strings.Contains(sddl, ";BU)") || strings.Contains(sddl, ";WD)") {
		t.Errorf("%q SDDL contains unexpected Users/Everyone ACE: %s", dir, sddl)
	}
}

func assertAgentDirSecurity(t *testing.T, dir string, agentSID *windows.SID) {
	t.Helper()
	sddl, _ := assertSystemOwnerAndProtectedDACL(t, dir)
	if !strings.Contains(sddl, "(A;OICI;FA;;;SY)") && !strings.Contains(sddl, "(A;OICI;FA;;;SY)") {
		t.Errorf("%q SDDL missing SYSTEM full control: %s", dir, sddl)
	}
	if !strings.Contains(sddl, fmt.Sprintf("(A;OICI;FA;;;%s)", agentSID.String())) &&
		!strings.Contains(sddl, fmt.Sprintf("(A;OICI;FA;;;%s)", agentSID.String())) {
		t.Errorf("%q SDDL missing agent SID full control: %s", dir, sddl)
	}
	if strings.Contains(sddl, ";BA)") || strings.Contains(sddl, ";BU)") || strings.Contains(sddl, ";WD)") || strings.Contains(sddl, ";AU)") {
		t.Errorf("%q SDDL contains unexpected principal: %s", dir, sddl)
	}
}

func grantAdminAndSymlink(wsDir string, agentSID *windows.SID, target, linkPath string) error {
	// Temporarily restore agentDirSDDL after creating the symlink (requires write on wsDir as Admin).
	if err := setProtectedAdminSecurity(wsDir, fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;%s)", agentSID.String())); err != nil {
		return err
	}
	sErr := os.Symlink(target, linkPath)
	_ = setProtectedAgentDirSecurity(wsDir, agentSID)
	return sErr
}

func logonServiceUser(username, password string) (windows.Token, error) {
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		return 0, err
	}
	dom16, err := windows.UTF16PtrFromString(".")
	if err != nil {
		return 0, err
	}
	p16, err := windows.UTF16PtrFromString(password)
	if err != nil {
		return 0, err
	}
	var tok windows.Token
	r1, _, callErr := procLogonUserWPriv.Call(
		uintptr(unsafe.Pointer(u16)),
		uintptr(unsafe.Pointer(dom16)),
		uintptr(unsafe.Pointer(p16)),
		logon32LogonService,
		logon32ProviderDefault,
		uintptr(unsafe.Pointer(&tok)),
	)
	runtime.KeepAlive(u16)
	runtime.KeepAlive(dom16)
	runtime.KeepAlive(p16)
	if r1 == 0 {
		return 0, fmt.Errorf("LogonUserW(%s, LOGON32_LOGON_SERVICE): %w", username, callErr)
	}
	return tok, nil
}

func startChildAsToken(tok windows.Token, exePath, workDir string, extraEnv []string) (windows.ProcessInformation, error) {
	var pi windows.ProcessInformation
	args := []string{"-test.run=^TestPrivilegedWriteChild$"}
	cmdLine := quoteCmdLine(exePath, args)
	app16, err := windows.UTF16PtrFromString(exePath)
	if err != nil {
		return pi, err
	}
	cmd16, err := windows.UTF16PtrFromString(cmdLine)
	if err != nil {
		return pi, err
	}
	dir16, err := windows.UTF16PtrFromString(workDir)
	if err != nil {
		return pi, err
	}
	envBlock, err := buildEnvBlock(append(os.Environ(), extraEnv...))
	if err != nil {
		return pi, err
	}

	var si windows.StartupInfo
	si.Cb = uint32(unsafe.Sizeof(si))
	flags := uint32(windows.CREATE_UNICODE_ENVIRONMENT | createNoWindow)

	method := "CreateProcessAsUser"
	err = windows.CreateProcessAsUser(tok, app16, cmd16, nil, nil, false, flags, envBlock, dir16, &si, &pi)
	if err != nil && errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD) {
		method = "CreateProcessWithTokenW"
		r1, _, callErr := procCreateProcessWithTokenPriv.Call(
			uintptr(tok),
			0,
			uintptr(unsafe.Pointer(app16)),
			uintptr(unsafe.Pointer(cmd16)),
			uintptr(flags),
			uintptr(unsafe.Pointer(envBlock)),
			uintptr(unsafe.Pointer(dir16)),
			uintptr(unsafe.Pointer(&si)),
			uintptr(unsafe.Pointer(&pi)),
		)
		if r1 == 0 {
			err = callErr
		} else {
			err = nil
		}
	}
	runtime.KeepAlive(app16)
	runtime.KeepAlive(cmd16)
	runtime.KeepAlive(dir16)
	runtime.KeepAlive(envBlock)
	if err != nil {
		return pi, fmt.Errorf("%s(%s): %w", method, exePath, err)
	}
	return pi, nil
}

func runChildAsToken(tok windows.Token, exePath, workDir, reqFile, resFile string) error {
	pi, err := startChildAsToken(tok, exePath, workDir, []string{
		"TRELLIS_PRIVILEGED_WIN_REQ=" + reqFile,
		"TRELLIS_PRIVILEGED_WIN_RES=" + resFile,
	})
	if err != nil {
		return err
	}
	defer windows.CloseHandle(pi.Thread)
	defer windows.CloseHandle(pi.Process)

	st, err := windows.WaitForSingleObject(pi.Process, 30000)
	if err != nil {
		_ = windows.TerminateProcess(pi.Process, 1)
		return fmt.Errorf("WaitForSingleObject: %w", err)
	}
	if st != windows.WAIT_OBJECT_0 {
		_ = windows.TerminateProcess(pi.Process, 1)
		return fmt.Errorf("child timed out (wait status %d)", st)
	}
	var code uint32
	if err := windows.GetExitCodeProcess(pi.Process, &code); err != nil {
		return fmt.Errorf("GetExitCodeProcess: %w", err)
	}
	if code != 0 {
		return fmt.Errorf("child exited with code %d", code)
	}
	return nil
}

func quoteCmdLine(exe string, args []string) string {
	all := make([]string, 0, 1+len(args))
	all = append(all, windows.EscapeArg(exe))
	for _, a := range args {
		all = append(all, windows.EscapeArg(a))
	}
	return strings.Join(all, " ")
}

func buildEnvBlock(env []string) (*uint16, error) {
	var block []uint16
	for _, kv := range env {
		u16, err := windows.UTF16FromString(kv)
		if err != nil {
			return nil, err
		}
		block = append(block, u16...)
	}
	block = append(block, 0)
	return &block[0], nil
}

func copyTestExe(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

func assertArchiveContainsFile(t *testing.T, archivePath, wantEntry string) {
	t.Helper()
	f, err := os.Open(archivePath)
	if err != nil {
		t.Fatalf("open archive %q: %v", archivePath, err)
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("tar.Next: %v", err)
		}
		if hdr.Name == wantEntry {
			return
		}
	}
	t.Fatalf("archive %q missing entry %q", archivePath, wantEntry)
}

func randomHex(t *testing.T, nBytes int) string {
	t.Helper()
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		t.Fatalf("rand.Read: %v", err)
	}
	return hex.EncodeToString(b)
}

func enumerateAccountRights(sid *windows.SID) ([]string, error) {
	policy, err := openLSAPolicy()
	if err != nil {
		return nil, err
	}
	defer procLsaClose.Call(uintptr(policy))

	var rightsPtr *windows.NTUnicodeString
	var count uint32
	st, _, _ := procLsaEnumerateRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		uintptr(unsafe.Pointer(&rightsPtr)),
		uintptr(unsafe.Pointer(&count)),
	)
	if uint32(st) == statusObjNotFound {
		return nil, nil
	}
	if st != 0 {
		return nil, lsaStatusErr("LsaEnumerateAccountRights", st)
	}
	if rightsPtr != nil {
		defer procLsaFreeMemory.Call(uintptr(unsafe.Pointer(rightsPtr)))
	}
	if count == 0 || rightsPtr == nil {
		return nil, nil
	}
	items := unsafe.Slice(rightsPtr, count)
	out := make([]string, 0, len(items))
	for _, it := range items {
		if it.Buffer == nil || it.Length == 0 {
			continue
		}
		out = append(out, windows.UTF16ToString(unsafe.Slice(it.Buffer, it.Length/2)))
	}
	return out, nil
}

func setProtectedAdminSecurity(path, sddl string) error {
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return fmt.Errorf("accounts: SecurityDescriptorFromString(%s): %w", path, err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("accounts: extract DACL for %s: %v", path, err)
	}
	err = windows.SetNamedSecurityInfo(
		path,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil,
		nil,
		dacl,
		nil,
	)
	runtime.KeepAlive(sd)
	if err != nil {
		return fmt.Errorf("accounts: SetNamedSecurityInfo(%s): %w", path, err)
	}
	return nil
}
