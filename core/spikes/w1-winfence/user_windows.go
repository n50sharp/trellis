//go:build windows

package main

import (
	"fmt"
	"runtime"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modNetapi32 = windows.NewLazySystemDLL("netapi32.dll")
	modAdvapi32 = windows.NewLazySystemDLL("advapi32.dll")

	procNetUserAdd           = modNetapi32.NewProc("NetUserAdd")
	procNetUserDel           = modNetapi32.NewProc("NetUserDel")
	procNetUserGetLocalGroup = modNetapi32.NewProc("NetUserGetLocalGroups")
	procNetApiBufferFree     = modNetapi32.NewProc("NetApiBufferFree")

	procLsaOpenPolicy          = modAdvapi32.NewProc("LsaOpenPolicy")
	procLsaAddAccountRights    = modAdvapi32.NewProc("LsaAddAccountRights")
	procLsaRemoveAccountRights = modAdvapi32.NewProc("LsaRemoveAccountRights")
	procLsaClose               = modAdvapi32.NewProc("LsaClose")
	procLsaNtStatusToWinError  = modAdvapi32.NewProc("LsaNtStatusToWinError")
)

const (
	userPrivUser        = 1
	ufScript            = 0x0001
	ufDontExpirePasswd  = 0x10000
	nerrSuccess         = 0
	nerrUserNotFound    = 2221
	policyCreateAccount = 0x00000010
	policyLookupNames   = 0x00000800
)

// userInfo1 matches Win32 USER_INFO_1 (56 bytes on amd64).
type userInfo1 struct {
	Name        *uint16
	Password    *uint16
	PasswordAge uint32
	Priv        uint32
	HomeDir     *uint16
	Comment     *uint16
	Flags       uint32
	ScriptPath  *uint16
}

// localGroupUsersInfo0 matches Win32 LOCALGROUP_USERS_INFO_0.
type localGroupUsersInfo0 struct {
	Name *uint16
}

func createRestrictedUser(username, password string) (*windows.SID, error) {
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		return nil, err
	}
	p16, err := windows.UTF16PtrFromString(password)
	if err != nil {
		return nil, err
	}
	comment16, err := windows.UTF16PtrFromString("Trellis Spike W1 temporary restricted test account")
	if err != nil {
		return nil, err
	}

	// Remove any leftover account from an interrupted run so the fresh password applies.
	_ = netUserDel(u16)

	ui := userInfo1{
		Name:     u16,
		Password: p16,
		Priv:     userPrivUser,
		Comment:  comment16,
		Flags:    ufScript | ufDontExpirePasswd,
	}
	var parmErr uint32
	r0, _, _ := procNetUserAdd.Call(
		0,
		1,
		uintptr(unsafe.Pointer(&ui)),
		uintptr(unsafe.Pointer(&parmErr)),
	)
	runtime.KeepAlive(u16)
	runtime.KeepAlive(p16)
	runtime.KeepAlive(comment16)
	runtime.KeepAlive(&ui)
	if r0 != nerrSuccess {
		return nil, fmt.Errorf("NetUserAdd(%s) failed: neterr=%d (parmErr=%d): %w",
			username, r0, parmErr, windows.Errno(r0))
	}

	sid, _, _, err := windows.LookupSID("", username)
	if err != nil {
		_ = netUserDel(u16)
		return nil, fmt.Errorf("LookupSID(%s): %w", username, err)
	}

	// Confirm the new user is not a member of Administrators.
	if inAdmin, grpErr := userInAdministrators(u16); grpErr != nil {
		_ = netUserDel(u16)
		return nil, grpErr
	} else if inAdmin {
		_ = netUserDel(u16)
		return nil, fmt.Errorf("user %s unexpectedly belongs to Administrators", username)
	}

	// Grant "Log on as a service" and deny interactive + RDP logons.
	rights := []string{
		"SeServiceLogonRight",
		"SeDenyInteractiveLogonRight",
		"SeDenyRemoteInteractiveLogonRight",
	}
	if err := addAccountRights(sid, rights); err != nil {
		_ = netUserDel(u16)
		return nil, fmt.Errorf("LsaAddAccountRights(%s): %w", username, err)
	}

	return sid, nil
}

