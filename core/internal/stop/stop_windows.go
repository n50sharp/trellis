//go:build windows

package stop

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"golang.org/x/sys/windows"
)

const (
	stopDirSDDL  = "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
	stopFileSDDL = "D:P(A;;FA;;;SY)(A;;FA;;;BA)"
)

func writeStopFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if _, err := os.Stat(dir); os.IsNotExist(err) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("stop: mkdir %q: %w", dir, err)
		}
		if err := applyStopACL(dir, true); err != nil {
			return err
		}
	}
	tmp, err := os.CreateTemp(dir, ".stop-*.tmp")
	if err != nil {
		return fmt.Errorf("stop: create temp: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := applyStopACL(tmpPath, false); err != nil {
		return err
	}
	fromPtr, err := windows.UTF16PtrFromString(tmpPath)
	if err != nil {
		return err
	}
	toPtr, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	if err := windows.MoveFileEx(fromPtr, toPtr, windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH); err != nil {
		return fmt.Errorf("stop: MoveFileEx %q: %w", path, err)
	}
	cleanup = false
	return nil
}

func applyStopACL(path string, isDir bool) error {
	sddl := stopFileSDDL
	if isDir {
		sddl = stopDirSDDL
	}
	priv := windows.GetCurrentProcessToken().IsElevated()
	if !priv {
		if tu, err := windows.GetCurrentProcessToken().GetTokenUser(); err == nil && tu.User.Sid != nil {
			if isDir {
				sddl += fmt.Sprintf("(A;OICI;FA;;;%s)", tu.User.Sid.String())
			} else {
				sddl += fmt.Sprintf("(A;;FA;;;%s)", tu.User.Sid.String())
			}
		}
	}
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return fmt.Errorf("stop: parse SDDL: %w", err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("stop: extract DACL: %v", err)
	}
	p16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	defer runtime.KeepAlive(sd)
	defer runtime.KeepAlive(p16)

	access := uint32(windows.READ_CONTROL | windows.WRITE_DAC)
	secInfo := windows.SECURITY_INFORMATION(windows.DACL_SECURITY_INFORMATION | windows.PROTECTED_DACL_SECURITY_INFORMATION)
	var owner *windows.SID
	if priv {
		access |= windows.WRITE_OWNER
		secInfo |= windows.OWNER_SECURITY_INFORMATION
		if owner, err = windows.CreateWellKnownSid(windows.WinLocalSystemSid); err != nil {
			return err
		}
	}
	h, err := windows.CreateFile(p16, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return fmt.Errorf("stop: open %q for ACL: %w", path, err)
	}
	defer windows.CloseHandle(h)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return err
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return fmt.Errorf("stop: %q is a reparse point", path)
	}
	return windows.SetSecurityInfo(h, windows.SE_FILE_OBJECT, secInfo, owner, nil, dacl, nil)
}
