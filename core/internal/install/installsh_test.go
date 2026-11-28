package install

import (
	"encoding/base64"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// R33 card 1: packaging/get/install.sh --mode user, run as the normal user against a temp HOME. No root, no network.

func installSh(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("sh installer")
	}
	p, err := filepath.Abs("../../../packaging/get/install.sh")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p); err != nil {
		t.Fatal(err)
	}
	return p
}

func runSh(t *testing.T, home string, extraPath string, args ...string) (string, int) {
	t.Helper()
	cmd := exec.Command("sh", append([]string{installSh(t)}, args...)...)
	path := os.Getenv("PATH")
	if extraPath != "" {
		path = extraPath + string(os.PathListSeparator) + path
	}
	cmd.Env = []string{"PATH=" + path, "HOME=" + home, "TMPDIR=" + t.TempDir()}
	out, err := cmd.CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code = ee.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	return string(out), code
}

func joinArg() string {
	j := `{"v":1,"get_url":"http://127.0.0.1:1","overlord_host":"ov","overlord_node_key":"nodekey:abc","realm_id":"r1","realm_pub":"` +
		strings.Repeat("ab", 32) + `","epoch":1,"sums_sha256":"` + strings.Repeat("0", 64) + `","invite":"","authkey":"tskey-abc","os":"linux"}`
	return "t7." + base64.RawURLEncoding.EncodeToString([]byte(j))
}

func TestInstallShUserCheckOnEmptyHome(t *testing.T) {
	home := t.TempDir()
	out, code := runSh(t, home, "", "--mode", "user", "--check")
	if code != 0 || !strings.Contains(out, "nothing left") {
		t.Fatalf("exit %d: %s", code, out)
	}
}

func TestInstallShDefaultModeIsUser(t *testing.T) {
	home := t.TempDir()
	// Leftover files under the user's dirs are seen by a plain --check: the default is user mode, not /opt and /etc.
	bin := filepath.Join(home, ".local", "share", "trellis", "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bin, "trellisd"), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	out, code := runSh(t, home, "", "--check")
	if code != 1 || !strings.Contains(out, filepath.Join(bin, "trellisd")) {
		t.Fatalf("exit %d: %s", code, out)
	}
}

func TestInstallShBadMode(t *testing.T) {
	out, code := runSh(t, t.TempDir(), "", "--mode", "root", "--check")
	if code != 2 || !strings.Contains(out, "--mode must be user") {
		t.Fatalf("exit %d: %s", code, out)
	}
}

func TestInstallShSystemModeNeedsRoot(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("running as root")
	}
	out, code := runSh(t, t.TempDir(), "", "--mode", "system", "--check")
	if code != 3 || !strings.Contains(out, "run as root") {
		t.Fatalf("exit %d: %s", code, out)
	}
}

func TestInstallShUserRefusesAsRoot(t *testing.T) {
	if os.Getuid() != 0 {
		t.Skip("needs root")
	}
	out, code := runSh(t, t.TempDir(), "", "--mode", "user", "--check")
	if code != 3 || !strings.Contains(out, "normal user") {
		t.Fatalf("exit %d: %s", code, out)
	}
}

func TestInstallShUserRefusesBesideRunningSystemInstall(t *testing.T) {
	bin := t.TempDir()
	stub := "#!/bin/sh\ncase \"$*\" in *is-active*) exit 0 ;; esac\nexit 1\n"
	if err := os.WriteFile(filepath.Join(bin, "systemctl"), []byte(stub), 0o755); err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	out, code := runSh(t, home, bin, "--mode", "user", joinArg())
	if code != 3 || !strings.Contains(out, "already running") || !strings.Contains(out, "second copy") {
		t.Fatalf("exit %d: %s", code, out)
	}
	if _, err := os.Stat(filepath.Join(home, ".local")); err == nil {
		t.Fatal("a refused install must write nothing under the home dir")
	}
}

func TestInstallShUserUninstallRemovesUserFilesOnly(t *testing.T) {
	home := t.TempDir()
	data := filepath.Join(home, ".local", "share", "trellis")
	unit := filepath.Join(home, ".config", "systemd", "user", "trellis-boot.service")
	for _, d := range []string{filepath.Join(data, "bin"), filepath.Join(data, "core"), filepath.Dir(unit), filepath.Join(home, ".config", "trellis")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range []string{unit, filepath.Join(data, "bin", "trellisd"), filepath.Join(data, "core", "ledger.db")} {
		if err := os.WriteFile(f, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	out, code := runSh(t, home, "", "--mode", "user", "--no-service", "--uninstall")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, out)
	}
	if _, err := os.Stat(unit); err == nil {
		t.Error("unit not removed")
	}
	if _, err := os.Stat(filepath.Join(data, "bin")); err == nil {
		t.Error("bin dir not removed")
	}
	if _, err := os.Stat(filepath.Join(data, "core", "ledger.db")); err != nil {
		t.Error("state must be kept without --purge")
	}
	out, code = runSh(t, home, "", "--mode", "user", "--no-service", "--uninstall", "--purge")
	if code != 0 {
		t.Fatalf("purge exit %d: %s", code, out)
	}
	if _, err := os.Stat(data); err == nil {
		t.Error("purge left the data dir")
	}
}

// R33 card 4a: --isolation belongs to a user install only; a system install already has per-agent accounts.
func TestInstallShIsolationOnlyWithUserMode(t *testing.T) {
	home := t.TempDir()
	out, code := runSh(t, home, "", "--mode", "system", "--isolation", "--check")
	if code != 2 || !strings.Contains(out, "--isolation adds the admin helper to a user install") {
		t.Fatalf("exit %d: %s", code, out)
	}
	out, code = runSh(t, home, "", "--mode", "user", "--isolation", "--check")
	if code != 0 {
		t.Fatalf("user --isolation --check: exit %d: %s", code, out)
	}
}

// Without --isolation the script never mentions running the helper installer in a path it takes; the flag is the only switch.
func TestInstallShHelperStepIsGatedByIsolation(t *testing.T) {
	b, err := os.ReadFile(installSh(t))
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	i := strings.Index(s, `"$BIN/trellis-priv" install`)
	if i < 0 {
		t.Fatal("no helper install step")
	}
	gate := strings.LastIndex(s[:i], `if [ "$ISOLATION" = 1 ]`)
	if gate < 0 || strings.Contains(s[gate:i], "\nfi\n") {
		t.Fatal("helper install is not inside an ISOLATION=1 branch")
	}
}
