//go:build privileged && windows

package stop

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestStopFilePrivilegedWindowsACL(t *testing.T) {
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	dir := filepath.Join(base, "trellis-test-stop")
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	st, err := NewStore(Config{StateDir: dir})
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	if err := st.Set(context.Background(), "admin", false); err != nil {
		t.Fatalf("Set: %v", err)
	}

	sd, err := windows.GetNamedSecurityInfo(
		st.Path(),
		windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION,
	)
	if err != nil {
		t.Fatalf("GetNamedSecurityInfo: %v", err)
	}
	ctrl, _, err := sd.Control()
	if err != nil {
		t.Fatal(err)
	}
	if ctrl&windows.SE_DACL_PROTECTED == 0 {
		t.Fatalf("stop.json DACL is not protected (ctrl=%#x)", ctrl)
	}
	owner, _, err := sd.Owner()
	if err != nil {
		t.Fatal(err)
	}
	sysSID, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		t.Fatal(err)
	}
	if !windows.EqualSid(owner, sysSID) {
		t.Fatalf("stop.json owner = %s, want SYSTEM (%s)", owner, sysSID)
	}
	sddl := sd.String()
	for _, forbidden := range []string{";;;AU)", ";;;WD)", ";;;BU)"} {
		if strings.Contains(sddl, forbidden) {
			t.Fatalf("stop.json SDDL contains non-admin ACE %s: %s", forbidden, sddl)
		}
	}
}
