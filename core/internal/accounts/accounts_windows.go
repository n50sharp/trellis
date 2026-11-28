//go:build windows

// Windows implementation of package accounts as specified in docs/spec/01-prd.md
// (E05-S01, E05-S03), docs/spec/03-architecture.md (section 3.4), and
// docs/spikes/W1-windows-fence.md (section 3, core/spikes/w1-winfence/user_windows.go).
package accounts

import (
	"archive/tar"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math/big"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

const (
	defaultHomesDir      = `C:\ProgramData\Trellis\agents`
	defaultWorkspacesDir = `C:\ProgramData\Trellis\ws`
	defaultArchiveDir    = `C:\ProgramData\Trellis\archive`
	defaultStateDir      = `C:\ProgramData\Trellis\core`

	// Windows NetUserAdd enforces LM20_UNLEN (20 UTF-16 code units) on local account names.
	maxWindowsLocalUsernameLen = 20

	userPrivUser        = 1
	ufScript            = 0x0001
	ufDontExpirePasswd  = 0x10000
	filterNormalAccount = 0x0002

	nerrSuccess      = 0
	nerrUserNotFound = 2221
	nerrUserExists   = 2224
	errorMoreData    = 234

	policyCreateAccount = 0x00000010
	policyLookupNames   = 0x00000800
	statusObjNotFound   = 0xC0000034

	credPasswordLen = 32
)

var (
	modNetapi32 = windows.NewLazySystemDLL("netapi32.dll")
	modAdvapi32 = windows.NewLazySystemDLL("advapi32.dll")

	procNetUserAdd           = modNetapi32.NewProc("NetUserAdd")
	procNetUserDel           = modNetapi32.NewProc("NetUserDel")
	procNetUserGetInfo       = modNetapi32.NewProc("NetUserGetInfo")
	procNetUserEnum          = modNetapi32.NewProc("NetUserEnum")
	procNetUserGetLocalGroup = modNetapi32.NewProc("NetUserGetLocalGroups")
	procNetApiBufferFree     = modNetapi32.NewProc("NetApiBufferFree")

	procLsaOpenPolicy          = modAdvapi32.NewProc("LsaOpenPolicy")
	procLsaAddAccountRights    = modAdvapi32.NewProc("LsaAddAccountRights")
	procLsaRemoveAccountRights = modAdvapi32.NewProc("LsaRemoveAccountRights")
	procLsaEnumerateRights     = modAdvapi32.NewProc("LsaEnumerateAccountRights")
	procLsaFreeMemory          = modAdvapi32.NewProc("LsaFreeMemory")
	procLsaClose               = modAdvapi32.NewProc("LsaClose")
	procLsaNtStatusToWinError  = modAdvapi32.NewProc("LsaNtStatusToWinError")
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

var requiredAgentRights = []string{
	"SeServiceLogonRight",
	"SeDenyInteractiveLogonRight",
	"SeDenyRemoteInteractiveLogonRight",
	"SeDenyNetworkLogonRight",
}

func (m *Manager) createOS(ctx context.Context, name string) (Agent, error) {
	if err := ctx.Err(); err != nil {
		return Agent{}, err
	}
	osUser := OSUserName(name)
	if len(osUser) > maxWindowsLocalUsernameLen {
		return Agent{}, errs.New(errs.EBadRequest, fmt.Sprintf("accounts: OS user %q exceeds Windows %d-character local username limit", osUser, maxWindowsLocalUsernameLen))
	}

	home := m.HomePath(name)
	workspace := m.WorkspacePath(name)
	credPath := m.CredPath(name)

	u16, err := windows.UTF16PtrFromString(osUser)
	if err != nil {
		return Agent{}, err
	}
	if _, exists, err := netUserGetHome(u16); err != nil {
		return Agent{}, err
	} else if exists {
		return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: OS user %q already exists", osUser))
	}
	if _, err := os.Lstat(home); err == nil {
		return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: directory %q already exists", home))
	} else if !os.IsNotExist(err) {
		return Agent{}, fmt.Errorf("accounts: stat home %q: %w", home, err)
	}
	if _, err := os.Lstat(workspace); err == nil {
		return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: directory %q already exists", workspace))
	} else if !os.IsNotExist(err) {
		return Agent{}, fmt.Errorf("accounts: stat workspace %q: %w", workspace, err)
	}

	pw, err := generatePassword(credPasswordLen)
	if err != nil {
		return Agent{}, fmt.Errorf("accounts: generate password: %w", err)
	}
	pwBytes := []byte(pw)
	defer clear(pwBytes)

	p16, err := windows.UTF16PtrFromString(pw)
	if err != nil {
		return Agent{}, err
	}
	home16, err := windows.UTF16PtrFromString(home)
	if err != nil {
		return Agent{}, err
	}
	comment16, err := windows.UTF16PtrFromString("Trellis agent account")
	if err != nil {
		return Agent{}, err
	}

	ui := userInfo1{
		Name:     u16,
		Password: p16,
		Priv:     userPrivUser,
		HomeDir:  home16,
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
	runtime.KeepAlive(home16)
	runtime.KeepAlive(comment16)
	runtime.KeepAlive(&ui)
	if r0 == nerrUserExists {
		return Agent{}, errs.New(errs.EConflict, fmt.Sprintf("accounts: OS user %q already exists", osUser))
	}
	if r0 != nerrSuccess {
		return Agent{}, fmt.Errorf("accounts: NetUserAdd(%s) failed: neterr=%d (parmErr=%d): %w",
			osUser, r0, parmErr, windows.Errno(r0))
	}

	var sid *windows.SID
	rollback := func() {
		_ = removeAllWithAdminFallback(workspace)
		_ = removeAllWithAdminFallback(home)
		_ = os.Remove(credPath)
		_ = netUserDel(u16)
		if sid != nil {
			_ = removeAllAccountRights(sid)
		}
	}

	sid, _, _, err = windows.LookupSID("", osUser)
	if err != nil {
		rollback()
		return Agent{}, fmt.Errorf("accounts: LookupSID(%s): %w", osUser, err)
	}

	if err := checkUserLocalGroups(u16, osUser); err != nil {
		rollback()
		return Agent{}, err
	}

	if err := addAccountRights(sid, requiredAgentRights); err != nil {
		rollback()
		return Agent{}, fmt.Errorf("accounts: LsaAddAccountRights(%s): %w", osUser, err)
	}

	if err := ensureParentDirWindows(m.cfg.HomesDir, parentDirSDDL()); err != nil {
		rollback()
		return Agent{}, fmt.Errorf("accounts: prepare homes parent %q: %w", m.cfg.HomesDir, err)
	}
	if err := ensureParentDirWindows(m.cfg.WorkspacesDir, parentDirSDDL()); err != nil {
		rollback()
		return Agent{}, fmt.Errorf("accounts: prepare workspaces parent %q: %w", m.cfg.WorkspacesDir, err)
	}

	if err := createSecuredAgentDir(home, sid); err != nil {
		rollback()
		return Agent{}, err
	}
	if err := createSecuredAgentDir(workspace, sid); err != nil {
		rollback()
		return Agent{}, err
	}

	if err := writeCredFile(credPath, pw); err != nil {
		rollback()
		return Agent{}, err
	}

	return Agent{
		Name:      name,
		OSUser:    osUser,
		UID:       0,
		GID:       0,
		Home:      home,
		Workspace: workspace,
	}, nil
}

func (m *Manager) listOS(ctx context.Context) ([]Agent, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var (
		agents       []Agent
		resumeHandle uint32
	)
	for {
		var (
			buf          *byte
			entriesRead  uint32
			totalEntries uint32
		)
		r0, _, _ := procNetUserEnum.Call(
			0,
			1,
			filterNormalAccount,
			uintptr(unsafe.Pointer(&buf)),
			0xFFFFFFFF, // MAX_PREFERRED_LENGTH
			uintptr(unsafe.Pointer(&entriesRead)),
			uintptr(unsafe.Pointer(&totalEntries)),
			uintptr(unsafe.Pointer(&resumeHandle)),
		)
		if buf != nil {
			items := unsafe.Slice((*userInfo1)(unsafe.Pointer(buf)), entriesRead)
			for _, it := range items {
				if it.Name == nil {
					continue
				}
				osUser := windows.UTF16PtrToString(it.Name)
				if !strings.HasPrefix(osUser, OSUserPrefix) {
					continue
				}
				name := strings.TrimPrefix(osUser, OSUserPrefix)
				var home string
				if it.HomeDir != nil {
					home = windows.UTF16PtrToString(it.HomeDir)
				}
				// A long agent name has a shortened user name (windowsUserName): the home directory carries the name.
				if home != "" {
					if b := filepath.Base(filepath.Clean(home)); ValidateName(b) == nil && windowsUserName(b) == osUser {
						name = b
					}
				}
				if err := ValidateName(name); err != nil {
					continue
				}
				wantHome := m.HomePath(name)
				if home == "" || !strings.EqualFold(filepath.Clean(home), filepath.Clean(wantHome)) {
					continue
				}
				agents = append(agents, Agent{
					Name:      name,
					OSUser:    osUser,
					UID:       0,
					GID:       0,
					Home:      wantHome,
					Workspace: m.WorkspacePath(name),
				})
			}
			procNetApiBufferFree.Call(uintptr(unsafe.Pointer(buf)))
		}
		if r0 == nerrSuccess {
			break
		}
		if r0 == errorMoreData {
			continue
		}
		return nil, fmt.Errorf("accounts: NetUserEnum: neterr=%d: %w", r0, windows.Errno(r0))
	}
	sort.Slice(agents, func(i, j int) bool {
		return agents[i].Name < agents[j].Name
	})
	return agents, nil
}

func (m *Manager) removeOS(ctx context.Context, name string, archive bool) (Agent, string, bool, error) {
	if err := ctx.Err(); err != nil {
		return Agent{}, "", false, err
	}
	osUser := OSUserName(name)
	u16, err := windows.UTF16PtrFromString(osUser)
	if err != nil {
		return Agent{}, "", false, err
	}
	_, exists, err := netUserGetHome(u16)
	if err != nil {
		return Agent{}, "", false, err
	}
	if !exists {
		return Agent{}, "", false, errs.New(errs.ENotFound, fmt.Sprintf("accounts: agent %q (%s) not found", name, osUser))
	}

	ag := Agent{
		Name:      name,
		OSUser:    osUser,
		UID:       0,
		GID:       0,
		Home:      m.HomePath(name),
		Workspace: m.WorkspacePath(name),
	}

	sid, _, _, err := windows.LookupSID("", osUser)
	if err != nil {
		return Agent{}, "", false, fmt.Errorf("accounts: LookupSID(%s): %w", osUser, err)
	}

	if pid, running, err := findRunningProcessForSID(sid); err != nil {
		return Agent{}, "", false, err
	} else if running {
		return Agent{}, "", false, errs.New(errs.EConflict, fmt.Sprintf("accounts: agent %q (%s) has running process pid %d; stop agent processes before removal", name, osUser, pid))
	}

	var archivePath string
	if archive {
		if err := grantAdminAccessForRemoval(ag.Home); err != nil {
			return Agent{}, "", false, err
		}
		if err := ensureParentDirWindows(m.cfg.ArchiveDir, credDirSDDL()); err != nil {
			return Agent{}, "", false, errors.Join(fmt.Errorf("accounts: create archive dir %q: %w", m.cfg.ArchiveDir, err), restoreAgentHomeSecurity(ag.Home, sid))
		}
		archivePath, err = archiveHomeDir(ag.Home, m.cfg.ArchiveDir, name, m.cfg.Now().UTC())
		if err != nil {
			return Agent{}, "", false, errors.Join(err, restoreAgentHomeSecurity(ag.Home, sid))
		}
	}

	// Delete the SAM user before stripping LSA rights so a failed NetUserDel never
	// leaves an enabled account without its SeDeny*LogonRight protections.
	if err := netUserDel(u16); err != nil {
		if archivePath != "" {
			_ = os.Remove(archivePath)
		}
		var restoreErr error
		if archive {
			restoreErr = restoreAgentHomeSecurity(ag.Home, sid)
		}
		return Agent{}, "", false, errors.Join(fmt.Errorf("accounts: NetUserDel %q: %w", osUser, err), restoreErr)
	}

	var cleanupErrs []error
	if err := removeAllAccountRights(sid); err != nil {
		cleanupErrs = append(cleanupErrs, fmt.Errorf("accounts: remove LSA rights %q: %w", osUser, err))
	}
	if err := removeAllWithAdminFallback(ag.Home); err != nil {
		cleanupErrs = append(cleanupErrs, fmt.Errorf("accounts: remove home %q: %w", ag.Home, err))
	}
	if err := removeAllWithAdminFallback(ag.Workspace); err != nil {
		cleanupErrs = append(cleanupErrs, fmt.Errorf("accounts: remove workspace %q: %w", ag.Workspace, err))
	}
	if err := os.Remove(m.CredPath(name)); err != nil && !os.IsNotExist(err) {
		cleanupErrs = append(cleanupErrs, fmt.Errorf("accounts: remove credential %q: %w", m.CredPath(name), err))
	}

	return ag, archivePath, true, errors.Join(cleanupErrs...)
}

func (m *Manager) credentialOS(name string) (string, error) {
	raw, err := os.ReadFile(m.CredPath(name))
	if err != nil {
		if os.IsNotExist(err) {
			return "", errs.New(errs.ENotFound, fmt.Sprintf("accounts: credential for agent %q not found", name))
		}
		return "", fmt.Errorf("accounts: read credential %q: %w", m.CredPath(name), err)
	}
	plain, err := dpapiUnprotect(raw)
	if err != nil {
		return "", fmt.Errorf("accounts: decrypt credential for %q: %w", name, err)
	}
	pw := string(plain)
	clear(plain)
	return pw, nil
}

func netUserGetHome(username *uint16) (string, bool, error) {
	var buf *byte
	r0, _, _ := procNetUserGetInfo.Call(
		0,
		uintptr(unsafe.Pointer(username)),
		1,
		uintptr(unsafe.Pointer(&buf)),
	)
	if buf != nil {
		defer procNetApiBufferFree.Call(uintptr(unsafe.Pointer(buf)))
	}
	if r0 == nerrUserNotFound {
		return "", false, nil
	}
	if r0 != nerrSuccess {
		return "", false, fmt.Errorf("accounts: NetUserGetInfo: neterr=%d: %w", r0, windows.Errno(r0))
	}
	if buf == nil {
		return "", true, nil
	}
	ui := (*userInfo1)(unsafe.Pointer(buf))
	if ui.HomeDir == nil {
		return "", true, nil
	}
	return windows.UTF16PtrToString(ui.HomeDir), true, nil
}

func netUserDel(username *uint16) error {
	r0, _, _ := procNetUserDel.Call(0, uintptr(unsafe.Pointer(username)))
	if r0 == nerrSuccess || r0 == nerrUserNotFound {
		return nil
	}
	return fmt.Errorf("neterr=%d: %w", r0, windows.Errno(r0))
}

func checkUserLocalGroups(username *uint16, osUser string) error {
	groups, err := getUserLocalGroups(username)
	if err != nil {
		return err
	}
	usersName := "Users"
	if usersSID, err := windows.CreateWellKnownSid(windows.WinBuiltinUsersSid); err == nil {
		if resolved, _, _, lErr := usersSID.LookupAccount(""); lErr == nil && resolved != "" {
			usersName = resolved
		}
	}
	for _, g := range groups {
		if strings.EqualFold(g, usersName) || strings.EqualFold(g, "Users") {
			continue
		}
		return errs.New(errs.EForbidden, fmt.Sprintf("accounts: OS user %q belongs to forbidden local group %q", osUser, g))
	}
	return nil
}

func getUserLocalGroups(username *uint16) ([]string, error) {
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
		return nil, fmt.Errorf("accounts: NetUserGetLocalGroups: neterr=%d: %w", r0, windows.Errno(r0))
	}
	if entriesRead == 0 || buf == nil {
		return nil, nil
	}
	items := unsafe.Slice((*localGroupUsersInfo0)(unsafe.Pointer(buf)), entriesRead)
	groups := make([]string, 0, len(items))
	for _, it := range items {
		if it.Name == nil {
			continue
		}
		groups = append(groups, windows.UTF16PtrToString(it.Name))
	}
	return groups, nil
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
	if st != 0 && uint32(st) != statusObjNotFound {
		return lsaStatusErr("LsaRemoveAccountRights", st)
	}
	return nil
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

func lsaStatusErr(op string, status uintptr) error {
	winErr, _, _ := procLsaNtStatusToWinError.Call(status)
	return fmt.Errorf("%s failed: ntstatus=0x%08x winerr=%d (%w)",
		op, uint32(status), uint32(winErr), windows.Errno(winErr))
}

func createSecuredAgentDir(dir string, agentSID *windows.SID) error {
	if err := os.Mkdir(dir, 0o700); err != nil {
		if os.IsExist(err) {
			return errs.New(errs.EConflict, fmt.Sprintf("accounts: directory %q already exists", dir))
		}
		return fmt.Errorf("accounts: mkdir %q: %w", dir, err)
	}
	if err := setProtectedAgentDirSecurity(dir, agentSID); err != nil {
		_ = os.RemoveAll(dir)
		return err
	}
	return nil
}

func setProtectedAgentDirSecurity(dir string, agentSID *windows.SID) error {
	return setProtectedDirSecurity(dir, agentDirSDDL(agentSID.String()))
}

func setProtectedDirSecurity(dir, sddl string) error {
	return setProtectedObjectSecurity(dir, sddl, true)
}

func setProtectedFileSecurity(filePath, sddl string) error {
	return setProtectedObjectSecurity(filePath, sddl, false)
}

// setProtectedObjectSecurity sets SYSTEM ownership and a protected DACL from sddl
// on an existing non-reparse directory or regular file using a handle opened with
// FILE_FLAG_OPEN_REPARSE_POINT to avoid symlink/junction traversal.
func setProtectedObjectSecurity(path, sddl string, expectDir bool) error {
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return fmt.Errorf("accounts: SecurityDescriptorFromString(%s): %w", path, err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("accounts: extract DACL for %s: %v", path, err)
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		return fmt.Errorf("accounts: CreateWellKnownSid(SYSTEM): %w", err)
	}
	p16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	defer runtime.KeepAlive(sd)
	defer runtime.KeepAlive(p16)

	return withPrivileges([]string{"SeRestorePrivilege", "SeTakeOwnershipPrivilege"}, func() error {
		h, err := windows.CreateFile(
			p16,
			windows.READ_CONTROL|windows.WRITE_DAC|windows.WRITE_OWNER, // SetSecurityInfo reads the SD back to propagate inheritance
			windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
			nil,
			windows.OPEN_EXISTING,
			windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT,
			0,
		)
		if err != nil {
			return fmt.Errorf("accounts: open %q for security update: %w", path, err)
		}
		defer windows.CloseHandle(h)

		var info windows.ByHandleFileInformation
		if err := windows.GetFileInformationByHandle(h, &info); err != nil {
			return fmt.Errorf("accounts: GetFileInformationByHandle(%s): %w", path, err)
		}
		if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return errs.New(errs.EForbidden, fmt.Sprintf("accounts: %q is a reparse point/symlink", path))
		}
		isDir := info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0
		if expectDir && !isDir {
			return errs.New(errs.EForbidden, fmt.Sprintf("accounts: %q is not a directory", path))
		}
		if !expectDir && isDir {
			return errs.New(errs.EForbidden, fmt.Sprintf("accounts: %q is unexpectedly a directory", path))
		}

		if err := windows.SetSecurityInfo(
			h,
			windows.SE_FILE_OBJECT,
			windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
			sysSID,
			nil,
			dacl,
			nil,
		); err != nil {
			return fmt.Errorf("accounts: SetSecurityInfo(%s): %w", path, err)
		}
		return nil
	})
}

// ensureParentDirWindows creates dir and any missing intermediate directories,
// applying SYSTEM ownership and a protected DACL (leafSDDL on dir itself,
// parentDirSDDL on newly created intermediate parents) only to directories it creates.
func ensureParentDirWindows(dir, leafSDDL string) error {
	clean := filepath.Clean(dir)
	var missing []string
	cur := clean
	for {
		info, err := os.Lstat(cur)
		if err == nil {
			if !info.IsDir() || isReparseOrSymlink(cur, info.Mode()) {
				return errs.New(errs.EForbidden, fmt.Sprintf("accounts: parent %q is not a real directory", cur))
			}
			break
		}
		if !os.IsNotExist(err) {
			return fmt.Errorf("accounts: stat parent %q: %w", cur, err)
		}
		missing = append(missing, cur)
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}
	for i := len(missing) - 1; i >= 0; i-- {
		p := missing[i]
		err := os.Mkdir(p, 0o755)
		if err != nil {
			if os.IsExist(err) {
				info, lErr := os.Lstat(p)
				if lErr != nil {
					return fmt.Errorf("accounts: lstat parent %q: %w", p, lErr)
				}
				if !info.IsDir() || isReparseOrSymlink(p, info.Mode()) {
					return errs.New(errs.EForbidden, fmt.Sprintf("accounts: parent %q is not a real directory", p))
				}
				continue
			}
			return fmt.Errorf("accounts: mkdir %q: %w", p, err)
		}
		sddl := parentDirSDDL()
		if i == 0 && leafSDDL != "" {
			sddl = leafSDDL
		}
		if err := setProtectedDirSecurity(p, sddl); err != nil {
			return err
		}
	}
	return nil
}

func findRunningProcessForSID(sid *windows.SID) (uint32, bool, error) {
	if sid == nil {
		return 0, false, nil
	}
	selfPID := uint32(os.Getpid())
	var foundPID uint32
	var found bool

	err := withPrivileges([]string{"SeDebugPrivilege"}, func() error {
		snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
		if err != nil {
			return fmt.Errorf("accounts: CreateToolhelp32Snapshot: %w", err)
		}
		defer windows.CloseHandle(snap)

		var pe windows.ProcessEntry32
		pe.Size = uint32(unsafe.Sizeof(pe))
		err = windows.Process32First(snap, &pe)
		for err == nil {
			pid := pe.ProcessID
			if pid != 0 && pid != 4 && pid != selfPID {
				h, openErr := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
				if openErr == nil {
					var tok windows.Token
					tokErr := windows.OpenProcessToken(h, windows.TOKEN_QUERY, &tok)
					_ = windows.CloseHandle(h)
					if tokErr == nil {
						tu, tuErr := tok.GetTokenUser()
						_ = tok.Close()
						if tuErr == nil && tu != nil && tu.User.Sid != nil && windows.EqualSid(tu.User.Sid, sid) {
							foundPID = pid
							found = true
							return nil
						}
					}
				}
			}
			err = windows.Process32Next(snap, &pe)
		}
		if err != nil && !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
			return fmt.Errorf("accounts: Process32Next: %w", err)
		}
		return nil
	})
	if err != nil {
		return 0, false, err
	}
	return foundPID, found, nil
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

func removeAllWithAdminFallback(path string) error {
	if err := grantAdminAccessForRemoval(path); err != nil {
		return err
	}
	return os.RemoveAll(path)
}

// grantAdminAccessForRemoval grants BUILTIN\Administrators full control on an
// agent-owned tree before archiving/removal when running as an elevated
// Administrator rather than LocalSystem, without following symlinks/junctions.
func grantAdminAccessForRemoval(root string) error {
	info, err := os.Lstat(root)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("accounts: lstat %q: %w", root, err)
	}
	if isCurrentProcessSystem() {
		return nil
	}
	adminSID, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return err
	}
	sd, err := windows.SecurityDescriptorFromString(credDirSDDL())
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("accounts: extract admin DACL: %v", err)
	}
	defer runtime.KeepAlive(sd)

	return withPrivileges([]string{"SeTakeOwnershipPrivilege", "SeRestorePrivilege"}, func() error {
		return grantAdminTree(root, info.IsDir() && !isReparseOrSymlink(root, info.Mode()), adminSID, dacl)
	})
}

