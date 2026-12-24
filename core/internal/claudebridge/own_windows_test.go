package claudebridge

import (
	"os"
	"path/filepath"
	"testing"
)

// A test program is not signed, and a file of Windows is signed by somebody else.
func TestSignedByRefusesOthers(t *testing.T) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{self, filepath.Join(os.Getenv("SystemRoot"), "System32", "ntdll.dll")} {
		if signer, err := signedBy(file); err == nil && signer == ownSigner {
			t.Errorf("%s: signer %q", file, signer)
		}
	}
	if signer, err := signedBy(self); err == nil {
		t.Errorf("an unsigned program passed as signed by %q", signer)
	}
}

// The real check: KHEIRA_REAL_CLAUDE names a claude.exe on this machine. It is read, not started.
func TestRealClaudeSignatureAndVersion(t *testing.T) {
	file := os.Getenv("KHEIRA_REAL_CLAUDE")
	if file == "" {
		t.Skip("set KHEIRA_REAL_CLAUDE to the path of an installed claude.exe")
	}
	if signer, err := signedBy(file); err != nil || signer != ownSigner {
		t.Errorf("signer %q, %v, want %q", signer, err, ownSigner)
	}
	v, err := fileVersion(file)
	if err != nil || v[0] < 2 {
		t.Errorf("version %v, %v", v, err)
	}
	t.Logf("%s is version %v", file, v)
}
