//go:build linux

package pane

import (
	"io"
	"os"
	"path/filepath"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// PaneSeccompFD is the bwrap --seccomp fd for kind pane so CDP pipes occupy fds 3 and 4 (spike O8a).
const PaneSeccompFD = 5

// WrapLaunch builds the sandboxed supervisor.Spec for Chromium with cdpIn/cdpOut on fds 3/4
// and seccomp (under bwrap) on fd 5. The caller must close the returned files after Launch.
func WrapLaunch(mech sandbox.Mechanism, selfExe string, ag accounts.Agent, caps supervisor.Caps,
	extraRO []string, exe string, args []string, cdpIn, cdpOut *os.File, stdout, stderr io.Writer) (supervisor.Spec, []*os.File, error) {
	seen := map[string]bool{}
	var ro []string
	addRO := func(p string) {
		if p = filepath.Clean(p); p != "" && p != "." && !seen[p] {
			seen[p] = true
			ro = append(ro, p)
		}
	}
	addRO(filepath.Dir(exe))
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		addRO(filepath.Dir(real))
	}
	for _, p := range extraRO {
		addRO(p)
	}
	view := sandbox.View{Workspace: ag.Workspace, Home: ag.Home, ReadOnly: ro}
	resolved, exe2, args2, err := sandbox.WrapWithSeccompFD(mech, view, PaneSeccompFD, selfExe, exe, args)
	if err != nil {
		return supervisor.Spec{}, nil, err
	}
	extra, toClose := []*os.File{cdpIn, cdpOut}, []*os.File{cdpIn, cdpOut}
	if resolved.Name == sandbox.ModeBwrap {
		sf, err := sandbox.SeccompFilterPipe()
		if err != nil {
			return supervisor.Spec{}, nil, err
		}
		extra = append(extra, sf)
		toClose = append(toClose, sf)
	}
	return supervisor.Spec{
		Principal:  "agent:" + ag.Name,
		Kind:       supervisor.KindAgent,
		OSUser:     ag.OSUser,
		Exe:        exe2,
		Args:       args2,
		Env:        []string{"HOME=" + ag.Home, "PATH=/usr/local/bin:/usr/bin:/bin", "LANG=C.UTF-8"},
		Dir:        ag.Home,
		Caps:       caps,
		Stdout:     stdout,
		Stderr:     stderr,
		ExtraFiles: extra,
	}, toClose, nil
}
