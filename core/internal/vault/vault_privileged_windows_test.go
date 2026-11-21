//go:build privileged && windows

package vault

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modNetapi32     = windows.NewLazySystemDLL("netapi32.dll")
	modAdvapi32     = windows.NewLazySystemDLL("advapi32.dll")
	procNetUserAdd  = modNetapi32.NewProc("NetUserAdd")
	procNetUserDel  = modNetapi32.NewProc("NetUserDel")
	procLogonUserW  = modAdvapi32.NewProc("LogonUserW")
	procImpersonate = modAdvapi32.NewProc("ImpersonateLoggedOnUser")
)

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

// E19-S01: vault.key (DPAPI machine blob) and vault.json carry a protected SYSTEM+Administrators
// DACL; a normal local user gets access denied when opening them.
func TestPrivilegedVaultFilesUnreadableByNormalUser(t *testing.T) {
	if !windows.GetCurrentProcessToken().IsElevated() {
		t.Skip("privileged test requires Administrator or LocalSystem")
	}
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	suffix := hex.EncodeToString(b)
	// Pre-created dir inherits ProgramData's ACL (Users may read), so the denial is the files' own DACL.
	dir := filepath.Join(base, "trellis-test-vault-"+suffix)
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	v, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := v.Put(ScopeNode, "anthropic", []byte("sk-priv-test"), "admin"); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{KeyFile, FileName} {
		sd, err := windows.GetNamedSecurityInfo(filepath.Join(dir, f), windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		if s := sd.String(); !strings.HasPrefix(s, "D:P") || strings.Count(s, "(") != 2 ||
			!strings.Contains(s, ";;;SY)") || !strings.Contains(s, ";;;BA)") {
			t.Fatalf("%s DACL = %s", f, s)
		}
	}

	name := "trellis-test-v" + suffix // <= 20 chars (LM20_UNLEN)
	pass := "Tv!" + hex.EncodeToString(b) + "aZ9#" + strings.ToUpper(suffix)
	u16, _ := windows.UTF16PtrFromString(name)
	p16, _ := windows.UTF16PtrFromString(pass)
	ui := userInfo1{Name: u16, Password: p16, Priv: 1, Flags: 0x0001 | 0x10000} // USER_PRIV_USER, UF_SCRIPT|UF_DONT_EXPIRE_PASSWD
	var parmErr uint32
	if r, _, _ := procNetUserAdd.Call(0, 1, uintptr(unsafe.Pointer(&ui)), uintptr(unsafe.Pointer(&parmErr))); r != 0 {
		t.Fatalf("NetUserAdd(%s) = %d (parm %d)", name, r, parmErr)
	}
	runtime.KeepAlive(&ui)
	t.Cleanup(func() { _, _, _ = procNetUserDel.Call(0, uintptr(unsafe.Pointer(u16))) })

	dot, _ := windows.UTF16PtrFromString(".")
	var tok windows.Token
	var lerr error
	for _, logonType := range []uintptr{2, 3} { // LOGON32_LOGON_INTERACTIVE, LOGON32_LOGON_NETWORK
		r, _, e := procLogonUserW.Call(uintptr(unsafe.Pointer(u16)), uintptr(unsafe.Pointer(dot)), uintptr(unsafe.Pointer(p16)), logonType, 0, uintptr(unsafe.Pointer(&tok)))
		if r != 0 {
			lerr = nil
			break
		}
		lerr = e
	}
	if lerr != nil {
		t.Fatalf("LogonUserW(%s): %v", name, lerr)
	}
	defer tok.Close()

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if r, _, e := procImpersonate.Call(uintptr(tok)); r == 0 {
		t.Fatalf("ImpersonateLoggedOnUser: %v", e)
	}
	var errsSeen []error
	for _, f := range []string{KeyFile, FileName} {
		fh, err := os.Open(filepath.Join(dir, f))
		if err == nil {
			fh.Close()
		}
		errsSeen = append(errsSeen, err)
	}
	if err := windows.RevertToSelf(); err != nil {
		t.Fatalf("RevertToSelf: %v", err)
	}
	for i, err := range errsSeen {
		if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
			t.Fatalf("open %d as %s: %v, want access denied", i, name, err)
		}
	}
}
