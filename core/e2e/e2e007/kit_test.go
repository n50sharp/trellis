//go:build e2e && privileged

// Binds the shared e2e harness (core/e2e/e2ekit, v1.2.0 R207) under the names the e2e007 scenarios use. e2e007 keeps its own launchLXDBox, restartBox, logoutContainerTSNet, requirePrivileged, Windows makeTempRoot and its older fake upstream (see e2ekit keptCopies).
package e2e007_test

import (
	"testing"
	"time"

	"trellis.dev/core/e2e/e2ekit"
)

type (
	lxdBox        = e2ekit.LXDBox
	parsedJoinArg = e2ekit.ParsedJoinArg
	upstreamCall  = e2ekit.UpstreamCall
)

var (
	payloadOf             = e2ekit.PayloadOf
	ofKind                = e2ekit.OfKind
	mustGenKey            = e2ekit.MustGenKey
	randHex               = e2ekit.RandHex
	findRepoRoot          = e2ekit.FindRepoRoot
	requireNonEmptyFile   = e2ekit.RequireNonEmptyFile
	resolveLXDImages      = e2ekit.ResolveLXDImages
	extractJoinArg        = e2ekit.ExtractJoinArg
	redactInstallLine     = e2ekit.RedactInstallLine
	parseGetURLHostPort   = e2ekit.ParseGetURLHostPort
	stageGetDir           = e2ekit.StageGetDir
	copyTree              = e2ekit.CopyTree
	startRawTSNet         = e2ekit.StartRawTSNet
	stripSDKTypes         = e2ekit.StripSDKTypes
	resolveNodeModuleFrom = e2ekit.ResolveNodeModuleFrom
	exeSuffix             = e2ekit.ExeSuffix
	lxdEnabled            = e2ekit.LXDEnabled
	defaultLXDImages      = e2ekit.DefaultLXDImages
)

// waitUntil polls every 200 ms, as e2e007 always has.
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
