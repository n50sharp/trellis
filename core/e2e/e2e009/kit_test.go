//go:build e2e && privileged

// Binds the shared e2e harness (core/e2e/e2ekit, v1.2.0 R207) under the names the e2e009 scenarios use.
package e2e009_test

import (
	"regexp"
	"testing"

	"trellis.dev/core/e2e/e2ekit"
)

type (
	lxdBox             = e2ekit.LXDBox
	parsedJoinArg      = e2ekit.ParsedJoinArg
	canvasStreamItem   = e2ekit.CanvasStreamItem
	canvasStreamReader = e2ekit.CanvasStreamReader
	upstreamCall       = e2ekit.UpstreamCall
	upstreamReply      = e2ekit.UpstreamReply
	upstreamRequest    = e2ekit.UpstreamRequest
	scriptFunc         = e2ekit.ScriptFunc
	fakeUpstream       = e2ekit.FakeUpstream
)

var (
	waitUntil              = e2ekit.WaitUntil
	payloadOf              = e2ekit.PayloadOf
	ofKind                 = e2ekit.OfKind
	mustGenKey             = e2ekit.MustGenKey
	randHex                = e2ekit.RandHex
	findRepoRoot           = e2ekit.FindRepoRoot
	requireNonEmptyFile    = e2ekit.RequireNonEmptyFile
	readGoTags             = e2ekit.ReadGoTags
	resolveLXDImages       = e2ekit.ResolveLXDImages
	sha256FileHex          = e2ekit.SHA256FileHex
	detectHostTailnetLogin = e2ekit.DetectHostTailnetLogin
	resolveChromeDir       = e2ekit.ResolveChromeDir
	extractJoinArg         = e2ekit.ExtractJoinArg
	redactInstallLine      = e2ekit.RedactInstallLine
	parseGetURLHostPort    = e2ekit.ParseGetURLHostPort
	findLinuxDeb           = e2ekit.FindLinuxDeb
	stageGetDir            = e2ekit.StageGetDir
	copyTree               = e2ekit.CopyTree
	startRawTSNet          = e2ekit.StartRawTSNet
	stringVal              = e2ekit.StringVal
	intVal                 = e2ekit.IntVal
	stripSDKTypes          = e2ekit.StripSDKTypes
	resolveNodeModuleFrom  = e2ekit.ResolveNodeModuleFrom
	newCanvasStreamReader  = e2ekit.NewCanvasStreamReader
	callBoxRPC             = e2ekit.CallBoxRPC
	requirePrivileged      = e2ekit.RequirePrivileged
	exeSuffix              = e2ekit.ExeSuffix
	makeTempRoot           = e2ekit.MakeTempRoot
	lxdEnabled             = e2ekit.LXDEnabled
	defaultLXDImages       = e2ekit.DefaultLXDImages
	lxdBridgeIPv4          = e2ekit.LXDBridgeIPv4
	launchLXDBox           = e2ekit.LaunchLXDBox
	logoutContainerTSNet   = e2ekit.LogoutContainerTSNet
	logoutTailnetState     = e2ekit.LogoutTailnetState
	writeOpenAISSE         = e2ekit.WriteOpenAISSE
	writeAnthropicSSE      = e2ekit.WriteAnthropicSSE
	extractSnapshotRef     = e2ekit.ExtractSnapshotRef
	extractPaneID          = e2ekit.ExtractPaneID
	winLaneOn              = e2ekit.WinLaneOn
	winLaneToken           = e2ekit.WinLaneToken
	winLaneGet             = e2ekit.WinLaneGet
)

// e9MarkerRE finds the scenario script marker (E9[s1]) in a model request: the first one in all the text.
var e9MarkerRE = regexp.MustCompile(`E9\[([a-z0-9_-]+)\]`)

func startFakeUpstream(t *testing.T, ip string, script scriptFunc) *fakeUpstream {
	t.Helper()
	return e2ekit.StartFakeUpstream(t, ip, e2ekit.MarkerRule{RE: e9MarkerRE}, script)
}
