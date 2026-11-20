//go:build e2e && privileged && windows

// Windows privileged helpers for specs/002-m1-one-node end-to-end acceptance tests.
package e2e_test

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/fence"
	"trellis.dev/core/internal/supervisor"
)

var (
	modWinNetapi32 = windows.NewLazySystemDLL("netapi32.dll")
	modWinAdvapi32 = windows.NewLazySystemDLL("advapi32.dll")
	modWinKernel32 = windows.NewLazySystemDLL("kernel32.dll")

	procWinNetUserAdd           = modWinNetapi32.NewProc("NetUserAdd")
	procWinNetUserDel           = modWinNetapi32.NewProc("NetUserDel")
	procWinNetUserGetLocalGroup = modWinNetapi32.NewProc("NetUserGetLocalGroups")
	procWinNetApiBufferFree     = modWinNetapi32.NewProc("NetApiBufferFree")

	procWinLsaOpenPolicy          = modWinAdvapi32.NewProc("LsaOpenPolicy")
	procWinLsaAddAccountRights    = modWinAdvapi32.NewProc("LsaAddAccountRights")
	procWinLsaRemoveAccountRights = modWinAdvapi32.NewProc("LsaRemoveAccountRights")
	procWinLsaEnumerateRights     = modWinAdvapi32.NewProc("LsaEnumerateAccountRights")
	procWinLsaFreeMemory          = modWinAdvapi32.NewProc("LsaFreeMemory")
	procWinLsaClose               = modWinAdvapi32.NewProc("LsaClose")
	procWinLsaNtStatusToWinError  = modWinAdvapi32.NewProc("LsaNtStatusToWinError")

	procWinAttachConsole = modWinKernel32.NewProc("AttachConsole")
	procWinFreeConsole   = modWinKernel32.NewProc("FreeConsole")

	e2ePipeSeq atomic.Uint64
)

const (
	winUserPrivUser        = 1
	winUfScript            = 0x0001
	winUfDontExpirePasswd  = 0x10000
	winNerrSuccess         = 0
	winNerrUserNotFound    = 2221
	winPolicyCreateAccount = 0x00000010
	winPolicyLookupNames   = 0x00000800
	winStatusObjNotFound   = 0xC0000034
)

type winUserInfo1 struct {
	Name        *uint16
	Password    *uint16
	PasswordAge uint32
	Priv        uint32
	HomeDir     *uint16
	Comment     *uint16
	Flags       uint32
	ScriptPath  *uint16
}

type winLocalGroupUsersInfo0 struct {
	Name *uint16
}

type serviceAccount struct {
	Name     string
	Password string
	UID      int
	GID      int
	SID      string
	Home     string
}

func requirePrivileged(t *testing.T) {
	t.Helper()
	tok := windows.GetCurrentProcessToken()
	if !tok.IsElevated() {
		t.Fatalf("privileged e2e suite requires elevated Administrator or LocalSystem")
	}
	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(adminSID); err == nil && ok {
			return
		}
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err == nil {
		if ok, err := windows.Token(0).IsMember(sysSID); err == nil && ok {
			return
		}
	}
	t.Fatalf("privileged e2e suite requires Administrator or LocalSystem membership")
}

