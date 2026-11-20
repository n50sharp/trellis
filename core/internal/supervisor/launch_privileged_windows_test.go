//go:build windows && privileged

package supervisor

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

var (
	modPrivNetapi32 = windows.NewLazySystemDLL("netapi32.dll")
	modPrivAdvapi32 = windows.NewLazySystemDLL("advapi32.dll")

	procPrivNetUserAdd             = modPrivNetapi32.NewProc("NetUserAdd")
	procPrivNetUserDel             = modPrivNetapi32.NewProc("NetUserDel")
	procPrivNetUserGetLocalGroup   = modPrivNetapi32.NewProc("NetUserGetLocalGroups")
	procPrivNetApiBufferFree       = modPrivNetapi32.NewProc("NetApiBufferFree")
	procPrivCreateProcessWithToken = modPrivAdvapi32.NewProc("CreateProcessWithTokenW")

	procPrivLsaOpenPolicy          = modPrivAdvapi32.NewProc("LsaOpenPolicy")
	procPrivLsaAddAccountRights    = modPrivAdvapi32.NewProc("LsaAddAccountRights")
	procPrivLsaRemoveAccountRights = modPrivAdvapi32.NewProc("LsaRemoveAccountRights")
	procPrivLsaClose               = modPrivAdvapi32.NewProc("LsaClose")
	procPrivLsaNtStatusToWinError  = modPrivAdvapi32.NewProc("LsaNtStatusToWinError")
)

const (
	privUserPrivUser        = 1
	privUfScript            = 0x0001
	privUfDontExpirePasswd  = 0x10000
	privNerrSuccess         = 0
	privNerrUserNotFound    = 2221
	privPolicyCreateAccount = 0x00000010
	privPolicyLookupNames   = 0x00000800
)

type privUserInfo1 struct {
	Name        *uint16
	Password    *uint16
	PasswordAge uint32
	Priv        uint32
	HomeDir     *uint16
	Comment     *uint16
	Flags       uint32
	ScriptPath  *uint16
}

type privLocalGroupUsersInfo0 struct {
	Name *uint16
}