// restoreAgentHomeSecurity undoes grantAdminAccessForRemoval when removal stops
// before the account is deleted: owner SYSTEM and the agent+SYSTEM DACL on the
// whole tree, so the agent is not locked out of its own home.
func restoreAgentHomeSecurity(root string, agentSID *windows.SID) error {
	info, err := os.Lstat(root)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("accounts: lstat %q: %w", root, err)
	}
	if isCurrentProcessSystem() {
		return nil // grantAdminAccessForRemoval changed nothing
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		return err
	}
	sd, err := windows.SecurityDescriptorFromString(agentDirSDDL(agentSID.String()))
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return fmt.Errorf("accounts: extract agent DACL: %v", err)
	}
	defer runtime.KeepAlive(sd)
	return withPrivileges([]string{"SeTakeOwnershipPrivilege", "SeRestorePrivilege"}, func() error {
		return grantAdminTree(root, info.IsDir() && !isReparseOrSymlink(root, info.Mode()), sysSID, dacl)
	})
}

func grantAdminTree(p string, isRealDir bool, adminSID *windows.SID, dacl *windows.ACL) error {
	if err := windows.SetNamedSecurityInfo(
		p,
		windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION,
		adminSID,
		nil,
		nil,
		nil,
	); err != nil {
		return fmt.Errorf("accounts: take ownership %q: %w", p, err)
	}
	if err := windows.SetNamedSecurityInfo(
		p,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil,
		nil,
		dacl,
		nil,
	); err != nil {
		return fmt.Errorf("accounts: grant admin DACL %q: %w", p, err)
	}
	if !isRealDir {
		return nil
	}
	entries, err := os.ReadDir(p)
	if err != nil {
		return fmt.Errorf("accounts: readdir %q: %w", p, err)
	}
	for _, ent := range entries {
		child := filepath.Join(p, ent.Name())
		childIsDir := ent.IsDir() && !isReparseOrSymlink(child, ent.Type())
		if err := grantAdminTree(child, childIsDir, adminSID, dacl); err != nil {
			return err
		}
	}
	return nil
}