func makeTempRoot(t *testing.T, prefix string) string {
	t.Helper()
	base := os.Getenv("ProgramData")
	if base == "" {
		base = os.TempDir()
	}
	dir, err := os.MkdirTemp(base, prefix)
	if err != nil {
		t.Fatalf("MkdirTemp(%s, %s): %v", base, prefix, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	setProtectedPathSDDL(t, dir, "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;AU)")
	return dir
}

func exeSuffix() string { return ".exe" }

func endpointFor(_ *testing.T, _, name string) string {
	return fmt.Sprintf(`\\.\pipe\trellis-test-e2e-%s-%d-%d`, name, os.Getpid(), e2ePipeSeq.Add(1))
}

func endpointFlag() string { return "--pipe" }

func dialEndpoint(ep string) (io.ReadWriteCloser, error) {
	var lastErr error
	deadline := time.Now().Add(5 * time.Second)
	for {
		f, err := os.OpenFile(ep, os.O_RDWR, 0)
		if err == nil {
			return f, nil
		}
		lastErr = err
		if os.IsNotExist(err) || time.Now().After(deadline) {
			return nil, lastErr
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func listenForPrincipal(_ *testing.T, ep string, svc serviceAccount) (api.Listener, error) {
	return api.ListenWithSID(ep, svc.SID)
}

func listenForAgent(_ *testing.T, ep string, ag accounts.Agent) (api.Listener, error) {
	sid, _, _, err := windows.LookupSID("", ag.OSUser)
	if err != nil {
		return nil, fmt.Errorf("LookupSID(%s): %w", ag.OSUser, err)
	}
	return api.ListenWithSID(ep, sid.String())
}

func ensureServiceUser(t *testing.T, rootDir string) serviceAccount {
	t.Helper()
	uname := "trellis-svc"
	if _, _, _, err := windows.LookupSID("", uname); err == nil {
		// Use a test-prefixed service account if trellis-svc already exists on the host
		// so we have its logon password and never touch a pre-existing installation user.
		uname = "trellis-test-svc"
	}

	pw, err := generateWinPassword(32)
	if err != nil {
		t.Fatalf("generateWinPassword: %v", err)
	}
	sid, err := createWinServiceAccount(uname, pw)
	if err != nil {
		t.Fatalf("createWinServiceAccount(%s): %v", uname, err)
	}
	t.Cleanup(func() {
		if delErr := deleteWinAccount(uname, sid); delErr != nil {
			t.Errorf("cleanup deleteWinAccount(%s): %v", uname, delErr)
		}
	})

	svcHome := filepath.Join(rootDir, uname+"-home")
	svc := serviceAccount{
		Name:     uname,
		Password: pw,
		SID:      sid.String(),
		Home:     svcHome,
	}
	prepareDirForUser(t, svcHome, svc)
	return svc
}

func prepareDirForUser(t *testing.T, dir string, svc serviceAccount) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatalf("MkdirAll(%s): %v", dir, err)
	}
	setProtectedPathSDDL(t, dir, fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;%s)", svc.SID))
}

func prepareAuxBundlePermissions(t *testing.T, rootDir string, svc serviceAccount) {
	t.Helper()
	dirSDDL := fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FRFX;;;%s)", svc.SID)
	fileSDDL := fmt.Sprintf("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;%s)", svc.SID)
	err := filepath.WalkDir(rootDir, func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return setPathSDDL(p, dirSDDL)
		}
		return setPathSDDL(p, fileSDDL)
	})
	if err != nil {
		t.Fatalf("prepareAuxBundlePermissions(%s): %v", rootDir, err)
	}
}

func prepareExecutableForAgent(t *testing.T, dstDir, srcExe string, ag accounts.Agent) string {
	t.Helper()
	sid, _, _, err := windows.LookupSID("", ag.OSUser)
	if err != nil {
		t.Fatalf("LookupSID(%s): %v", ag.OSUser, err)
	}
	if err := os.MkdirAll(dstDir, 0o700); err != nil {
		t.Fatal(err)
	}
	setProtectedPathSDDL(t, dstDir, fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;%s)", sid.String()))
	dst := filepath.Join(dstDir, "trellis-e2e-child.exe")
	copyBinaryFile(t, srcExe, dst, 0o755)
	setProtectedPathSDDL(t, dst, fmt.Sprintf("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;%s)", sid.String()))
	return dst
}

