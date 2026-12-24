// Package winname reports names Windows reserves for DOS devices.
//
// Design reference: docs/v1.5.0/ax13-linux-folders.md section 5.10 (moved from
// core/internal/policy/policy.go).
package winname

import "strings"

// Reserved reports whether name is a Windows reserved device name.
// Any letter case matches; only the part before the first dot counts, and
// trailing spaces and dots are ignored.
func Reserved(name string) bool {
	s := strings.TrimRight(name, ". ")
	if idx := strings.IndexByte(s, '.'); idx >= 0 {
		s = s[:idx]
	}
	s = strings.ToLower(strings.TrimRight(s, ". "))
	switch s {
	case "con", "prn", "aux", "nul", "conin$", "conout$", "clock$":
		return true
	case "com0", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
		"com\u00b9", "com\u00b2", "com\u00b3":
		return true
	case "lpt0", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
		"lpt\u00b9", "lpt\u00b2", "lpt\u00b3":
		return true
	default:
		return false
	}
}
