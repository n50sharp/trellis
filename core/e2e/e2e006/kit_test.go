//go:build e2e && privileged

// Binds the shared e2e harness (core/e2e/e2ekit, v1.2.0 R207) under the names the e2e006 scenarios use. e2e006 keeps its own LXD box (pushFile sets a mode), opt-in lxdEnabled, requirePrivileged and Windows makeTempRoot (see e2ekit keptCopies).
package e2e006_test

import (
	"testing"
	"time"

	"trellis.dev/core/e2e/e2ekit"
)

var (
	payloadOf           = e2ekit.PayloadOf
	ofKind              = e2ekit.OfKind
	mustGenKey          = e2ekit.MustGenKey
	randHex             = e2ekit.RandHex
	findRepoRoot        = e2ekit.FindRepoRoot
	requireNonEmptyFile = e2ekit.RequireNonEmptyFile
	exeSuffix           = e2ekit.ExeSuffix
	startRawTSNet       = e2ekit.StartRawTSNet
)

// waitUntil polls every 200 ms, as e2e006 always has.
func waitUntil(t *testing.T, timeout time.Duration, desc string, pred func() bool) {
	t.Helper()
	e2ekit.WaitUntilEvery(t, timeout, 200*time.Millisecond, desc, pred)
}

func logoutTailnetState(t *testing.T, stateDir, hostname string) {
	if t != nil {
		t.Helper()
	}
	e2ekit.LogoutTailnetState(stateDir, hostname)
}