func verifyAgentOSAccount(t *testing.T, ag accounts.Agent) {
	t.Helper()
	sid, _, _, err := windows.LookupSID("", ag.OSUser)
	if err != nil {
		t.Fatalf("LookupSID(%s): %v", ag.OSUser, err)
	}
	u16, err := windows.UTF16PtrFromString(ag.OSUser)
	if err != nil {
		t.Fatal(err)
	}
	if inAdmin, err := winUserInAdministrators(u16); err != nil {
		t.Fatalf("winUserInAdministrators(%s): %v", ag.OSUser, err)
	} else if inAdmin {
		t.Fatalf("agent user %s is unexpectedly in Administrators", ag.OSUser)
	}

	rights, err := winEnumerateAccountRights(sid)
	if err != nil {
		t.Fatalf("winEnumerateAccountRights(%s): %v", ag.OSUser, err)
	}
	rightSet := make(map[string]bool, len(rights))
	for _, r := range rights {
		rightSet[r] = true
	}
	for _, want := range []string{
		"SeServiceLogonRight",
		"SeDenyInteractiveLogonRight",
		"SeDenyRemoteInteractiveLogonRight",
		"SeDenyNetworkLogonRight",
	} {
		if !rightSet[want] {
			t.Fatalf("agent user %s missing LSA right %q (got %v)", ag.OSUser, want, rights)
		}
	}

	assertAgentProtectedDir(t, ag.Home, sid)
	assertAgentProtectedDir(t, ag.Workspace, sid)
}

func assertAgentProtectedDir(t *testing.T, dir string, agentSID *windows.SID) {
	t.Helper()
	p16, err := windows.UTF16PtrFromString(dir)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(
		p16,
		windows.READ_CONTROL,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS,
		0,
	)
	if err != nil {
		t.Fatalf("CreateFile(%s): %v", dir, err)
	}
	defer windows.CloseHandle(h)

	sd, err := windows.GetSecurityInfo(h, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatalf("GetSecurityInfo(%s): %v", dir, err)
	}
	owner, _, err := sd.Owner()
	if err != nil {
		t.Fatalf("sd.Owner(%s): %v", dir, err)
	}
	sysSID, _ := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if !windows.EqualSid(owner, sysSID) {
		t.Fatalf("%q owner = %s, want SYSTEM", dir, owner.String())
	}
	ctrl, _, err := sd.Control()
	if err != nil {
		t.Fatalf("sd.Control(%s): %v", dir, err)
	}
	if ctrl&windows.SE_DACL_PROTECTED == 0 {
		t.Fatalf("%q DACL is not protected", dir)
	}
	sddl := sd.String()
	if !strings.Contains(sddl, fmt.Sprintf("(A;OICI;FA;;;%s)", agentSID.String())) {
		t.Fatalf("%q SDDL missing agent SID FA: %s", dir, sddl)
	}
	if strings.Contains(sddl, ";BA)") || strings.Contains(sddl, ";BU)") || strings.Contains(sddl, ";WD)") || strings.Contains(sddl, ";AU)") {
		t.Fatalf("%q SDDL contains unexpected principal: %s", dir, sddl)
	}
}

func verifyUserRemoved(t *testing.T, osUser string) {
	t.Helper()
	if _, _, _, err := windows.LookupSID("", osUser); err == nil {
		t.Fatalf("OS user %s still exists after removal", osUser)
	}
}

func verifyProcessRunsAs(t *testing.T, pid int, osUser string, svc serviceAccount) {
	t.Helper()
	wantSID := svc.SID
	if osUser != svc.Name {
		sid, _, _, err := windows.LookupSID("", osUser)
		if err != nil {
			t.Fatalf("LookupSID(%s): %v", osUser, err)
		}
		wantSID = sid.String()
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		t.Fatalf("OpenProcess(%d): %v", pid, err)
	}
	defer windows.CloseHandle(h)

	var tok windows.Token
	if err := windows.OpenProcessToken(h, windows.TOKEN_QUERY, &tok); err != nil {
		t.Fatalf("OpenProcessToken(%d): %v", pid, err)
	}
	defer tok.Close()

	tu, err := tok.GetTokenUser()
	if err != nil {
		t.Fatalf("GetTokenUser(%d): %v", pid, err)
	}
	if got := tu.User.Sid.String(); !strings.EqualFold(got, wantSID) {
		t.Fatalf("pid %d token SID = %s, want %s (%s)", pid, got, wantSID, osUser)
	}
}

