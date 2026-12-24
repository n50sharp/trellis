// Unit tests for package winname (docs/v1.5.0/ax13-linux-folders.md section 5.10).
package winname

import "testing"

func TestReserved(t *testing.T) {
	reserved := []string{
		"con",
		"CON",
		"con.txt",
		"con ",
		"nul",
		"prn",
		"aux",
		"com1",
		"lpt9",
		"conin$",
		"conout$",
		"clock$",
		"com0",
		"lpt0",
		"com\u00b9",
		"com\u00b2",
		"com\u00b3",
		"lpt\u00b9",
		"lpt\u00b2",
		"lpt\u00b3",
		"AUX.toml",
		"NUL .txt",
		"Con..",
	}
	for _, name := range reserved {
		if !Reserved(name) {
			t.Errorf("Reserved(%q) = false, want true", name)
		}
	}

	notReserved := []string{
		"console",
		"auxiliary",
		"com10",
		"nulls",
		"a-con",
		"",
		"printer",
		"lpt10",
		"con-1",
	}
	for _, name := range notReserved {
		if Reserved(name) {
			t.Errorf("Reserved(%q) = true, want false", name)
		}
	}
}
