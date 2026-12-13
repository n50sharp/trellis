//go:build windows

// Unprivileged Windows unit tests for package accounts (E05-S03, architecture 3.4).
package accounts

import (
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"

	"trellis.dev/core/internal/errs"
)

func TestWindowsDefaultConfigAndCredPath(t *testing.T) {
	def := DefaultConfig()
	if def.HomesDir != `C:\ProgramData\Trellis\agents` {
		t.Errorf("HomesDir = %q, want C:\\ProgramData\\Trellis\\agents", def.HomesDir)
	}
	if def.WorkspacesDir != `C:\ProgramData\Trellis\ws` {
		t.Errorf("WorkspacesDir = %q, want C:\\ProgramData\\Trellis\\ws", def.WorkspacesDir)
	}
	if def.ArchiveDir != `C:\ProgramData\Trellis\archive` {
		t.Errorf("ArchiveDir = %q, want C:\\ProgramData\\Trellis\\archive", def.ArchiveDir)
	}
	if def.StateDir != `C:\ProgramData\Trellis\core` {
		t.Errorf("StateDir = %q, want C:\\ProgramData\\Trellis\\core", def.StateDir)
	}

	tmp := t.TempDir()
	mgr, err := NewManager(Config{
		HomesDir:      filepath.Join(tmp, "agents"),
		WorkspacesDir: filepath.Join(tmp, "ws"),
		ArchiveDir:    filepath.Join(tmp, "archive"),
		StateDir:      filepath.Join(tmp, "core"),
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if got, want := mgr.CredPath("coder"), filepath.Join(tmp, "core", "agents", "coder.cred"); got != want {
		t.Errorf("CredPath = %q, want %q", got, want)
	}
}

func TestWindowsDACLBuilderParsesAndProtects(t *testing.T) {
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		t.Fatalf("CreateWellKnownSid(SYSTEM): %v", err)
	}
	agentSID, err := windows.CreateWellKnownSid(windows.WinBuiltinUsersSid)
	if err != nil {
		t.Fatalf("CreateWellKnownSid(Users): %v", err)
	}

	for _, tc := range []struct {
		name string
		sddl string
	}{
		{"agentDir", agentDirSDDL(agentSID.String())},
		{"parentDir", parentDirSDDL()},
		{"credDir", credDirSDDL()},
		{"credFile", credFileSDDL()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sd, err := windows.SecurityDescriptorFromString(tc.sddl)
			if err != nil {
				t.Fatalf("SecurityDescriptorFromString(%q): %v", tc.sddl, err)
			}
			ctrl, _, err := sd.Control()
			if err != nil {
				t.Fatalf("sd.Control: %v", err)
			}
			if ctrl&windows.SE_DACL_PROTECTED == 0 {
				t.Errorf("expected SE_DACL_PROTECTED in %q (ctrl=%#x)", tc.sddl, ctrl)
			}
			dacl, _, err := sd.DACL()
			if err != nil || dacl == nil {
				t.Fatalf("sd.DACL: dacl=%v err=%v", dacl, err)
			}
			if !strings.Contains(tc.sddl, sysSID.String()) && !strings.Contains(tc.sddl, "SY") {
				t.Errorf("expected SYSTEM in SDDL %q", tc.sddl)
			}
		})
	}
}

func TestDPAPIRoundTrip(t *testing.T) {
	secret, err := generatePassword(32)
	if err != nil {
		t.Fatalf("generatePassword: %v", err)
	}
	if len(secret) != 32 {
		t.Fatalf("len(secret) = %d, want 32", len(secret))
	}

	cipher, err := dpapiProtect([]byte(secret))
	if err != nil {
		t.Fatalf("dpapiProtect: %v", err)
	}
	if string(cipher) == secret || strings.Contains(string(cipher), secret) {
		t.Fatal("dpapiProtect returned plaintext")
	}

	plain, err := dpapiUnprotect(cipher)
	if err != nil {
		t.Fatalf("dpapiUnprotect: %v", err)
	}
	if string(plain) != secret {
		t.Fatalf("dpapiUnprotect mismatch")
	}

	tmp := t.TempDir()
	mgr, err := NewManager(Config{
		HomesDir:      filepath.Join(tmp, "agents"),
		WorkspacesDir: filepath.Join(tmp, "ws"),
		ArchiveDir:    filepath.Join(tmp, "archive"),
		StateDir:      filepath.Join(tmp, "core"),
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := mgr.Credential("coder"); err == nil || !strings.Contains(err.Error(), errs.E_NOT_FOUND) {
		t.Fatalf("Credential(missing) = %v, want %s", err, errs.E_NOT_FOUND)
	}
}

// Every SDDL the package writes must parse on a real Windows host (an invalid
// right abbreviation such as "RX" is only caught by the OS, not by a string test).
func TestSDDLBuildersParse(t *testing.T) {
	sid, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		t.Fatal(err)
	}
	for name, s := range map[string]string{
		"agentDir":  agentDirSDDL(sid.String()),
		"parentDir": parentDirSDDL(),
		"credDir":   credDirSDDL(),
		"credFile":  credFileSDDL(),
	} {
		if _, err := windows.SecurityDescriptorFromString(s); err != nil {
			t.Errorf("%s SDDL %q does not parse: %v", name, s, err)
		}
	}
}
