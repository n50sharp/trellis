//go:build linux

// Linux half of package proc: per-agent Unix socket endpoint (SO_PEERCRED uid), the
// bwrap/Landlock sandbox view and /proc ancestry (docs/spec/05-design.md section 2.1,
// docs/spec/03-architecture.md K3).
package proc

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/nodeexe"
	"trellis.dev/core/internal/priv"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/supervisor"
)

// DefaultNodeExe is the pinned Node runtime shipped with the core.
const DefaultNodeExe = nodeexe.Path

const defaultCoreDir = "/run/trellis/core"

func agentEndpoint(coreDir, agent string) string {
	return filepath.Join(coreDir, "agent-"+agent+".sock")
}

func osEnv(ag accounts.Agent) map[string]string {
	return map[string]string{
		"HOME": ag.Home,
		"PATH": "/usr/local/bin:/usr/bin:/bin",
	}
}

// listenOS opens <CoreDir>/agent-<agent>.sock: directory 0755 (so the agent can reach
// its own socket), socket 0600 owned by the agent user. A peer passes only with the
// agent's uid; the pid check follows in agentPrincipal.
func (s *Service) listenOS(ag accounts.Agent, path string) (api.Listener, func(api.Peer) error, error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, nil, err
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		return nil, nil, err
	}
	ln, err := api.Listen(path)
	if err != nil {
		return nil, nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil { // before any ACL: chmod would reset the ACL mask
		_ = ln.Close()
		return nil, nil, err
	}
	if s.SameUser {
		// Already ours: no chown. The pid check in agentPrincipal tells agents apart.
	} else if err := os.Chown(path, ag.UID, ag.GID); err != nil {
		// A normal-user core (isolation mode) cannot chown: the admin helper grants the agent account the socket.
		if s.ACL == nil || !errors.Is(err, syscall.EPERM) {
			_ = ln.Close()
			return nil, nil, fmt.Errorf("chown %s to %s: %w", path, ag.OSUser, err)
		}
		if err := s.ACL.ApplyACL(s.Ctx, path, ag.OSUser, priv.RightWrite); err != nil {
			_ = ln.Close()
			return nil, nil, fmt.Errorf("acl %s for %s: %w", path, ag.OSUser, err)
		}
	}
	uid := ag.UID
	return ln, func(p api.Peer) error {
		if p.UID != uid {
			return fmt.Errorf("proc: peer uid %d is not agent %s uid %d", p.UID, ag.Name, uid)
		}
		return nil
	}, nil
}

// buildSpec wraps node in the sandbox: rw workspace, home and the agent's core socket; ro
// the node runtime and the active aux slot. The agent bus is relayed by the core over that
// socket (bus.connect), so nothing else is bound.
func (s *Service) buildSpec(plan *launchPlan, caps supervisor.Caps) (supervisor.Spec, error) {
	var ro []string
	seen := map[string]bool{}
	add := func(p string) {
		p = filepath.Clean(p)
		if !seen[p] {
			seen[p] = true
			ro = append(ro, p)
		}
	}
	add(filepath.Dir(plan.nodeExe))
	if real, err := filepath.EvalSymlinks(plan.nodeExe); err == nil {
		add(filepath.Dir(real))
	}
	add(plan.auxRoot)
	for _, p := range s.ExtraReadOnly {
		add(p)
	}
	view := sandbox.View{
		Workspace:   plan.agent.Workspace,
		Home:        plan.agent.Home,
		ReadOnly:    ro,
		AgentSocket: plan.endpoint,
	}
	exe, args := plan.nodeExe, plan.argv[1:]
	if s.SameUser && s.Sandbox.Name == sandbox.ModeNone {
		s.noSandboxOnce.Do(func() {
			if s.Logf != nil {
				s.Logf("proc: same-user mode and no agent sandbox (%s): agents run unwrapped, the ledger, policy and Stop are the only walls", s.Sandbox.Reason)
			}
		})
	} else {
		var err error
		exe, args, err = sandbox.WrapExec(s.Sandbox, view, s.SelfExe, plan.nodeExe, plan.argv[1:])
		if err != nil {
			return supervisor.Spec{}, err
		}
	}
	return supervisor.Spec{
		Principal: "agent:" + plan.agent.Name,
		Kind:      supervisor.KindAgent,
		OSUser:    plan.agent.OSUser,
		SameUser:  s.SameUser,
		Exe:       exe,
		Args:      args,
		Env:       envList(plan.env),
		Dir:       plan.agent.Workspace,
		Caps:      caps,
		Stdout:    s.Stdout,
		Stderr:    s.Stderr,
	}, nil
}

// peerIsLaunchOS is the Linux pid check: walk /proc/<pid>/stat parents up to a running
// launch of principal (docs/spec/05-design.md section 2.1).
func (s *Service) peerIsLaunchOS(pid int, principal string) bool {
	return s.pidIsLaunchOf(pid, principal)
}

// jobMemberOS: Job Objects are Windows only; Linux uses the parent walk.
func jobMemberOS(int, int, func() bool) (bool, error) {
	return false, errors.New("proc: job objects are Windows only")
}

// procInfoOS reads the parent pid (field 4) and start time (field 22) of pid.
func procInfoOS(pid int) (ProcInfo, error) {
	raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err != nil {
		return ProcInfo{}, err
	}
	return parseStat(raw)
}

func parseStat(raw []byte) (ProcInfo, error) {
	rp := bytes.LastIndexByte(raw, ')')
	if rp < 0 || rp+2 >= len(raw) {
		return ProcInfo{}, fmt.Errorf("malformed stat")
	}
	f := strings.Fields(string(raw[rp+2:]))
	// f[0] is field 3 (state): ppid is f[1], starttime (field 22) is f[19].
	if len(f) <= 19 {
		return ProcInfo{}, fmt.Errorf("short stat (%d fields)", len(f))
	}
	if f[0] == "Z" || f[0] == "X" {
		return ProcInfo{}, fmt.Errorf("process is a zombie")
	}
	ppid, err := strconv.Atoi(f[1])
	if err != nil {
		return ProcInfo{}, err
	}
	st, err := strconv.ParseUint(f[19], 10, 64)
	if err != nil {
		return ProcInfo{}, err
	}
	return ProcInfo{PPID: ppid, Start: st}, nil
}

// paneCredential: Linux launches the pane by uid, no password.
func (s *Service) paneCredential(*launchPlan) (string, error) { return "", nil }
