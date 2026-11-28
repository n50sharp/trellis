package install

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// R33 card 4b: the helper is built by CI and the release script, shipped in the .deb, and so listed in SHA256SUMS
// (release.sh sums every file of the dist tree, so a built linux and windows-amd64 trellis-priv[.exe] is listed).
func TestCIAndReleaseBuildAndShipThePrivHelper(t *testing.T) {
	read := func(rel string) string {
		b, err := os.ReadFile(filepath.Join("..", "..", "..", rel))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	for _, f := range []string{"scripts/ci.sh", "scripts/release.sh"} {
		if !strings.Contains(read(f), "./cmd/trellisd ./cmd/trellis-boot ./cmd/trellis-priv") {
			t.Errorf("%s does not build ./cmd/trellis-priv", f)
		}
	}
	if !strings.Contains(read("scripts/release.sh"), "for b in trellisd trellis-boot trellis-priv; do") {
		t.Error("release.sh does not collect/sign trellis-priv per target")
	}
	ci := read("scripts/ci.sh")
	for _, want := range []string{"linux-amd64/trellis-priv", "linux-arm64/trellis-priv", "windows-amd64/trellis-priv.exe"} {
		if !strings.Contains(ci, want) {
			t.Errorf("ci.sh does not check %s", want)
		}
	}
	deb := read("packaging/linux/build-deb.sh")
	if strings.Count(deb, "trellisd trellis-boot trellis-priv") < 2 {
		t.Error("the .deb must require and install trellis-priv")
	}
}
