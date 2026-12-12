//go:build privileged && windows

// Package winpriv holds the Windows throwaway-account helpers of the privileged tests (fence and supervisor):
// create a local non-admin user with service-logon rights, give it a private work dir, delete it again.
// v1.2.0 R207 (research/v1.2/01-housekeeping.md section 2): the two test files used to carry identical copies.
// Only built with the privileged tag on Windows, so it never reaches a product binary.
package winpriv

import (
	"crypto/rand"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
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

// CopyTestBinary copies the running test binary (or any file) to dst with mode 0755.
func CopyTestBinary(src, dst string) error {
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

// PrepareUserAccessibleDir makes %ProgramData%\<name> owned by SYSTEM, Administrators and sid only, removed at test end.
func PrepareUserAccessibleDir(t *testing.T, name string, sid *windows.SID) string {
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

// GenerateTestPassword returns a random password of length with an upper, lower, digit and symbol each.
func GenerateTestPassword(length int) (string, error) {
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

// CreateThrowawayUser adds a local non-admin user (comment shown in the account list) with service-logon and
// deny-interactive rights, and returns its SID.
func CreateThrowawayUser(username, password, comment string) (*windows.SID, error) {
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		return nil, err
	}
	p16, err := windows.UTF16PtrFromString(password)
	if err != nil {
		return nil, err
	}
	comment16, err := windows.UTF16PtrFromString(comment)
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

// DeleteThrowawayUser removes the rights granted by CreateThrowawayUser and deletes the user.
func DeleteThrowawayUser(username string, sid *windows.SID) error {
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