func verifyPeerIdentity(peer api.Peer, launch *supervisor.Launch, svc serviceAccount, ag *accounts.Agent) error {
	if peer.PID != launch.PID {
		return fmt.Errorf("peer.PID=%d != launch.PID=%d", peer.PID, launch.PID)
	}
	wantSID := svc.SID
	if ag != nil {
		sid, _, _, err := windows.LookupSID("", ag.OSUser)
		if err != nil {
			return fmt.Errorf("LookupSID(%s): %w", ag.OSUser, err)
		}
		wantSID = sid.String()
	}
	if !strings.EqualFold(peer.SID, wantSID) {
		return fmt.Errorf("peer.SID=%q != want %q", peer.SID, wantSID)
	}
	return nil
}

func serviceEnv(nodeExe string, svc serviceAccount, endpoint string) []string {
	tmpDir := filepath.Join(svc.Home, "tmp")
	_ = os.MkdirAll(tmpDir, 0o700)
	_ = setPathSDDL(tmpDir, fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;%s)", svc.SID))

	sysRoot := os.Getenv("SystemRoot")
	if sysRoot == "" {
		sysRoot = `C:\Windows`
	}
	comSpec := os.Getenv("ComSpec")
	if comSpec == "" {
		comSpec = filepath.Join(sysRoot, "System32", "cmd.exe")
	}
	return []string{
		"SystemRoot=" + sysRoot,
		"ComSpec=" + comSpec,
		"PATH=" + filepath.Dir(nodeExe) + ";" + filepath.Join(sysRoot, "System32"),
		"USERPROFILE=" + svc.Home,
		"TEMP=" + tmpDir,
		"TMP=" + tmpDir,
		"TRELLIS_CORE_SOCKET=" + endpoint,
	}
}

func agentEnv(extra ...string) []string {
	sysRoot := os.Getenv("SystemRoot")
	if sysRoot == "" {
		sysRoot = `C:\Windows`
	}
	env := []string{
		"SystemRoot=" + sysRoot,
		"PATH=" + filepath.Join(sysRoot, "System32"),
	}
	return append(env, extra...)
}

func agentCredential(mgr *accounts.Manager, name string) (string, error) {
	return mgr.Credential(name)
}

func agentUserRange(t *testing.T, ag accounts.Agent, slot int) userFenceTarget {
	t.Helper()
	sid, err := fence.LookupUserSID(ag.OSUser)
	if err != nil {
		t.Fatalf("fence.LookupUserSID(%s): %v", ag.OSUser, err)
	}
	return userFenceTarget{
		Name: ag.Name,
		SID:  sid,
		Slot: slot,
	}
}

func isExpectedWriteDenial(err error) bool {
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

func isKnownOutsideGap(p string) bool {
	return strings.EqualFold(p, `C:\Users\Public\trellis-probe`)
}

func outsidePathForOS(e accounts.OutsidePathEntry) string { return e.Windows }

func hardlinkTargetPath() string { return `C:\Windows\System32\drivers\etc\hosts` }

type managedProc struct {
	cmd    *exec.Cmd
	job    windows.Handle
	stdout *syncBuf
	stderr *syncBuf
	done   chan error
	once   sync.Once
}

func startManagedProc(t *testing.T, exe string, args []string) *managedProc {
	t.Helper()
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		t.Fatalf("CreateJobObject: %v", err)
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		job,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		_ = windows.CloseHandle(job)
		t.Fatalf("SetInformationJobObject: %v", err)
	}

	cmd := exec.Command(exe, args...)
	stdout := &syncBuf{}
	stderr := &syncBuf{}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.SysProcAttr = &windows.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP}
	if err := cmd.Start(); err != nil {
		_ = windows.CloseHandle(job)
		t.Fatalf("start %s: %v", exe, err)
	}
	if h, openErr := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid)); openErr == nil {
		_ = windows.AssignProcessToJobObject(job, h)
		_ = windows.CloseHandle(h)
	}
	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
	}()
	p := &managedProc{cmd: cmd, job: job, stdout: stdout, stderr: stderr, done: done}
	t.Cleanup(func() { p.stop() })
	return p
}

