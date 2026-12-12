//go:build e2e && privileged

// Binds the shared e2e harness (core/e2e/e2ekit, v1.2.0 R207) under the names the e2e005 scenarios use. e2e005 keeps its own findRepoRoot, requirePrivileged, Windows makeTempRoot and its older fake upstream (see e2ekit keptCopies).
package e2e005_test

import (
	"os/exec"
	"testing"
	"time"

	"trellis.dev/core/e2e/e2ekit"
)

type (
	upstreamCall = e2ekit.UpstreamCall
)

var (
	payloadOf = e2ekit.PayloadOf
	ofKind    = e2ekit.OfKind
	exeSuffix = e2ekit.ExeSuffix
)

// waitUntil polls every 100 ms, as e2e005 always has.
func waitUntil(t *testing.T, timeout time.Duration, desc string, pred func() bool) {
	t.Helper()
	e2ekit.WaitUntilEvery(t, timeout, 100*time.Millisecond, desc, pred)
}

// stripSDKTypes runs the shared stripper with the node on PATH (e2e005 has no staged node).
func stripSDKTypes(t *testing.T, sdkDir string) {
	t.Helper()
	nodeExe, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("stripSDKTypes: node not found: %v", err)
	}
	e2ekit.StripSDKTypes(t, sdkDir, nodeExe)
}