func isReparseOrSymlink(path string, mode fs.FileMode) bool {
	if mode&os.ModeSymlink != 0 {
		return true
	}
	p16, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false
	}
	attrs, err := windows.GetFileAttributes(p16)
	if err != nil {
		return false
	}
	return attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

func isCurrentProcessSystem() bool {
	tu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return false
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		return false
	}
	return windows.EqualSid(tu.User.Sid, sysSID)
}

func withPrivileges(names []string, fn func() error) error {
	var tok windows.Token
	if err := windows.OpenProcessToken(
		windows.CurrentProcess(),
		windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY,
		&tok,
	); err != nil {
		return fn()
	}
	defer tok.Close()

	type prevEntry struct {
		state windows.Tokenprivileges
	}
	var prevs []prevEntry
	for _, name := range names {
		p16, err := windows.UTF16PtrFromString(name)
		if err != nil {
			continue
		}
		var luid windows.LUID
		if err := windows.LookupPrivilegeValue(nil, p16, &luid); err != nil {
			continue
		}
		tp := windows.Tokenprivileges{
			PrivilegeCount: 1,
			Privileges: [1]windows.LUIDAndAttributes{{
				Luid:       luid,
				Attributes: windows.SE_PRIVILEGE_ENABLED,
			}},
		}
		var prev windows.Tokenprivileges
		var retLen uint32
		if err := windows.AdjustTokenPrivileges(
			tok,
			false,
			&tp,
			uint32(unsafe.Sizeof(prev)),
			&prev,
			&retLen,
		); err == nil && prev.PrivilegeCount > 0 {
			prevs = append(prevs, prevEntry{state: prev})
		}
	}
	defer func() {
		for i := len(prevs) - 1; i >= 0; i-- {
			st := prevs[i].state
			_ = windows.AdjustTokenPrivileges(tok, false, &st, 0, nil, nil)
		}
	}()
	return fn()
}