func TestPrivilegedWindowsLaunchAsThrowawayUser(t *testing.T) {
	var rnd [3]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		t.Fatalf("rand.Read: %v", err)
	}
	// Keep username <= 20 chars for Windows SAM account name limit.
	username := "trellis-test-" + hex.EncodeToString(rnd[:])
	pw, err := generateTestPassword(32)
	if err != nil {
		t.Fatalf("generateTestPassword: %v", err)
	}

	sid, err := createThrowawayUser(username, pw)
	if err != nil {
		t.Fatalf("createThrowawayUser(%s): %v", username, err)
	}
	t.Cleanup(func() {
		if delErr := deleteThrowawayUser(username, sid); delErr != nil {
			t.Errorf("cleanup deleteThrowawayUser(%s): %v", username, delErr)
		}
	})

	workDir := prepareUserAccessibleDir(t, username, sid)

	w := openTestLedger(t)
	l := NewLauncher(WithLedger(w))

	var stdout syncBuffer
	var stderr syncBuffer
	spec := Spec{
		Principal: "agent:" + username,
		Kind:      KindAgent,
		OSUser:    username,
		Password:  pw,
		Exe:       "whoami.exe",
		Env: []string{
			"SystemRoot=" + os.Getenv("SystemRoot"),
			"PATH=" + filepath.Join(os.Getenv("SystemRoot"), "System32"),
		},
		Dir:    workDir,
		Stdout: &stdout,
		Stderr: &stderr,
		Caps: Caps{
			MemBytes: 128 * 1024 * 1024,
			Procs:    8,
		},
	}

	// First try the real production CreateProcessAsUser path (no seclogon fallback).
	launch, err := l.Launch(context.Background(), spec)
	if err != nil {
		// Outside LocalSystem/TrellisBoot, an interactive elevated Administrator lacks
		// SeAssignPrimaryTokenPrivilege and production must reject with E_FORBIDDEN rather
		// than silently falling back to seclogon.
		assertErrCode(t, err, errs.E_FORBIDDEN)
		t.Logf("CreateProcessAsUser rejected without SeAssignPrimaryTokenPrivilege (%v); "+
			"installing _test.go-only CreateProcessWithTokenW hook to verify LogonUser + Job Object + whoami. "+
			"Gap: cross-user CreateProcessAsUser + PROC_THREAD_ATTRIBUTE_HANDLE_LIST requires LocalSystem.", err)

		installTestCreateProcessWithTokenHook(t)
		stdout = syncBuffer{}
		stderr = syncBuffer{}
		launch, err = l.Launch(context.Background(), spec)
		if err != nil {
			t.Fatalf("Launch(%s) with test hook: %v", username, err)
		}
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, SignalKill) })

	watchCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("Watch(%s): %v", launch.ID, err)
	}
	select {
	case ev := <-watchCh:
		if ev.ExitCode != 0 {
			t.Fatalf("whoami exit=%d (stderr=%q)", ev.ExitCode, stderr.String())
		}
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for whoami")
	}

	out := strings.TrimSpace(stdout.String())
	if !strings.Contains(strings.ToLower(out), strings.ToLower(username)) {
		t.Fatalf("whoami output %q does not name %q (stderr=%q)", out, username, stderr.String())
	}

	// Verify password never appears in launch records or ledger events.
	evs := readLedgerEvents(t, w)
	for _, ev := range evs {
		if strings.Contains(string(ev.Payload), pw) {
			t.Fatalf("password leaked into ledger event %s", ev.Kind)
		}
	}

	// Verify parent inheritable handles (e.g. an open exclusive file handle marked
	// HANDLE_FLAG_INHERIT) are not leaked into the child under the active cross-user
	// launch path (CreateProcessAsUser under LocalSystem, or the _test.go hook on Admin).
	t.Run("HandleIsolation", func(t *testing.T) {
		selfExe, err := os.Executable()
		if err != nil {
			t.Fatalf("os.Executable: %v", err)
		}
		stagedExe := filepath.Join(workDir, "supervisor-helper.exe")
		if err := copyTestBinary(selfExe, stagedExe); err != nil {
			t.Fatalf("copyTestBinary: %v", err)
		}

		canaryPath := filepath.Join(t.TempDir(), "inheritable-canary.txt")
		canary16, err := windows.UTF16PtrFromString(canaryPath)
		if err != nil {
			t.Fatalf("UTF16PtrFromString: %v", err)
		}
		sa := windows.SecurityAttributes{
			Length:        uint32(unsafe.Sizeof(windows.SecurityAttributes{})),
			InheritHandle: 1,
		}
		canaryH, err := windows.CreateFile(
			canary16,
			windows.GENERIC_READ|windows.GENERIC_WRITE,
			0, // exclusive; no FILE_SHARE_DELETE so os.Remove fails if child inherits it
			&sa,
			windows.CREATE_ALWAYS,
			windows.FILE_ATTRIBUTE_NORMAL,
			0,
		)
		runtime.KeepAlive(canary16)
		if err != nil {
			t.Fatalf("CreateFile(canary): %v", err)
		}
		defer func() {
			if canaryH != 0 {
				_ = windows.CloseHandle(canaryH)
			}
		}()

		child, err := l.Launch(context.Background(), Spec{
			Principal: "agent:" + username + "-handles",
			Kind:      KindAgent,
			OSUser:    username,
			Password:  pw,
			Exe:       stagedExe,
			Args:      []string{"-test.run=^TestWindowsHelperProcess$"},
			Env: []string{
				"TRELLIS_WIN_HELPER_MODE=sleep",
				"SystemRoot=" + os.Getenv("SystemRoot"),
			},
			Dir: workDir,
		})
		if err != nil {
			t.Fatalf("Launch(HandleIsolation): %v", err)
		}
		watchISO, err := l.Watch(child.ID)
		if err != nil {
			_ = l.Signal(child.ID, SignalKill)
			t.Fatalf("Watch(HandleIsolation): %v", err)
		}
		t.Cleanup(func() {
			_ = l.Signal(child.ID, SignalKill)
			select {
			case <-watchISO:
			case <-time.After(5 * time.Second):
			}
		})

		if _, ok := l.Lookup(child.PID); !ok {
			t.Fatalf("Lookup(%d) = false while child should be running", child.PID)
		}

		_ = windows.CloseHandle(canaryH)
		canaryH = 0

		if err := os.Remove(canaryPath); err != nil {
			t.Fatalf("os.Remove(canary) failed while child alive (handle leaked?): %v", err)
		}
	})
}