func (p *managedProc) stop() {
	p.once.Do(func() {
		if p.cmd.Process != nil {
			pid := uint32(p.cmd.Process.Pid)
			if windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, pid) != nil {
				if r, _, _ := procWinAttachConsole.Call(uintptr(pid)); r != 0 {
					_ = windows.GenerateConsoleCtrlEvent(windows.CTRL_BREAK_EVENT, pid)
					_, _, _ = procWinFreeConsole.Call()
				}
			}
		}
		select {
		case <-p.done:
			if p.job != 0 {
				_ = windows.CloseHandle(p.job)
				p.job = 0
			}
			return
		case <-time.After(4 * time.Second):
		}
		if p.job != 0 {
			_ = windows.TerminateJobObject(p.job, 0)
			_ = windows.CloseHandle(p.job)
			p.job = 0
		}
		if p.cmd.Process != nil {
			_ = p.cmd.Process.Kill()
		}
		select {
		case <-p.done:
		case <-time.After(5 * time.Second):
		}
	})
}

func (p *managedProc) stdoutString() string { return p.stdout.String() }
func (p *managedProc) stderrString() string { return p.stderr.String() }

func (p *managedProc) waitExit(timeout time.Duration) (error, bool) {
	select {
	case err := <-p.done:
		return err, true
	case <-time.After(timeout):
		return nil, false
	}
}

func runChildAsAgent(ctx context.Context, l *supervisor.Launcher, exePath string, ag accounts.Agent, password, workDir string, env []string) (string, int, error) {
	if l == nil {
		l = supervisor.NewLauncher()
	}
	var stdout, stderr syncBuf
	launch, err := l.Launch(ctx, supervisor.Spec{
		Principal: "agent:" + ag.Name,
		Kind:      supervisor.KindAgent,
		OSUser:    ag.OSUser,
		Password:  password,
		Exe:       exePath,
		Args:      []string{"-test.run=^TestE2EChild$"},
		Env:       env,
		Dir:       workDir,
		Stdout:    &stdout,
		Stderr:    &stderr,
	})
	if err != nil {
		return "", -1, err
	}
	ch, err := l.Watch(launch.ID)
	if err != nil {
		_ = l.Signal(launch.ID, supervisor.SignalKill)
		return "", -1, err
	}
	select {
	case ev := <-ch:
		return stdout.String() + "\n" + stderr.String(), ev.ExitCode, ev.Err
	case <-ctx.Done():
		_ = l.Signal(launch.ID, supervisor.SignalKill)
		<-ch
		return stdout.String() + "\n" + stderr.String(), -1, ctx.Err()
	}
}

func setProtectedPathSDDL(t *testing.T, p, sddl string) {
	t.Helper()
	if err := setPathSDDL(p, sddl); err != nil {
		t.Fatalf("setPathSDDL(%s): %v", p, err)
	}
}

func setPathSDDL(p, sddl string) error {
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return fmt.Errorf("SecurityDescriptorFromString(%s): %w", p, err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("extract DACL(%s): %v", p, err)
	}
	err = windows.SetNamedSecurityInfo(
		p,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil,
		nil,
		dacl,
		nil,
	)
	runtime.KeepAlive(sd)
	return err
}

