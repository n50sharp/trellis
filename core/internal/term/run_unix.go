//go:build !windows

package term

import (
	"os"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// buildSpec runs command with /bin/sh -c as the agent OS user in the agent workspace, in the same
// sandbox view an agent launch gets, with a minimal environment (no TRELLIS_* variables, no token).
func buildSpec(ag accounts.Agent, command string) (supervisor.Spec, error) {
	var ro []string
	for _, p := range []string{"/usr", "/bin", "/lib", "/lib64", "/etc"} {
		if _, err := os.Stat(p); err == nil {
			ro = append(ro, p)
		}
	}
	view := sandbox.View{Workspace: ag.Workspace, Home: ag.Home, ReadOnly: ro}
	exe, args, err := sandbox.WrapExec(sandbox.Probe(), view, "", "/bin/sh", []string{"-c", command})
	if err != nil {
		return supervisor.Spec{}, err
	}
	return supervisor.Spec{
		Principal: "agent:" + ag.Name, Kind: supervisor.KindPlugin, OSUser: ag.OSUser,
		Exe: exe, Args: args, Dir: ag.Workspace,
		Env: []string{"PATH=/usr/local/bin:/usr/bin:/bin", "HOME=" + ag.Home, "LANG=C.UTF-8"},
	}, nil
}