func copyTestBinary(src, dst string) error {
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

func prepareUserAccessibleDir(t *testing.T, name string, sid *windows.SID) string {
	t.Helper()
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	dir := filepath.Join(base, name)
	_ = os.RemoveAll(dir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatalf("MkdirAll(%s): %v", dir, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	sddl := fmt.Sprintf("D:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)(A;OICI;GA;;;%s)", sid.String())
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		t.Fatalf("SecurityDescriptorFromString: %v", err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		t.Fatalf("extract DACL: %v", err)
	}
	err = windows.SetNamedSecurityInfo(
		dir,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil,
		nil,
		dacl,
		nil,
	)
	runtime.KeepAlive(sd)
	if err != nil {
		t.Fatalf("SetNamedSecurityInfo(%s): %v", dir, err)
	}
	return dir
}

func generateTestPassword(length int) (string, error) {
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

func createThrowawayUser(username, password string) (*windows.SID, error) {
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		return nil, err
	}
	p16, err := windows.UTF16PtrFromString(password)
	if err != nil {
		return nil, err
	}
	comment16, err := windows.UTF16PtrFromString("Trellis supervisor temporary test account")
	if err != nil {
		return nil, err
	}

	_ = privNetUserDel(u16)

	ui := privUserInfo1{
		Name:     u16,
		Password: p16,
		Priv:     privUserPrivUser,
		Comment:  comment16,
		Flags:    privUfScript | privUfDontExpirePasswd,
	}
	var parmErr uint32
	r0, _, _ := procPrivNetUserAdd.Call(0, 1, uintptr(unsafe.Pointer(&ui)), uintptr(unsafe.Pointer(&parmErr)))
	runtime.KeepAlive(u16)
	runtime.KeepAlive(p16)
	runtime.KeepAlive(comment16)
	runtime.KeepAlive(&ui)
	if r0 != privNerrSuccess {
		return nil, fmt.Errorf("NetUserAdd(%s): neterr=%d parmErr=%d (%w)", username, r0, parmErr, windows.Errno(r0))
	}

	sid, _, _, err := windows.LookupSID("", username)
	if err != nil {
		_ = privNetUserDel(u16)
		return nil, fmt.Errorf("LookupSID(%s): %w", username, err)
	}
	if inAdmin, err := privUserInAdministrators(u16); err != nil {
		_ = privNetUserDel(u16)
		return nil, err
	} else if inAdmin {
		_ = privNetUserDel(u16)
		return nil, fmt.Errorf("user %s unexpectedly in Administrators", username)
	}

	rights := []string{
		"SeServiceLogonRight",
		"SeDenyInteractiveLogonRight",
		"SeDenyRemoteInteractiveLogonRight",
	}
	if err := privAddAccountRights(sid, rights); err != nil {
		_ = privNetUserDel(u16)
		return nil, fmt.Errorf("LsaAddAccountRights(%s): %w", username, err)
	}
	return sid, nil
}

func deleteThrowawayUser(username string, sid *windows.SID) error {
	var errsOut []string
	if sid != nil {
		if err := privRemoveAllAccountRights(sid); err != nil {
			errsOut = append(errsOut, err.Error())
		}
	}
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		errsOut = append(errsOut, err.Error())
	} else if err := privNetUserDel(u16); err != nil {
		errsOut = append(errsOut, err.Error())
	}
	if len(errsOut) > 0 {
		return fmt.Errorf("%s", strings.Join(errsOut, "; "))
	}
	return nil
}

func privNetUserDel(u16 *uint16) error {
	r0, _, _ := procPrivNetUserDel.Call(0, uintptr(unsafe.Pointer(u16)))
	if r0 == privNerrSuccess || r0 == privNerrUserNotFound {
		return nil
	}
	return fmt.Errorf("NetUserDel: neterr=%d (%w)", r0, windows.Errno(r0))
}

func privUserInAdministrators(u16 *uint16) (bool, error) {
	var buf *byte
	var entriesRead, totalEntries uint32
	r0, _, _ := procPrivNetUserGetLocalGroup.Call(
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
		defer procPrivNetApiBufferFree.Call(uintptr(unsafe.Pointer(buf)))
	}
	if r0 != privNerrSuccess {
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
	items := unsafe.Slice((*privLocalGroupUsersInfo0)(unsafe.Pointer(buf)), entriesRead)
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

func privOpenLSAPolicy() (windows.Handle, error) {
	var oa windows.OBJECT_ATTRIBUTES
	oa.Length = uint32(unsafe.Sizeof(oa))
	var policy windows.Handle
	st, _, _ := procPrivLsaOpenPolicy.Call(
		0,
		uintptr(unsafe.Pointer(&oa)),
		uintptr(privPolicyCreateAccount|privPolicyLookupNames),
		uintptr(unsafe.Pointer(&policy)),
	)
	if st != 0 {
		return 0, privLsaStatusErr("LsaOpenPolicy", st)
	}
	return policy, nil
}

func privAddAccountRights(sid *windows.SID, rights []string) error {
	policy, err := privOpenLSAPolicy()
	if err != nil {
		return err
	}
	defer procPrivLsaClose.Call(uintptr(policy))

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
	st, _, _ := procPrivLsaAddAccountRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		uintptr(unsafe.Pointer(&ntRights[0])),
		uintptr(len(ntRights)),
	)
	runtime.KeepAlive(keep)
	runtime.KeepAlive(ntRights)
	if st != 0 {
		return privLsaStatusErr("LsaAddAccountRights", st)
	}
	return nil
}

func privRemoveAllAccountRights(sid *windows.SID) error {
	policy, err := privOpenLSAPolicy()
	if err != nil {
		return err
	}
	defer procPrivLsaClose.Call(uintptr(policy))

	st, _, _ := procPrivLsaRemoveAccountRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		1,
		0,
		0,
	)
	if st != 0 && uint32(st) != 0xC0000034 {
		return privLsaStatusErr("LsaRemoveAccountRights", st)
	}
	return nil
}

func privLsaStatusErr(op string, status uintptr) error {
	winErr, _, _ := procPrivLsaNtStatusToWinError.Call(status)
	return fmt.Errorf("%s: ntstatus=0x%08x winerr=%d (%w)", op, uint32(status), uint32(winErr), windows.Errno(winErr))
}

// installTestCreateProcessWithTokenHook installs a test-only CreateProcessWithTokenW
// shim for privileged test runs executed from an interactive elevated Administrator shell
// (which lacks SeAssignPrimaryTokenPrivilege). Production builds never set this hook.
func installTestCreateProcessWithTokenHook(t *testing.T) {
	t.Helper()
	prev := testSpawnWithTokenHook
	testSpawnWithTokenHook = func(
		token windows.Token,
		app16, cmd16 *uint16,
		flags uint32,
		envPtr, dir16 *uint16,
		pipes *stdPipes,
	) (windows.ProcessInformation, error) {
		plainSI := windows.StartupInfo{
			Cb:        uint32(unsafe.Sizeof(windows.StartupInfo{})),
			Flags:     windows.STARTF_USESTDHANDLES,
			StdInput:  pipes.stdIn,
			StdOutput: pipes.stdOut,
			StdErr:    pipes.stdErr,
		}
		var pi windows.ProcessInformation
		r1, _, callErr := procPrivCreateProcessWithToken.Call(
			uintptr(token),
			0,
			uintptr(unsafe.Pointer(app16)),
			uintptr(unsafe.Pointer(cmd16)),
			uintptr(flags),
			uintptr(unsafe.Pointer(envPtr)),
			uintptr(unsafe.Pointer(dir16)),
			uintptr(unsafe.Pointer(&plainSI)),
			uintptr(unsafe.Pointer(&pi)),
		)
		runtime.KeepAlive(&plainSI)
		if r1 == 0 {
			return windows.ProcessInformation{}, callErr
		}
		return pi, nil
	}
	t.Cleanup(func() {
		testSpawnWithTokenHook = prev
	})
}
