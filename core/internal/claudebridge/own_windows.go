package claudebridge

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// System is the bridge of this install. Running as the system account it starts only Kheira's own copy of Claude Code,
// which it makes and keeps up to date in the background; in a user-level install it starts the claude on PATH.
func System(workDir string) *Bridge {
	b := New("claude", workDir)
	if !isSystemAccount() {
		return b
	}
	b.own = &own{
		dir:  ownDir(os.Getenv("ProgramFiles")),
		path: ownPath(os.Getenv("SystemRoot")),
		find: func() (string, error) {
			found, err := exec.LookPath(b.command)
			if err != nil {
				return "", err
			}
			return nativeProgram(found), nil
		},
		version:  fileVersion,
		signedBy: signedBy,
		closeDir: closedDir,
		log:      func(line string) { fmt.Fprintln(os.Stderr, "trellisd: "+line) },
	}
	go b.own.keep(time.Now(), time.Tick(time.Minute))
	return b
}

func isSystemAccount() bool {
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	return err == nil && u.User.Sid.IsWellKnown(windows.WinLocalSystemSid)
}

// closedDir makes dir and lets only the system account and administrators in: a copy is not readable before it is
// checked, and nobody else can put a program there.
func closedDir(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
}

// fileVersion reads the version Windows shows in the file's properties.
func fileVersion(file string) (version, error) {
	size, err := windows.GetFileVersionInfoSize(file, nil)
	if err != nil {
		return version{}, err
	}
	block := make([]byte, size)
	if err := windows.GetFileVersionInfo(file, 0, size, unsafe.Pointer(&block[0])); err != nil {
		return version{}, err
	}
	var info *windows.VS_FIXEDFILEINFO
	var n uint32
	if err := windows.VerQueryValue(unsafe.Pointer(&block[0]), `\`, unsafe.Pointer(&info), &n); err != nil {
		return version{}, err
	}
	if info == nil || n < uint32(unsafe.Sizeof(*info)) {
		return version{}, errors.New("the file names no version")
	}
	v := version{int(info.FileVersionMS >> 16), int(info.FileVersionMS & 0xffff), int(info.FileVersionLS >> 16)}
	if v == (version{}) {
		return v, errors.New("the file names no version")
	}
	return v, nil
}

var (
	wintrust   = windows.NewLazySystemDLL("wintrust.dll")
	provData   = wintrust.NewProc("WTHelperProvDataFromStateData")
	provSigner = wintrust.NewProc("WTHelperGetProvSignerFromChain")
	provCert   = wintrust.NewProc("WTHelperGetProvCertFromChain")
)

// signedBy checks the Authenticode signature of file and names its signer. The name comes from the certificate Windows
// just checked the file against, not from the list of certificates inside the file, which can hold any others.
func signedBy(file string) (string, error) {
	name16, err := windows.UTF16PtrFromString(file)
	if err != nil {
		return "", err
	}
	data := &windows.WinTrustData{
		Size:             uint32(unsafe.Sizeof(windows.WinTrustData{})),
		UIChoice:         windows.WTD_UI_NONE,
		RevocationChecks: windows.WTD_REVOKE_NONE,
		UnionChoice:      windows.WTD_CHOICE_FILE,
		StateAction:      windows.WTD_STATEACTION_VERIFY,
		FileOrCatalogOrBlobOrSgnrOrCert: unsafe.Pointer(&windows.WinTrustFileInfo{
			Size:     uint32(unsafe.Sizeof(windows.WinTrustFileInfo{})),
			FilePath: name16,
		}),
	}
	err = windows.WinVerifyTrustEx(windows.InvalidHWND, &windows.WINTRUST_ACTION_GENERIC_VERIFY_V2, data)
	defer func() {
		data.StateAction = windows.WTD_STATEACTION_CLOSE
		_ = windows.WinVerifyTrustEx(windows.InvalidHWND, &windows.WINTRUST_ACTION_GENERIC_VERIFY_V2, data)
	}()
	if err != nil {
		return "", err
	}
	unknown := errors.New("Windows does not say who signed it")
	prov, _, _ := provData.Call(uintptr(data.StateData))
	if prov == 0 {
		return "", unknown
	}
	signer, _, _ := provSigner.Call(prov, 0, 0, 0)
	if signer == 0 {
		return "", unknown
	}
	// CRYPT_PROVIDER_CERT, of which only the certificate is needed; it belongs to data's state.
	var cert *struct {
		size uint32
		ctx  *windows.CertContext
	}
	r, _, _ := provCert.Call(signer, 0)
	if r == 0 {
		return "", unknown
	}
	if *(*uintptr)(unsafe.Pointer(&cert)) = r; cert.ctx == nil {
		return "", unknown
	}
	buf := make([]uint16, 256)
	n := windows.CertGetNameString(cert.ctx, windows.CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, nil, &buf[0], uint32(len(buf)))
	if n <= 1 {
		return "", unknown
	}
	return windows.UTF16ToString(buf[:n]), nil
}