func writeCredFile(credPath, password string) error {
	credDir := filepath.Dir(credPath)
	stateDir := filepath.Dir(credDir)
	if stateDir != "" && stateDir != "." && filepath.Dir(stateDir) != stateDir {
		if err := ensureParentDirWindows(stateDir, credDirSDDL()); err != nil {
			return err
		}
		if err := setProtectedDirSecurity(stateDir, credDirSDDL()); err != nil {
			return err
		}
	}
	if err := ensureParentDirWindows(credDir, credDirSDDL()); err != nil {
		return err
	}
	if err := setProtectedDirSecurity(credDir, credDirSDDL()); err != nil {
		return err
	}

	pwBytes := []byte(password)
	defer clear(pwBytes)
	cipher, err := dpapiProtect(pwBytes)
	if err != nil {
		return fmt.Errorf("accounts: protect credential: %w", err)
	}

	tmp, err := os.CreateTemp(credDir, ".cred-*.tmp")
	if err != nil {
		return fmt.Errorf("accounts: create temp credential file: %w", err)
	}
	tmpName := tmp.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(cipher); err != nil {
		return fmt.Errorf("accounts: write credential file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("accounts: close credential file: %w", err)
	}
	if err := setProtectedFileSecurity(tmpName, credFileSDDL()); err != nil {
		return err
	}
	if err := os.Rename(tmpName, credPath); err != nil {
		return fmt.Errorf("accounts: rename credential file %q: %w", credPath, err)
	}
	cleanupTmp = false
	return nil
}

func dpapiProtect(plaintext []byte) ([]byte, error) {
	var inBlob windows.DataBlob
	if len(plaintext) > 0 {
		inBlob.Size = uint32(len(plaintext))
		inBlob.Data = &plaintext[0]
	}
	var outBlob windows.DataBlob
	flags := uint32(windows.CRYPTPROTECT_LOCAL_MACHINE | windows.CRYPTPROTECT_UI_FORBIDDEN)
	if err := windows.CryptProtectData(&inBlob, nil, nil, 0, nil, flags, &outBlob); err != nil {
		return nil, fmt.Errorf("CryptProtectData: %w", err)
	}
	runtime.KeepAlive(plaintext)
	defer func() {
		if outBlob.Data != nil {
			_, _ = windows.LocalFree(windows.Handle(unsafe.Pointer(outBlob.Data)))
		}
	}()
	out := make([]byte, outBlob.Size)
	if outBlob.Size > 0 && outBlob.Data != nil {
		copy(out, unsafe.Slice(outBlob.Data, outBlob.Size))
	}
	return out, nil
}

func dpapiUnprotect(ciphertext []byte) ([]byte, error) {
	if len(ciphertext) == 0 {
		return nil, errs.New(errs.EBadRequest, "accounts: empty credential ciphertext")
	}
	inBlob := windows.DataBlob{
		Size: uint32(len(ciphertext)),
		Data: &ciphertext[0],
	}
	var outBlob windows.DataBlob
	if err := windows.CryptUnprotectData(&inBlob, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &outBlob); err != nil {
		return nil, fmt.Errorf("CryptUnprotectData: %w", err)
	}
	runtime.KeepAlive(ciphertext)
	defer func() {
		if outBlob.Data != nil {
			clear(unsafe.Slice(outBlob.Data, outBlob.Size))
			_, _ = windows.LocalFree(windows.Handle(unsafe.Pointer(outBlob.Data)))
		}
	}()
	out := make([]byte, outBlob.Size)
	if outBlob.Size > 0 && outBlob.Data != nil {
		copy(out, unsafe.Slice(outBlob.Data, outBlob.Size))
	}
	return out, nil
}

// generatePassword returns a cryptographically random ASCII password of exact length
// containing uppercase, lowercase, digits, and safe symbols to satisfy Windows
// password complexity policies without NUL bytes.
func generatePassword(length int) (string, error) {
	if length < 8 {
		return "", fmt.Errorf("password length %d must be at least 8", length)
	}
	const (
		upper  = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
		lower  = "abcdefghijklmnopqrstuvwxyz"
		digits = "0123456789"
		syms   = "!@#%^&*-_=+"
		all    = upper + lower + digits + syms
	)
	classes := []string{upper, lower, digits, syms}
	buf := make([]byte, length)
	defer clear(buf)

	for i, cls := range classes {
		idx, err := randInt(len(cls))
		if err != nil {
			return "", err
		}
		buf[i] = cls[idx]
	}
	for i := len(classes); i < length; i++ {
		idx, err := randInt(len(all))
		if err != nil {
			return "", err
		}
		buf[i] = all[idx]
	}
	for i := length - 1; i > 0; i-- {
		j, err := randInt(i + 1)
		if err != nil {
			return "", err
		}
		buf[i], buf[j] = buf[j], buf[i]
	}
	return string(buf), nil
}

func randInt(n int) (int, error) {
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return 0, err
	}
	return int(v.Int64()), nil
}

