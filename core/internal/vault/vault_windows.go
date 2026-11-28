//go:build windows

package vault

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

// SYSTEM and Administrators only (architecture K6); dirs inherit to children.
const (
	dirSDDL          = "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
	fileSDDL         = "D:P(A;;FA;;;SY)(A;;FA;;;BA)"
	dpapiDescrPrefix = "trellis-vault:"
)

func defaultKeyScope() KeyScope {
	if windows.GetCurrentProcessToken().IsElevated() {
		return KeyScopeMachine
	}
	return KeyScopeUser
}

func ensureDir(dir string) error {
	if _, err := os.Stat(dir); errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return errs.New(errs.EInternal, fmt.Sprintf("vault: mkdir: %v", err))
		}
		if err := applyACL(dir, true); err != nil {
			return errs.New(errs.EInternal, fmt.Sprintf("vault: dir ACL: %v", err))
		}
	}
	return nil
}

// lockFile takes an exclusive LockFileEx on path, waiting for other holders.
func lockFile(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("vault: open lock: %v", err))
	}
	var ol windows.Overlapped
	if err := windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &ol); err != nil {
		_ = f.Close()
		return nil, errs.New(errs.EInternal, fmt.Sprintf("vault: lock: %v", err))
	}
	return func() {
		var ol windows.Overlapped
		_ = windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, &ol)
		_ = f.Close()
	}, nil
}

// writeAtomic writes a temp file, sets the protected ACL, and moves it over path.
func writeAtomic(path string, data []byte) error {
	return writeAtomicForScope(path, data, defaultScopeFn())
}

func writeAtomicForScope(path string, data []byte, scope KeyScope) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".vault-*.tmp")
	if err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			_ = os.Remove(tmp.Name())
		}
	}()
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = applyACLForScope(tmp.Name(), false, scope)
	}
	if err != nil {
		return err
	}
	from, err := windows.UTF16PtrFromString(tmp.Name())
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	if err := windows.MoveFileEx(from, to, windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH); err != nil {
		return fmt.Errorf("MoveFileEx: %w", err)
	}
	done = true
	return nil
}

// applyACL sets the protected DACL for the current process scope.
func applyACL(path string, isDir bool) error {
	return applyACLForScope(path, isDir, defaultScopeFn())
}

// applyACLForScope sets a protected DACL: for KeyScopeUser it grants Full Access to the current
// user only; for KeyScopeMachine it grants SYSTEM+Administrators (plus current user when
// non-elevated, and SYSTEM owner when elevated).
func applyACLForScope(path string, isDir bool, scope KeyScope) error {
	sddl, inherit := fileSDDL, ""
	if isDir {
		sddl, inherit = dirSDDL, "OICI"
	}
	tok := windows.GetCurrentProcessToken()
	priv := tok.IsElevated()
	if scope == KeyScopeUser {
		if tu, err := tok.GetTokenUser(); err == nil && tu.User.Sid != nil {
			sddl = fmt.Sprintf("D:P(A;%s;FA;;;%s)", inherit, tu.User.Sid.String())
		}
	} else if !priv {
		if tu, err := tok.GetTokenUser(); err == nil && tu.User.Sid != nil {
			sddl += fmt.Sprintf("(A;%s;FA;;;%s)", inherit, tu.User.Sid.String())
		}
	}
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return fmt.Errorf("parse SDDL: %w", err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("extract DACL: %v", err)
	}
	p16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	access := uint32(windows.READ_CONTROL | windows.WRITE_DAC)
	info := windows.SECURITY_INFORMATION(windows.DACL_SECURITY_INFORMATION | windows.PROTECTED_DACL_SECURITY_INFORMATION)
	var owner *windows.SID
	if scope == KeyScopeMachine && priv {
		access |= windows.WRITE_OWNER
		info |= windows.OWNER_SECURITY_INFORMATION
		if owner, err = windows.CreateWellKnownSid(windows.WinLocalSystemSid); err != nil {
			return err
		}
	}
	h, err := windows.CreateFile(p16, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return fmt.Errorf("open %q for ACL: %w", path, err)
	}
	defer windows.CloseHandle(h)
	var fi windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &fi); err != nil {
		return err
	}
	if fi.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return fmt.Errorf("%q is a reparse point", path)
	}
	err = windows.SetSecurityInfo(h, windows.SE_FILE_OBJECT, info, owner, nil, dacl, nil)
	if errors.Is(err, windows.ERROR_INVALID_OWNER) && owner != nil {
		// An elevated Administrator (not SYSTEM) may only assign another owner with SeRestorePrivilege, which
		// Administrators hold but have disabled: enable it and retry; else keep the protected DACL alone.
		if enableRestorePrivilege() == nil {
			err = windows.SetSecurityInfo(h, windows.SE_FILE_OBJECT, info, owner, nil, dacl, nil)
		}
		if errors.Is(err, windows.ERROR_INVALID_OWNER) {
			err = windows.SetSecurityInfo(h, windows.SE_FILE_OBJECT, info&^windows.OWNER_SECURITY_INFORMATION, nil, nil, dacl, nil)
		}
	}
	runtime.KeepAlive(sd)
	return err
}

