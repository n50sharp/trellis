//go:build e2e && windows

// Windows compile stubs of the shared e2e harness LXD helpers (e2e009 version): LXD runs only on the Linux host,
// so on a Windows minion every box call is a no-op and LXDEnabled is false.
package e2ekit

import (
	"fmt"
	"os"
	"testing"
)

// RequirePrivileged skips: the LXD suites (e2e008, e2e009) run their scenarios on Linux; the Windows lane runs
// only its TestWinLane_ checks, which do not call this.
func RequirePrivileged(t *testing.T) {
	t.Helper()
	t.Skip("app control slice runs on Linux (LXD overlord, LXD minion, shop app container)")
}

func ExeSuffix() string { return ".exe" }

func MakeTempRoot(t *testing.T, prefix string) string {
	t.Helper()
	dir, err := os.MkdirTemp("", prefix)
	if err != nil {
		t.Fatalf("MkdirTemp(%s): %v", prefix, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func LXDEnabled() bool           { return false }
func DefaultLXDImages() []string { return nil }
func LXDBridgeIPv4(t *testing.T) string {
	t.Helper()
	return "127.0.0.1"
}

type LXDBox struct{ Name string }

func LaunchLXDBox(t *testing.T, _, _ string, _ bool) *LXDBox {
	t.Helper()
	return &LXDBox{}
}
func (*LXDBox) Delete()                                     {}
func (*LXDBox) IPv4(t *testing.T) string                    { t.Helper(); return "" }
func (*LXDBox) AddProxyDevice(t *testing.T, _, _, _ string) { t.Helper() }
func (*LXDBox) RemoveDevice(string)                         {}
func (*LXDBox) Exec(...string) (string, error)              { return "", fmt.Errorf("lxd unsupported on windows") }
func (*LXDBox) MustExec(t *testing.T, _ ...string) string   { t.Helper(); return "" }
func (*LXDBox) InstallNodeLibs(t *testing.T)                { t.Helper() }
func (*LXDBox) PushFile(t *testing.T, _, _ string)          { t.Helper() }
func (*LXDBox) PushDir(t *testing.T, _, _ string)           { t.Helper() }
func (*LXDBox) PullFile(t *testing.T, _, _ string)          { t.Helper() }
func (*LXDBox) WriteFile(t *testing.T, _ string, _ []byte, _ os.FileMode) {
	t.Helper()
}
func LogoutContainerTSNet(_ *testing.T, _ *LXDBox, _, _, _ string) {}

func (*LXDBox) Diag() string { return "" }
