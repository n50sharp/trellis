package priv

// launch.as policy (R33 card 4b): the helper starts the Trellis agent runtime and nothing else. argv[0] is the
// configured node, argv[1] a script under the aux release root, the account a trellis-a-* one, cwd under the owner's
// state dir, the environment an allow-list. The helper applies the agent sandbox itself.

import (
	"context"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

// LaunchPolicy pins what launch.as may start.
type LaunchPolicy struct{ Root, NodeExe, AuxRoot string }

// LaunchSpec is a checked launch.as request.
type LaunchSpec struct {
	Account string
	Argv    []string
	Env     []string
	Cwd     string
}

// ProcOps starts and controls the helper's own children; Stop and Stat only see pids Launch returned.
type ProcOps interface {
	Launch(ctx context.Context, spec LaunchSpec) (pid int, err error)
	Stop(ctx context.Context, pid int, kill bool) error
	Stat(ctx context.Context, pid int) (running bool, exitCode int, err error)
}

var (
	winPipe    = regexp.MustCompile(`^\\\\\.\\pipe\\trellis-core-agent-[a-z0-9-]{1,64}$`)
	socketBase = regexp.MustCompile(`^agent-[a-z0-9-]{1,64}\.sock$`)
	scriptExt  = map[string]bool{".js": true, ".mjs": true, ".cjs": true}
	envAllowed = map[string]bool{"PATH": true, "LANG": true, "TZ": true, "TEMP": true, "TMP": true, "SYSTEMROOT": true}
)

// Check validates a launch.as request against the policy.
func (p LaunchPolicy) Check(r Request) (LaunchSpec, error) {
	bad := func(f string, a ...any) (LaunchSpec, error) { return LaunchSpec{}, fmt.Errorf(f, a...) }
	if p.Root == "" || p.NodeExe == "" || p.AuxRoot == "" {
		return bad("helper has no launch policy configured")
	}
	if len(r.Argv) < 2 || len(r.Argv) > 64 || len(r.Env) > 64 {
		return bad("argv must be the node runtime, the agent entry and its arguments")
	}
	for _, a := range append(append([]string{}, r.Argv...), r.Env...) {
		if len(a) > 4096 || strings.ContainsRune(a, 0) {
			return bad("an argument or environment entry is too long or holds a NUL")
		}
	}
	if !filepath.IsAbs(r.Argv[0]) || filepath.Clean(r.Argv[0]) != filepath.Clean(p.NodeExe) {
		return bad("argv[0] %q is not the Trellis node runtime", r.Argv[0])
	}
	if e := r.Argv[1]; strings.HasPrefix(e, "-") || !scriptExt[strings.ToLower(filepath.Ext(e))] || PathUnder(p.AuxRoot, e) != nil {
		return bad("argv[1] %q is not an agent entry script under the aux root", r.Argv[1])
	}
	if err := PathUnder(p.Root, r.Cwd); err != nil {
		return bad("cwd: %v", err)
	}
	for _, kv := range r.Env {
		k, v, ok := strings.Cut(kv, "=")
		k = strings.ToUpper(k) // Windows names are case-insensitive (SystemRoot)
		var err error
		switch {
		case !ok || k == "":
			err = fmt.Errorf("not KEY=VALUE")
		case k == "HOME" || k == "USERPROFILE" || k == "TRELLIS_WORKSPACE":
			err = PathUnder(p.Root, v)
		case k == "TRELLIS_CORE_SOCKET":
			// Linux: an absolute agent-<name>.sock path; Windows: the agent pipe (proc agentEndpoint).
			if !winPipe.MatchString(v) && (!filepath.IsAbs(v) || !socketBase.MatchString(filepath.Base(v))) {
				err = fmt.Errorf("not an agent socket path")
			}
		case !strings.HasPrefix(k, "TRELLIS_") && !envAllowed[k]:
			err = fmt.Errorf("not allowed")
		}
		if err != nil {
			return bad("environment %q: %v", k, err)
		}
	}
	return LaunchSpec{Account: r.Account, Argv: r.Argv, Env: r.Env, Cwd: r.Cwd}, nil
}

// EnvValue returns the value of key in env ("" when absent).
func EnvValue(env []string, key string) string {
	for _, kv := range env {
		if k, v, ok := strings.Cut(kv, "="); ok && k == key {
			return v
		}
	}
	return ""
}