func generateWinPassword(length int) (string, error) {
	const (
		upper  = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
		lower  = "abcdefghijklmnopqrstuvwxyz"
		digits = "0123456789"
		syms   = "!@#%^&*-_=+"
		all    = upper + lower + digits + syms
	)
	classes := []string{upper, lower, digits, syms}
	buf := make([]byte, length)
	randIdx := func(n int) (int, error) {
		v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
		if err != nil {
			return 0, err
		}
		return int(v.Int64()), nil
	}
	for i, cls := range classes {
		idx, err := randIdx(len(cls))
		if err != nil {
			return "", err
		}
		buf[i] = cls[idx]
	}
	for i := len(classes); i < length; i++ {
		idx, err := randIdx(len(all))
		if err != nil {
			return "", err
		}
		buf[i] = all[idx]
	}
	for i := length - 1; i > 0; i-- {
		j, err := randIdx(i + 1)
		if err != nil {
			return "", err
		}
		buf[i], buf[j] = buf[j], buf[i]
	}
	return string(buf), nil
}

func createWinServiceAccount(username, password string) (*windows.SID, error) {
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		return nil, err
	}
	p16, err := windows.UTF16PtrFromString(password)
	if err != nil {
		return nil, err
	}
	c16, err := windows.UTF16PtrFromString("Trellis e2e service account")
	if err != nil {
		return nil, err
	}
	_ = winNetUserDel(u16)

	ui := winUserInfo1{
		Name:     u16,
		Password: p16,
		Priv:     winUserPrivUser,
		Comment:  c16,
		Flags:    winUfScript | winUfDontExpirePasswd,
	}
	var parmErr uint32
	r0, _, _ := procWinNetUserAdd.Call(0, 1, uintptr(unsafe.Pointer(&ui)), uintptr(unsafe.Pointer(&parmErr)))
	runtime.KeepAlive(u16)
	runtime.KeepAlive(p16)
	runtime.KeepAlive(c16)
	runtime.KeepAlive(&ui)
	if r0 != winNerrSuccess {
		return nil, fmt.Errorf("NetUserAdd(%s): neterr=%d parmErr=%d (%w)", username, r0, parmErr, windows.Errno(r0))
	}

	sid, _, _, err := windows.LookupSID("", username)
	if err != nil {
		_ = winNetUserDel(u16)
		return nil, err
	}
	if inAdmin, err := winUserInAdministrators(u16); err != nil {
		_ = winNetUserDel(u16)
		return nil, err
	} else if inAdmin {
		_ = winNetUserDel(u16)
		return nil, fmt.Errorf("user %s unexpectedly in Administrators", username)
	}
	rights := []string{
		"SeServiceLogonRight",
		"SeDenyInteractiveLogonRight",
		"SeDenyRemoteInteractiveLogonRight",
		"SeDenyNetworkLogonRight",
	}
	if err := winAddAccountRights(sid, rights); err != nil {
		_ = winNetUserDel(u16)
		return nil, err
	}
	return sid, nil
}

func deleteWinAccount(username string, sid *windows.SID) error {
	var errsOut []string
	if sid != nil {
		if err := winRemoveAllAccountRights(sid); err != nil {
			errsOut = append(errsOut, err.Error())
		}
	}
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		errsOut = append(errsOut, err.Error())
	} else if err := winNetUserDel(u16); err != nil {
		errsOut = append(errsOut, err.Error())
	}
	if len(errsOut) > 0 {
		return fmt.Errorf("%s", strings.Join(errsOut, "; "))
	}
	return nil
}

func winNetUserDel(u16 *uint16) error {
	r0, _, _ := procWinNetUserDel.Call(0, uintptr(unsafe.Pointer(u16)))
	if r0 == winNerrSuccess || r0 == winNerrUserNotFound {
		return nil
	}
	return fmt.Errorf("NetUserDel: neterr=%d (%w)", r0, windows.Errno(r0))
}