func deleteRestrictedUser(username string, sid *windows.SID) error {
	var errs []string
	if sid != nil {
		if err := removeAllAccountRights(sid); err != nil {
			errs = append(errs, fmt.Sprintf("LsaRemoveAccountRights: %v", err))
		}
	}
	u16, err := windows.UTF16PtrFromString(username)
	if err != nil {
		errs = append(errs, err.Error())
	} else if err := netUserDel(u16); err != nil {
		errs = append(errs, fmt.Sprintf("NetUserDel: %v", err))
	}
	if len(errs) > 0 {
		return fmt.Errorf("%s", strings.Join(errs, "; "))
	}
	return nil
}

func netUserDel(username *uint16) error {
	r0, _, _ := procNetUserDel.Call(0, uintptr(unsafe.Pointer(username)))
	if r0 == nerrSuccess || r0 == nerrUserNotFound {
		return nil
	}
	return fmt.Errorf("neterr=%d: %w", r0, windows.Errno(r0))
}

func userInAdministrators(username *uint16) (bool, error) {
	var buf *byte
	var entriesRead, totalEntries uint32
	r0, _, _ := procNetUserGetLocalGroup.Call(
		0,
		uintptr(unsafe.Pointer(username)),
		0,
		0,
		uintptr(unsafe.Pointer(&buf)),
		0xFFFFFFFF, // MAX_PREFERRED_LENGTH
		uintptr(unsafe.Pointer(&entriesRead)),
		uintptr(unsafe.Pointer(&totalEntries)),
	)
	if buf != nil {
		defer procNetApiBufferFree.Call(uintptr(unsafe.Pointer(buf)))
	}
	if r0 != nerrSuccess {
		return false, fmt.Errorf("NetUserGetLocalGroups: neterr=%d: %w", r0, windows.Errno(r0))
	}
	if entriesRead == 0 || buf == nil {
		return false, nil
	}

	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return false, fmt.Errorf("CreateWellKnownSid(Administrators): %w", err)
	}
	adminName, _, _, err := adminSID.LookupAccount("")
	if err != nil {
		adminName = "Administrators"
	}

	items := unsafe.Slice((*localGroupUsersInfo0)(unsafe.Pointer(buf)), entriesRead)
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

func openLSAPolicy() (windows.Handle, error) {
	var oa windows.OBJECT_ATTRIBUTES
	oa.Length = uint32(unsafe.Sizeof(oa))
	var policy windows.Handle
	st, _, _ := procLsaOpenPolicy.Call(
		0,
		uintptr(unsafe.Pointer(&oa)),
		uintptr(policyCreateAccount|policyLookupNames),
		uintptr(unsafe.Pointer(&policy)),
	)
	if st != 0 {
		return 0, lsaStatusErr("LsaOpenPolicy", st)
	}
	return policy, nil
}

func addAccountRights(sid *windows.SID, rights []string) error {
	policy, err := openLSAPolicy()
	if err != nil {
		return err
	}
	defer procLsaClose.Call(uintptr(policy))

	ntRights := make([]windows.NTUnicodeString, len(rights))
	keep := make([]*windows.NTUnicodeString, len(rights))
	for i, r := range rights {
		u, uErr := windows.NewNTUnicodeString(r)
		if uErr != nil {
			return uErr
		}
		ntRights[i] = *u
		keep[i] = u
	}

	st, _, _ := procLsaAddAccountRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		uintptr(unsafe.Pointer(&ntRights[0])),
		uintptr(len(ntRights)),
	)
	runtime.KeepAlive(keep)
	runtime.KeepAlive(ntRights)
	if st != 0 {
		return lsaStatusErr("LsaAddAccountRights", st)
	}
	return nil
}

func removeAllAccountRights(sid *windows.SID) error {
	policy, err := openLSAPolicy()
	if err != nil {
		return err
	}
	defer procLsaClose.Call(uintptr(policy))

	st, _, _ := procLsaRemoveAccountRights.Call(
		uintptr(policy),
		uintptr(unsafe.Pointer(sid)),
		1, // AllRights = TRUE
		0,
		0,
	)
	// STATUS_OBJECT_NAME_NOT_FOUND (0xC0000034) is fine if no rights remain.
	if st != 0 && uint32(st) != 0xC0000034 {
		return lsaStatusErr("LsaRemoveAccountRights", st)
	}
	return nil
}

func lsaStatusErr(op string, status uintptr) error {
	winErr, _, _ := procLsaNtStatusToWinError.Call(status)
	return fmt.Errorf("%s failed: ntstatus=0x%08x winerr=%d (%w)",
		op, uint32(status), uint32(winErr), windows.Errno(winErr))
}
