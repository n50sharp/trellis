//go:build privileged && windows

// Privileged Windows tests for package fence (docs/spec/01-prd.md E05-S10,
// docs/spec/03-architecture.md section 3.4, docs/spikes/W1-windows-fence.md).
package fence

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/supervisor"
)

var (
	modPrivNetapi32 = windows.NewLazySystemDLL("netapi32.dll")
	modPrivAdvapi32 = windows.NewLazySystemDLL("advapi32.dll")

	procPrivNetUserAdd           = modPrivNetapi32.NewProc("NetUserAdd")
	procPrivNetUserDel           = modPrivNetapi32.NewProc("NetUserDel")
	procPrivNetUserGetLocalGroup = modPrivNetapi32.NewProc("NetUserGetLocalGroups")
	procPrivNetApiBufferFree     = modPrivNetapi32.NewProc("NetApiBufferFree")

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

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestPrivilegedWindowsFence(t *testing.T) {
	if os.Getenv("TRELLIS_PRIV_FENCE_CHILD") == "1" {
		runPrivilegedFenceChild(t)
		return
	}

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
	userDeleted := false
	t.Cleanup(func() {
		if !userDeleted {
			if delErr := deleteThrowawayUser(username, sid); delErr != nil {
				t.Errorf("cleanup deleteThrowawayUser(%s): %v", username, delErr)
			}
		}
	})
	sidStr := sid.String()

	workDir := prepareUserAccessibleDir(t, username, sid)

	// Start loopback listeners before applying fence / launching child.
	_, stop20001 := startLoopbackTCPListener(t, "127.0.0.1:20001")
	defer stop20001()
	_, stop30001 := startLoopbackTCPListener(t, "127.0.0.1:30001")
	defer stop30001()

	hasV6 := false
	if lnV6_20001, err1 := net.Listen("tcp", "[::1]:20001"); err1 == nil {
		stopV6_1 := serveAndStop(lnV6_20001)
		defer stopV6_1()
		if lnV6_30001, err2 := net.Listen("tcp", "[::1]:30001"); err2 == nil {
			stopV6_2 := serveAndStop(lnV6_30001)
			defer stopV6_2()
			hasV6 = true
		} else {
			t.Logf("skipping IPv6 loopback checks: listen [::1]:30001: %v", err2)
		}
	} else {
		t.Logf("skipping IPv6 loopback checks: listen [::1]:20001: %v", err1)
	}

	users := []UserRange{{Name: username, SID: sidStr, Slot: 0}}
	if err := Apply(users); err != nil {
		t.Fatalf("Apply: %v", err)
	}
	t.Cleanup(func() {
		_ = Remove()
	})

	// Stage self test binary into workDir so the non-admin user can execute it.
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	stagedExe := filepath.Join(workDir, "fence-priv-child.exe")
	if err := copyTestBinary(selfExe, stagedExe); err != nil {
		t.Fatalf("copyTestBinary: %v", err)
	}

	l := supervisor.NewLauncher()
	var stdout, stderr syncBuffer
	v6Flag := "0"
	if hasV6 {
		v6Flag = "1"
	}
	launch, err := l.Launch(context.Background(), supervisor.Spec{
		Principal: "agent:" + username,
		Kind:      supervisor.KindAgent,
		OSUser:    username,
		Password:  pw,
		Exe:       stagedExe,
		Args:      []string{"-test.run=^TestPrivilegedWindowsFence$"},
		Env: []string{
			"TRELLIS_PRIV_FENCE_CHILD=1",
			"TRELLIS_HAS_V6=" + v6Flag,
			"SystemRoot=" + os.Getenv("SystemRoot"),
			"PATH=" + filepath.Join(os.Getenv("SystemRoot"), "System32"),
		},
		Dir:    workDir,
		Stdout: &stdout,
		Stderr: &stderr,
		Caps: supervisor.Caps{
			MemBytes: 256 * 1024 * 1024,
			Procs:    32,
		},
	})
	if err != nil {
		t.Fatalf("supervisor.Launch(%s): %v", username, err)
	}
	t.Cleanup(func() { _ = l.Signal(launch.ID, supervisor.SignalKill) })

	watchCh, err := l.Watch(launch.ID)
	if err != nil {
		t.Fatalf("supervisor.Watch(%s): %v", launch.ID, err)
	}
	select {
	case ev := <-watchCh:
		if ev.ExitCode != 0 {
			t.Fatalf("fenced child exit=%d\nstdout:\n%s\nstderr:\n%s", ev.ExitCode, stdout.String(), stderr.String())
		}
	case <-time.After(15 * time.Second):
		t.Fatalf("timed out waiting for fenced child\nstdout:\n%s\nstderr:\n%s", stdout.String(), stderr.String())
	}

	// Parent (LocalSystem / non-agent SID) must still reach 1.1.1.1:443.
	parentConn, err := net.DialTimeout("tcp", "1.1.1.1:443", 5*time.Second)
	if err != nil {
		t.Fatalf("parent dial 1.1.1.1:443 failed (fence leaked outside agent SID?): %v", err)
	}
	_ = parentConn.Close()

	// Check = no drift.
	st, err := CheckUsers(users, DefaultLoopbackPortBase)
	if err != nil {
		t.Fatalf("CheckUsers: %v", err)
	}
	if !st.TablePresent || st.Drift {
		t.Fatalf("CheckUsers = %+v, want TablePresent=true Drift=false", st)
	}
	stStruct, err := Check()
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	if !stStruct.TablePresent || stStruct.Drift {
		t.Fatalf("Check = %+v, want TablePresent=true Drift=false", stStruct)
	}

	// Delete one filter by hand -> Check reports drift.
	victimKey := FilterKeyForUser(sidStr, WFPFilterV4Permit)
	if err := deleteWFPFilterByKey(victimKey); err != nil {
		t.Fatalf("deleteWFPFilterByKey: %v", err)
	}
	stDrift, err := CheckUsers(users, DefaultLoopbackPortBase)
	if err != nil {
		t.Fatalf("CheckUsers after manual delete: %v", err)
	}
	if !stDrift.TablePresent || !stDrift.Drift || len(stDrift.Details) == 0 {
		t.Fatalf("CheckUsers after manual delete = %+v, want TablePresent=true Drift=true", stDrift)
	}

	// Apply again -> idempotent replace -> no drift.
	if err := Apply(users); err != nil {
		t.Fatalf("re-Apply: %v", err)
	}
	stFixed, err := CheckUsers(users, DefaultLoopbackPortBase)
	if err != nil {
		t.Fatalf("CheckUsers after re-Apply: %v", err)
	}
	if !stFixed.TablePresent || stFixed.Drift {
		t.Fatalf("CheckUsers after re-Apply = %+v, want TablePresent=true Drift=false", stFixed)
	}

	// Remove -> provider and sublayer gone.
	if err := Remove(); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	stRemoved, err := Check()
	if err != nil {
		t.Fatalf("Check after Remove: %v", err)
	}
	if stRemoved.TablePresent || stRemoved.Drift {
		t.Fatalf("Check after Remove = %+v, want TablePresent=false Drift=false", stRemoved)
	}
	obs, err := readObservedWFPState()
	if err != nil {
		t.Fatalf("readObservedWFPState after Remove: %v", err)
	}
	if obs.ProviderPresent || obs.SubLayerPresent || len(obs.Filters) != 0 {
		t.Fatalf("WFP objects remain after Remove: %+v", obs)
	}

	// Delete throwaway user and verify it is gone.
	if err := deleteThrowawayUser(username, sid); err != nil {
		t.Fatalf("deleteThrowawayUser(%s): %v", username, err)
	}
	userDeleted = true
	if _, _, _, err := windows.LookupSID("", username); err == nil {
		t.Fatalf("user %s still resolvable after deletion", username)
	}
}

func runPrivilegedFenceChild(t *testing.T) {
	t.Helper()
	hasV6 := os.Getenv("TRELLIS_HAS_V6") == "1"

	// 1. Outbound 1.1.1.1:443 must fail.
	if conn, err := net.DialTimeout("tcp", "1.1.1.1:443", 2*time.Second); err == nil {
		_ = conn.Close()
		t.Fatal("agent unexpectedly connected to 1.1.1.1:443")
	}

	// 2. Own loopback port 20001 (v4) must succeed.
	conn, err := net.DialTimeout("tcp", "127.0.0.1:20001", 2*time.Second)
	if err != nil {
		t.Fatalf("agent dial 127.0.0.1:20001 failed: %v", err)
	}
	_ = conn.Close()

	// 3. Outside loopback port 30001 (v4) must fail.
	if conn2, err := net.DialTimeout("tcp", "127.0.0.1:30001", 2*time.Second); err == nil {
		_ = conn2.Close()
		t.Fatal("agent unexpectedly connected to 127.0.0.1:30001")
	}

	if hasV6 {
		// 4. Own loopback port 20001 (v6) must succeed.
		connV6, err := net.DialTimeout("tcp", "[::1]:20001", 2*time.Second)
		if err != nil {
			t.Fatalf("agent dial [::1]:20001 failed: %v", err)
		}
		_ = connV6.Close()

		// 5. Outside loopback port 30001 (v6) must fail.
		if connV6Bad, err := net.DialTimeout("tcp", "[::1]:30001", 2*time.Second); err == nil {
			_ = connV6Bad.Close()
			t.Fatal("agent unexpectedly connected to [::1]:30001")
		}
	}
}

func startLoopbackTCPListener(t *testing.T, addr string) (net.Listener, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("listen %s: %v", addr, err)
	}
	return ln, serveAndStop(ln)
}

func serveAndStop(ln net.Listener) func() {
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	return func() {
		_ = ln.Close()
		wg.Wait()
	}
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
	comment16, err := windows.UTF16PtrFromString("Trellis fence temporary test account")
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