func winUserInAdministrators(u16 *uint16) (bool, error) {
	var buf *byte
	var entriesRead, totalEntries uint32
	r0, _, _ := procWinNetUserGetLocalGroup.Call(
		0,
		uintptr(unsafe.Pointer(u16)),
		0,
		0,
		uintptr(unsafe.Pointer(&buf)),
		0xFFFFFFFF,
		uintptr(unsafe.Pointer(&entriesRead)),
		uintptr(unsafe.Pointer(&totalEntries)),
	)
	if buf != nil {
		defer procWinNetApiBufferFree.Call(uintptr(unsafe.Pointer(buf)))
	}
	if r0 != winNerrSuccess {
		return false, fmt.Errorf("NetUserGetLocalGroups: neterr=%d (%w)", r0, windows.Errno(r0))
	}
	if entriesRead == 0 || buf == nil {
		return false, nil
	}
	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return false, err
	}
	adminName, _, _, err := adminSID.LookupAccount("")
	if err != nil {
		adminName = "Administrators"
	}
	items := unsafe.Slice((*winLocalGroupUsersInfo0)(unsafe.Pointer(buf)), entriesRead)
	for _, it := range items {
		if it.Name == nil {
			continue
		}
		name := windows.UTF16PtrToString(it.Name)
		if strings.EqualFold(name, adminName) || strings.EqualFold(name, "Administrators") {
			return true, nil
		}
	}
	return false, nil
}

func winOpenLSAPolicy() (windows.Handle, error) {
	var oa windows.OBJECT_ATTRIBUTES
	oa.Length = uint32(unsafe.Sizeof(oa))
	var policy windows.Handle
	st, _, _ := procWinLsaOpenPolicy.Call(
		0,
		uintptr(unsafe.Pointer(&oa)),
		uintptr(winPolicyCreateAccount|winPolicyLookupNames),
		uintptr(unsafe.Pointer(&policy)),
	)
	if st != 0 {
		return 0, winLsaErr("LsaOpenPolicy", st)
	}
	return policy, nil
}

func winAddAccountRights(sid *windows.SID, rights []string) error {
	policy, err := winOpenLSAPolicy()
	if err != nil {
		return err
	}
	defer procWinLsaClose.Call(uintptr(policy))

	ntRights := make([]windows.NTUnicodeString, len(rights))
	keep := make([]*windows.NTUnicodeString, len(rights))
	for i, r := range rights {
		u, err := windows.NewNTUnicodeString(r)
		if err != nil {
			return err
		}
		ntRights[i] = *u
		keep[i] = u
	}
	st, _, _ := procWinLsaAddAccountRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		uintptr(unsafe.Pointer(&ntRights[0])),
		uintptr(len(ntRights)),
	)
	runtime.KeepAlive(keep)
	runtime.KeepAlive(ntRights)
	if st != 0 {
		return winLsaErr("LsaAddAccountRights", st)
	}
	return nil
}

func winRemoveAllAccountRights(sid *windows.SID) error {
	policy, err := winOpenLSAPolicy()
	if err != nil {
		return err
	}
	defer procWinLsaClose.Call(uintptr(policy))

	st, _, _ := procWinLsaRemoveAccountRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		1,
		0,
		0,
	)
	if st != 0 && uint32(st) != winStatusObjNotFound {
		return winLsaErr("LsaRemoveAccountRights", st)
	}
	return nil
}

func winEnumerateAccountRights(sid *windows.SID) ([]string, error) {
	policy, err := winOpenLSAPolicy()
	if err != nil {
		return nil, err
	}
	defer procWinLsaClose.Call(uintptr(policy))

	var rightsPtr *windows.NTUnicodeString
	var count uint32
	st, _, _ := procWinLsaEnumerateRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		uintptr(unsafe.Pointer(&rightsPtr)),
		uintptr(unsafe.Pointer(&count)),
	)
	if uint32(st) == winStatusObjNotFound {
		return nil, nil
	}
	if st != 0 {
		return nil, winLsaErr("LsaEnumerateAccountRights", st)
	}
	if rightsPtr != nil {
		defer procWinLsaFreeMemory.Call(uintptr(unsafe.Pointer(rightsPtr)))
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

func winLsaErr(op string, status uintptr) error {
	winErr, _, _ := procWinLsaNtStatusToWinError.Call(status)
	return fmt.Errorf("%s: ntstatus=0x%08x winerr=%d (%w)", op, uint32(status), uint32(winErr), windows.Errno(winErr))
}
