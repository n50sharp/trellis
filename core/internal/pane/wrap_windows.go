//go:build windows

// Package pane Windows launch builder: runs pinned headless Chromium directly as
// the agent OS user (no bwrap) with no inherited handles (loopback CDP bridge) (spec 010
// design decision 5, scenario 6).
package pane

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// WrapLaunch builds the Windows supervisor.Spec for Chromium directly as the
// agent OS user with no inherited handles (loopback CDP bridge). The caller must close the
// returned files after Launch.
func WrapLaunch(_ sandbox.Mechanism, _ string, ag accounts.Agent, caps supervisor.Caps,
	_ []string, exe string, args []string, cdpIn, cdpOut *os.File, stdout, stderr io.Writer) (supervisor.Spec, []*os.File, error) {
	if cdpIn == nil || cdpOut == nil {
		return supervisor.Spec{}, nil, errs.New(errs.E_BAD_REQUEST, "pane: cdpIn and cdpOut pipes are required")
	}
	root := strings.TrimSpace(os.Getenv("SystemRoot"))
	if root == "" {
		root = `C:\Windows`
	}
	// Chrome gets no inherited handles: CDP goes over a loopback WebSocket that bridgeCDP
	// (bridge.go) joins to the pipe pair, which the bridge now owns and closes.
	if dir := profileDirFromArgs(args); dir != "" {
		_ = os.Remove(filepath.Join(dir, devToolsActivePort)) // a stale port from a dead run
		go func() { _ = bridgeCDP(context.Background(), dir, cdpIn, cdpOut) }()
	} else {
		return supervisor.Spec{}, nil, errs.New(errs.E_BAD_REQUEST, "pane: --user-data-dir missing from argv")
	}
	return supervisor.Spec{
		Principal: "agent:" + ag.Name,
		Kind:      supervisor.KindAgent,
		OSUser:    ag.OSUser,
		Exe:       exe,
		Args:      append([]string(nil), args...),
		Env: []string{
			"USERPROFILE=" + ag.Home,
			"HOME=" + ag.Home,
			"SystemRoot=" + root,
			"PATH=" + filepath.Join(root, "System32") + ";" + root,
			"TEMP=" + ag.Home,
			"TMP=" + ag.Home,
		},
		Dir:    ag.Home,
		Caps:   caps,
		Stdout: stdout,
		Stderr: stderr,
	}, nil, nil
}
