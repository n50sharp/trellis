//go:build e2e && privileged && windows

// Windows compile stubs for core/e2e/e2e008 (spec 008 acceptance suite is Linux-only;
// Windows minion panes are deferred to sprint 10 per specs/008-app-control-slice/spec.md).
package e2e008_test

import (
	"fmt"
	"os"
	"testing"
)

func requirePrivileged(t *testing.T) {
	t.Helper()
	t.Skip("e2e008 app control slice runs on Linux (LXD overlord, LXD minion, shop app container)")
}

func exeSuffix() string { return ".exe" }

func makeTempRoot(t *testing.T, prefix string) string {
	t.Helper()
	dir, err := os.MkdirTemp("", prefix)
	if err != nil {
		t.Fatalf("MkdirTemp(%s): %v", prefix, err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func lxdEnabled() bool           { return false }
func defaultLXDImages() []string { return nil }
func lxdBridgeIPv4(t *testing.T) string {
	t.Helper()
	return "127.0.0.1"
}

type lxdBox struct{ name string }

func launchLXDBox(t *testing.T, _, _ string, _ bool) *lxdBox {
	t.Helper()
	return &lxdBox{}
}
func (*lxdBox) delete()                                     {}
func (*lxdBox) ipv4(t *testing.T) string                    { t.Helper(); return "" }
func (*lxdBox) addProxyDevice(t *testing.T, _, _, _ string) { t.Helper() }
func (*lxdBox) removeDevice(string)                         {}
func (*lxdBox) exec(...string) (string, error)              { return "", fmt.Errorf("lxd unsupported on windows") }
func (*lxdBox) mustExec(t *testing.T, _ ...string) string   { t.Helper(); return "" }
func (*lxdBox) installNodeLibs(t *testing.T)                { t.Helper() }
func (*lxdBox) pushFile(t *testing.T, _, _ string)          { t.Helper() }
func (*lxdBox) pushDir(t *testing.T, _, _ string)           { t.Helper() }
func (*lxdBox) pullFile(t *testing.T, _, _ string)          { t.Helper() }
func (*lxdBox) writeFile(t *testing.T, _ string, _ []byte, _ os.FileMode) {
	t.Helper()
}
func logoutContainerTSNet(_ *testing.T, _ *lxdBox, _, _, _ string) {}
func logoutTailnetState(_, _ string)                               {}

func (*lxdBox) diag() string { return "" }