// enableRestorePrivilege turns on SeRestorePrivilege in this process token (held, disabled, by elevated admins).
func enableRestorePrivilege() error {
	var tok windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY, &tok); err != nil {
		return err
	}
	defer tok.Close()
	var luid windows.LUID
	if err := windows.LookupPrivilegeValue(nil, windows.StringToUTF16Ptr("SeRestorePrivilege"), &luid); err != nil {
		return err
	}
	tp := windows.Tokenprivileges{PrivilegeCount: 1}
	tp.Privileges[0] = windows.LUIDAndAttributes{Luid: luid, Attributes: windows.SE_PRIVILEGE_ENABLED}
	// Not held (ERROR_NOT_ALL_ASSIGNED is reported as success): the retry then fails and the caller falls back.
	return windows.AdjustTokenPrivileges(tok, false, &tp, 0, nil, nil)
}

// platformProtectKey wraps the data key with DPAPI user or machine scope.
func platformProtectKey(key []byte, scope KeyScope) ([]byte, error) {
	in := windows.DataBlob{Size: uint32(len(key))}
	if len(key) > 0 {
		in.Data = &key[0]
	}
	descr, err := windows.UTF16PtrFromString(dpapiDescrPrefix + string(scope))
	if err != nil {
		return nil, err
	}
	var out windows.DataBlob
	flags := uint32(windows.CRYPTPROTECT_UI_FORBIDDEN)
	if scope == KeyScopeMachine {
		flags |= windows.CRYPTPROTECT_LOCAL_MACHINE
	}
	if err := windows.CryptProtectData(&in, descr, nil, 0, nil, flags, &out); err != nil {
		return nil, fmt.Errorf("CryptProtectData: %w", err)
	}
	runtime.KeepAlive(key)
	runtime.KeepAlive(descr)
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}

func platformUnprotectKey(blob []byte) ([]byte, KeyScope, error) {
	if len(blob) == 0 {
		return nil, "", errors.New("empty key blob")
	}
	in := windows.DataBlob{Size: uint32(len(blob)), Data: &blob[0]}
	var out windows.DataBlob
	var descrPtr *uint16
	if err := windows.CryptUnprotectData(&in, &descrPtr, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return nil, "", fmt.Errorf("CryptUnprotectData: %w", err)
	}
	runtime.KeepAlive(blob)
	if descrPtr != nil {
		defer windows.LocalFree(windows.Handle(unsafe.Pointer(descrPtr)))
	}
	plain := unsafe.Slice(out.Data, out.Size)
	defer func() {
		clear(plain)
		_, _ = windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	}()
	var scope KeyScope
	if descrPtr == nil {
		scope = KeyScopeMachine // legacy pre-R33 machine-scope DPAPI blob
	} else {
		switch windows.UTF16PtrToString(descrPtr) {
		case dpapiDescrPrefix + string(KeyScopeUser):
			scope = KeyScopeUser
		case dpapiDescrPrefix + string(KeyScopeMachine), "":
			scope = KeyScopeMachine
		}
	}
	return append([]byte(nil), plain...), scope, nil
}

func ensureScopePerms(dir string, scope KeyScope, files ...string) error {
	if err := applyACLForScope(dir, true, scope); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("vault: dir ACL: %v", err))
	}
	for _, f := range files {
		if _, err := os.Stat(f); err == nil {
			if err := applyACLForScope(f, false, scope); err != nil {
				return errs.New(errs.EInternal, fmt.Sprintf("vault: file ACL: %v", err))
			}
		}
	}
	return nil
}

// checkKeyFile: the DACL set at write time is the guard on Windows; DPAPI binds the key to the user or machine.
func checkKeyFile(string) error { return nil }