func writeDirToTarOS(tw *tar.Writer, rootDir, prefix string) error {
	if _, err := os.Lstat(rootDir); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("accounts: stat home %q: %w", rootDir, err)
	}

	return filepath.WalkDir(rootDir, func(path string, _ fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(rootDir, path)
		if err != nil {
			return err
		}
		tarName := prefix
		if rel != "." {
			tarName = filepath.ToSlash(filepath.Join(prefix, rel))
		}
		var linkTarget string
		if info.Mode()&os.ModeSymlink != 0 {
			linkTarget, err = os.Readlink(path)
			if err != nil {
				return err
			}
		}
		hdr, err := tar.FileInfoHeader(info, linkTarget)
		if err != nil {
			return err
		}
		hdr.Name = tarName
		if info.IsDir() && !strings.HasSuffix(hdr.Name, "/") {
			hdr.Name += "/"
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		finfo, err := f.Stat()
		if err != nil {
			_ = f.Close()
			return err
		}
		if !os.SameFile(info, finfo) || !finfo.Mode().IsRegular() {
			_ = f.Close()
			return fmt.Errorf("accounts: file %q changed during archival", path)
		}
		_, copyErr := io.CopyN(tw, f, finfo.Size())
		closeErr := f.Close()
		if copyErr != nil {
			return copyErr
		}
		return closeErr
	})
}

func osUserName(name string) string { return windowsUserName(name) }
