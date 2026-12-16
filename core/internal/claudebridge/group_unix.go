//go:build !windows

package claudebridge

import (
	"os"
	"os/exec"
	"syscall"
)

// ownGroup puts claude (and the node child behind an npm shim) in its own process group.
func ownGroup(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} }

// killGroup kills the whole group. os/exec calls it before Wait reaps the leader, so the group id is still ours.
func killGroup(p *os.Process) error { return syscall.Kill(-p.Pid, syscall.SIGKILL) }
