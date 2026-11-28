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
}

func addProcFlags(fs *flag.FlagSet) *procFlags {
	def := accounts.DefaultConfig()
	pf := &procFlags{}
	fs.StringVar(&pf.node, "node", proc.DefaultNodeExe, "pinned Node runtime that agent launches run on")
	fs.StringVar(&pf.releaseRoot, "release-root", defaultReleaseRoot(), "aux release root; the active slot holds the agent runtime (default: parent of --state-dir when given)")
	fs.StringVar(&pf.sandboxConfig, "sandbox-config", sandbox.DefaultConfigPath, "path to sandbox.toml (Linux)")
	fs.StringVar(&pf.homesDir, "homes-dir", def.HomesDir, "parent directory for agent homes")
	fs.StringVar(&pf.workspacesDir, "workspaces-dir", def.WorkspacesDir, "parent directory for agent workspaces")
	return pf
}

// activeAuxSlot returns <root>/aux/<current> or "" when no slot is active.
func activeAuxSlot(root string) string {
	st, err := release.ReadStatus(root)
	if err != nil || (st.Current != "a" && st.Current != "b") {
		return ""
	}
	return filepath.Join(filepath.Clean(root), "aux", st.Current)
}

// resolveReleaseRoot resolves the aux release root from --release-root and --state-dir flags,
// matching the flag precedence used by both setupProc and serveFleet.
func resolveReleaseRoot(fs *flag.FlagSet, pf *procFlags, stateDir string) string {
	releaseRoot := ""
	if pf != nil {
		releaseRoot = pf.releaseRoot
	}
	if fs != nil && !flagVisited(fs, "release-root") && flagVisited(fs, "state-dir") {
		releaseRoot = filepath.Dir(filepath.Clean(stateDir))
	}
	if strings.TrimSpace(releaseRoot) == "" {
		releaseRoot = filepath.Dir(filepath.Clean(stateDir))
	}
	return releaseRoot
}

// setupProc registers proc.launch, proc.signal, proc.list, bus.attach and bus.connect on
// srv. It runs before any endpoint opens, so per-agent endpoints serve bus.connect too.
func setupProc(ctx context.Context, fs *flag.FlagSet, pf *procFlags, srv *api.Server, launcher *supervisor.Launcher,
	w *ledger.Writer, stopStore *stop.Store, stateDir string, stderr io.Writer) (*proc.Service, error) {
	releaseRoot := resolveReleaseRoot(fs, pf, stateDir)
	mgr, err := accounts.NewManager(accounts.Config{
		HomesDir:      pf.homesDir,
		WorkspacesDir: pf.workspacesDir,
		StateDir:      stateDir,
		Ledger:        w,
		Principal:     "core",
	})
	if err != nil {
		return nil, fmt.Errorf("accounts: %w", err)
	}
	ensureAssistAccount(ctx, mgr, stderr) // D12: Agent Chat's own agent account

	mech := sandbox.Mechanism{Name: sandbox.ModeNone, Reason: "not Linux: ACLs, Job Object and WFP fence instead"}
	if runtime.GOOS == "linux" {
		cfg, err := sandbox.LoadConfig(pf.sandboxConfig)
		if err != nil {
			// Fail closed: launches get E_UNAVAILABLE, the rest of the API keeps serving.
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

	svc := &proc.Service{
		Launcher: launcher,
		Accounts: mgr,
		Ledger:   w,
		Serve:    srv.ServeWith,
		NodeExe:  strings.TrimSpace(pf.node),
		AuxRoot:  func() string { return activeAuxSlot(releaseRoot) },
		Gate:     stopStore.Guard,
		Sandbox:  mech,
		SelfExe:  self,
		Stdout:   stderr,
		Stderr:   stderr,
		Ctx:      ctx,
		Logf:     srv.Logf,
	}
	svc.Register(srv)
	bus.NewBroker(svc.Running).Register(srv)
	return svc, nil
}
