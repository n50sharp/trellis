//go:build windows

package stop

import (
	"testing"

	"golang.org/x/sys/windows"
)

func TestStopWindowsSDDLBuildersParse(t *testing.T) {
	for name, sddl := range map[string]string{
		"dir":  stopDirSDDL,
		"file": stopFileSDDL,
	} {
		sd, err := windows.SecurityDescriptorFromString(sddl)
		if err != nil {
			t.Fatalf("%s SDDL %q failed to parse: %v", name, sddl, err)
		}
		ctrl, _, err := sd.Control()
		if err != nil {
			t.Fatalf("%s sd.Control: %v", name, err)
		}
		if ctrl&windows.SE_DACL_PROTECTED == 0 {
			t.Errorf("%s SDDL %q missing SE_DACL_PROTECTED", name, sddl)
		}
	}
}
