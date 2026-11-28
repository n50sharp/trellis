package main

// `trellisd serve` wiring for proc.launch / proc.signal / proc.list (kind agent) and the
// core-brokered agent bus bus.attach / bus.connect: specs/003-m1-agent-thinks T024 and
// T024b, docs/spec/05-design.md section 2.1 and 2.2.

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/bus"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/priv"
	"trellis.dev/core/internal/proc"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/sandbox"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
)

// procFlags are the serve flags the proc methods need.
type procFlags struct {
	node          string
	releaseRoot   string
	sandboxConfig string
	homesDir      string
	workspacesDir string
	isolation     string
}

func addProcFlags(fs *flag.FlagSet) *procFlags {
	def := accounts.DefaultConfig()
	pf := &procFlags{}
	fs.StringVar(&pf.node, "node", proc.DefaultNodeExe, "pinned Node runtime that agent launches run on")
	fs.StringVar(&pf.releaseRoot, "release-root", defaultReleaseRoot(), "aux release root; the active slot holds the agent runtime (default: parent of --state-dir when given)")
	fs.StringVar(&pf.sandboxConfig, "sandbox-config", sandbox.DefaultConfigPath, "path to sandbox.toml (Linux)")
	fs.StringVar(&pf.homesDir, "homes-dir", def.HomesDir, "parent directory for agent homes")
	fs.StringVar(&pf.workspacesDir, "workspaces-dir", def.WorkspacesDir, "parent directory for agent workspaces")
	fs.StringVar(&pf.isolation, "isolation", defaultIsolation(), "agent isolation: auto (per-agent accounts when the admin helper is installed), on, off (agents run as your user)")
	return pf
}

func defaultIsolation() string {
	if d, err := os.UserConfigDir(); err == nil {
		if b, err := os.ReadFile(filepath.Join(d, "trellis", "isolation")); err == nil {
			if v := strings.TrimSpace(string(b)); v == "on" || v == "off" || v == "auto" {
				return v
			}
		}
	}
	return "auto"
}

// activeAuxSlot returns <root>/aux/<current> or "" when no slot is active.
func activeAuxSlot(root string) string {
	if st, err := release.ReadStatus(root); err == nil && (st.Current == "a" || st.Current == "b") {
		return filepath.Join(filepath.Clean(root), "aux", st.Current)
	}
	return ""
}

// resolveReleaseRoot resolves the aux release root from --release-root and --state-dir flags,
// matching the flag precedence used by both setupProc and serveFleet.
func resolveReleaseRoot(fs *flag.FlagSet, pf *procFlags, stateDir string) string {
	r := ""
	if pf != nil {
		r = pf.releaseRoot
	}
	if (fs != nil && !flagVisited(fs, "release-root") && flagVisited(fs, "state-dir")) || strings.TrimSpace(r) == "" {
		r = filepath.Dir(filepath.Clean(stateDir))
	}
	return r
}

// setupProc registers proc.launch, proc.signal, proc.list, bus.attach and bus.connect on
// srv. It runs before any endpoint opens, so per-agent endpoints serve bus.connect too.
func setupProc(ctx context.Context, fs *flag.FlagSet, pf *procFlags, srv *api.Server, launcher *supervisor.Launcher,
	w *ledger.Writer, stopStore *stop.Store, stateDir string, stderr io.Writer) (*proc.Service, error) {
	releaseRoot := resolveReleaseRoot(fs, pf, stateDir)
	helper := privHelperForServe(ctx, stderr)
	sameUser, why, err := wireAgentMode(launcher, pf, helper)
	if err != nil {
		return nil, err
	}
	srv.Isolation = resolvedIsolationState(sameUser, helper != nil)
	cfg := accounts.Config{HomesDir: pf.homesDir, WorkspacesDir: pf.workspacesDir, StateDir: stateDir, Ledger: w, Principal: "core", SameUser: sameUser}
	if helper != nil && !sameUser {
		cfg.Helper = helper
	}
	mgr, err := accounts.NewManager(cfg)
	if err != nil {
		return nil, fmt.Errorf("accounts: %w", err)
	}
	_ = mgr.RecordMode(ctx, why)
	ensureAssistAccount(ctx, mgr, stderr) // D12: Agent Chat's own agent account

	mech := sandbox.Mechanism{Name: sandbox.ModeNone, Reason: "not Linux: ACLs, Job Object and WFP fence instead"}
	if runtime.GOOS == "linux" {
		if cfg, err := sandbox.LoadConfig(pf.sandboxConfig); err != nil {
			mech = sandbox.Mechanism{Name: sandbox.ModeNone, Reason: err.Error()}
		} else {
			mech = sandbox.ProbeMode(cfg.Linux.Mode)
		}
		if mech.Name == sandbox.ModeNone {
			fmt.Fprintf(stderr, "trellisd serve: no agent sandbox, proc.launch will refuse: %s\n", mech.Reason)
		}
	}
	self, err := os.Executable()
	if err != nil {
		return nil, fmt.Errorf("resolve trellisd path: %w", err)
	}
	svc := &proc.Service{Launcher: launcher, Accounts: mgr, Ledger: w, Serve: srv.ServeWith, NodeExe: strings.TrimSpace(pf.node), AuxRoot: func() string { return activeAuxSlot(releaseRoot) }, Gate: stopStore.Guard, Sandbox: mech, SameUser: sameUser, SelfExe: self, Stdout: stderr, Stderr: stderr, Ctx: ctx, Logf: srv.Logf}
	if helper != nil && !sameUser {
		svc.ACL = helper
		svc.CoreDir = filepath.Join(stateDir, "core") // under --root, so the helper may ACL the socket
	}
	svc.Register(srv)
	bus.NewBroker(svc.Running).Register(srv)
	return svc, nil
}

// wireAgentMode (R33) picks same-user or helper-isolated agents and configures the launcher to match: with the admin
// helper and isolation on, agents start through priv.Client.LaunchAs as their own accounts; otherwise as this user.
func wireAgentMode(launcher *supervisor.Launcher, pf *procFlags, helper *priv.Client) (sameUser bool, why string, err error) {
	mode, why, err := resolveAgentMode(pf.isolation, helper != nil)
	if err != nil {
		return false, "", err
	}
	if mode == accounts.ModeSameUser {
		launcher.Configure(supervisor.WithSameUser())
		return true, why, nil
	}
	if helper != nil {
		launcher.Configure(supervisor.WithRemote(helper, strings.TrimSpace(pf.node)))
	}
	return false, why, nil
}

func resolvedIsolationState(sameUser, helper bool) string {
	if !sameUser {
		return "on"
	}
	if helper {
		return "off"
	}
	return "unavailable"
}
