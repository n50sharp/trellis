// Command trellisd is the immutable Trellis core daemon as specified in
// docs/spec/03-architecture.md section 3.1, 4.1 and docs/spec/05-design.md section 2, 6.3, 9.
package main

import (
	"context"
	"crypto/ed25519"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/backup"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/live"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/release"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/supervisor"
	"trellis.dev/core/internal/telemetry"
	"trellis.dev/core/internal/term"
	"trellis.dev/core/internal/version"
)

const (
	usageText = `usage: trellisd <command>

Commands:
  version       print version and exit
  serve         run core.v1 API server (--ledger <path> --socket <path>|--pipe <name> [--policy <dir>] [--admin-socket <path>|--admin-pipe <name>])
  ctl           admin control commands (requires root/Administrator): ctl agent create|list|remove <name>
  doctor        check sandbox and network fence availability (prints JSON)
  sandbox-exec  re-exec helper for Landlock sandbox (--landlock ...)
  helper        privileged escalation helper (started by the core; one JSON request on stdin)
  role          role set <overlord|minion> (admin; appends role_change)
  realm         realm export-pin <file> | pin <file> [--force] | promote | status (admin)
  node          node invite|approve|revoke|scope|list|add|pubkey|rotate-key (admin)
  setup         first-run setup on the overlord: mint the one-time owner claim link (admin)
  backup        backup init-key --out <file> | run [--target <dir>] | verify <dir> (spec 013)
  restore       restore <backup dir> --key <file>: restore a backup with an epoch bump (spec 013)
  vault         vault migrate --to user|machine: re-wrap the vault key for a user-level or system install (R33)`

	ctlUsageText = `usage: trellisd ctl <subcommand> [flags] [args]

Subcommands:
  agent <create|list|remove>   manage agent user, home, and workspace
  status                       print node release, stop, ledger head, and agent status JSON
  rollback                     roll back active probation aux slot to LKG
  quarantine <slot>            quarantine aux slot (a|b)
  stop                         set or clear local emergency stop file
  flight-recorder              dump flight recorder JSONL via core API
  secret <put|list|rotate|revoke>  manage core vault secrets (value on stdin)
  stage                        stage a signed aux bundle (spec 013)
  slot-dir [--cmd|--sh]        print the folder of the active agent slot (--cmd, --sh: lines for a starter)
  slot-dir --starter           print the start file of the agent part (Linux)`
)

var currentIsAdmin = isAdmin

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(runContext(ctx, os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	return runContext(context.Background(), args, stdout, stderr)
}

func runContext(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, usageText)
		return 2
	}

	switch args[0] {
	case "version":
		if len(args) != 1 {
			fmt.Fprintln(stderr, usageText)
			return 2
		}
		fmt.Fprintf(stdout, "trellisd %s (%s) %s/%s\n", version.Version, version.Commit, runtime.GOOS, runtime.GOARCH)
		return 0
	case "serve":
		return runServe(ctx, args[1:], stdout, stderr)
	case "ctl":
		return runCtl(ctx, args[1:], stdout, stderr)
	case "doctor":
		return runDoctor(ctx, args[1:], stdout, stderr)
	case "sandbox-exec":
		return runSandboxExec(args[1:], stdout, stderr)
	case "helper":
		return runHelper(ctx, args[1:], stdout, stderr)
	case "setup":
		return runSetup(ctx, args[1:], stdout, stderr) // setup.go
	case "backup":
		return runBackup(ctx, args[1:], stdout, stderr) // backup.go
	case "restore":
		return runRestore(ctx, args[1:], stdout, stderr) // restore.go
	case "vault":
		return runVault(ctx, args[1:], stdout, stderr) // vault.go
	case "role", "realm", "node":
		return runFleetCmd(ctx, args[0], args[1:], stdout, stderr) // fleet.go
	default:
		fmt.Fprintln(stderr, usageText)
		return 2
	}
}

func runCtl(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if !currentIsAdmin() {
		fmt.Fprintf(stderr, "trellisd ctl: %s: admin command requires root or Administrator privileges\n", errs.E_FORBIDDEN)
		return 1
	}
	if len(args) == 0 {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	switch args[0] {
	case "agent":
		return runCtlAgent(ctx, args[1:], stdout, stderr)
	case "status":
		return runCtlStatus(ctx, args[1:], stdout, stderr)
	case "rollback":
		return runCtlRollback(ctx, args[1:], stdout, stderr)
	case "quarantine":
		return runCtlQuarantine(ctx, args[1:], stdout, stderr)
	case "stop":
		return runCtlStop(ctx, args[1:], stdout, stderr)
	case "flight-recorder":
		return runCtlFlightRecorder(ctx, args[1:], stdout, stderr)
	case "secret":
		return runCtlSecret(ctx, args[1:], stdout, stderr)
	case "stage":
		return runCtlStage(ctx, args[1:], stdout, stderr) // ctl_stage.go
	case "slot-dir":
		return runCtlSlotDir(args[1:], stdout, stderr)
	default:
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
}

func runCtlAgent(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	sub := args[0]
	subArgs := args[1:]

	fs := flag.NewFlagSet("ctl agent "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)

	defCfg := accounts.DefaultConfig()
	defaultLedgerPath := filepath.Join(defCfg.StateDir, "ledger.db")
	var (
		ledgerPath    string
		nodeID        string
		homesDir      string
		workspacesDir string
		archiveDir    string
		stateDir      string
		archive       bool
		noArchive     bool
	)
	fs.StringVar(&ledgerPath, "ledger", defaultLedgerPath, "path to SQLite ledger.db (empty to skip)")
	fs.StringVar(&nodeID, "node-id", "n-local", "local node identifier")
	fs.StringVar(&homesDir, "homes-dir", defCfg.HomesDir, "parent directory for agent homes")
	fs.StringVar(&workspacesDir, "workspaces-dir", defCfg.WorkspacesDir, "parent directory for agent workspaces")
	fs.StringVar(&archiveDir, "archive-dir", defCfg.ArchiveDir, "directory for archived agent homes")
	fs.StringVar(&stateDir, "state-dir", defCfg.StateDir, "core state directory (agent credentials on Windows)")
	if sub == "remove" {
		fs.BoolVar(&archive, "archive", true, "archive agent home before deletion")
		fs.BoolVar(&noArchive, "no-archive", false, "do not archive agent home")
	}

	if err := fs.Parse(subArgs); err != nil {
		return 2
	}

	nodeIDExplicit := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "node-id" {
			nodeIDExplicit = true
		}
	})

	switch sub {
	case "create":
		if fs.NArg() != 1 {
			fmt.Fprintln(stderr, ctlUsageText)
			return 2
		}
		name := fs.Arg(0)
		if err := accounts.ValidateName(name); err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent create: %v\n", err)
			return 1
		}
		w, lock, err := openCtlLedger(ledgerPath, nodeID, nodeIDExplicit)
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent create: %v\n", err)
			return 1
		}
		if lock != nil {
			defer lock.Close()
		}
		if w != nil {
			defer w.Close()
		}
		mgr, err := accounts.NewManager(accounts.Config{
			HomesDir:      homesDir,
			WorkspacesDir: workspacesDir,
			ArchiveDir:    archiveDir,
			StateDir:      stateDir,
			Ledger:        w,
			Principal:     "admin",
		})
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent create: %v\n", err)
			return 1
		}
		ag, err := mgr.Create(ctx, name)
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent create: %v\n", err)
			return 1
		}
		fmt.Fprintf(stdout, "created agent %s (user=%s uid=%d home=%s workspace=%s)\n",
			ag.Name, ag.OSUser, ag.UID, ag.Home, ag.Workspace)
		return 0

	case "list":
		if fs.NArg() != 0 {
			fmt.Fprintln(stderr, ctlUsageText)
			return 2
		}
		mgr, err := accounts.NewManager(accounts.Config{
			HomesDir:      homesDir,
			WorkspacesDir: workspacesDir,
			ArchiveDir:    archiveDir,
			StateDir:      stateDir,
		})
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent list: %v\n", err)
			return 1
		}
		agents, err := mgr.List(ctx)
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent list: %v\n", err)
			return 1
		}
		for _, ag := range agents {
			fmt.Fprintf(stdout, "%s\t%s\t%d\t%s\t%s\n", ag.Name, ag.OSUser, ag.UID, ag.Home, ag.Workspace)
		}
		return 0

	case "remove":
		if fs.NArg() != 1 {
			fmt.Fprintln(stderr, ctlUsageText)
			return 2
		}
		name := fs.Arg(0)
		if err := accounts.ValidateName(name); err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent remove: %v\n", err)
			return 1
		}
		if noArchive {
			archive = false
		}
		w, lock, err := openCtlLedger(ledgerPath, nodeID, nodeIDExplicit)
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent remove: %v\n", err)
			return 1
		}
		if lock != nil {
			defer lock.Close()
		}
		if w != nil {
			defer w.Close()
		}
		mgr, err := accounts.NewManager(accounts.Config{
			HomesDir:      homesDir,
			WorkspacesDir: workspacesDir,
			ArchiveDir:    archiveDir,
			StateDir:      stateDir,
			Ledger:        w,
			Principal:     "admin",
		})
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent remove: %v\n", err)
			return 1
		}
		archivePath, err := mgr.Remove(ctx, name, archive)
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent remove: %v\n", err)
			return 1
		}
		if archivePath != "" {
			fmt.Fprintf(stdout, "removed agent %s (archive=%s)\n", name, archivePath)
		} else {
			fmt.Fprintf(stdout, "removed agent %s\n", name)
		}
		return 0

	default:
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
}

// ensureLedgerDir creates any missing parent directories above ledgerDir with mode 0755
// (so e.g. /var/lib/trellis stays traversable for /var/lib/trellis/agents/<name>)
// and creates ledgerDir itself with mode 0700 (core-only state).
func ensureLedgerDir(ledgerPath string) error {
	ledgerDir := filepath.Dir(filepath.Clean(ledgerPath))
	if ledgerDir == "" || ledgerDir == "." {
		return nil
	}
	var missing []string
	cur := ledgerDir
	for {
		if _, err := os.Stat(cur); err == nil {
			break
		} else if !os.IsNotExist(err) {
			return fmt.Errorf("stat ledger dir %q: %w", cur, err)
		}
		missing = append(missing, cur)
		parent := filepath.Dir(cur)
		if parent == cur {
			break
		}
		cur = parent
	}
	for i := len(missing) - 1; i >= 0; i-- {
		p := missing[i]
		mode := os.FileMode(0o755)
		if p == ledgerDir {
			mode = 0o700
		}
		if err := os.Mkdir(p, mode); err != nil && !os.IsExist(err) {
			return fmt.Errorf("mkdir %q: %w", p, err)
		}
		if err := os.Chmod(p, mode); err != nil {
			return fmt.Errorf("chmod %04o %q: %w", mode, p, err)
		}
		if os.Geteuid() == 0 {
			if err := os.Chown(p, 0, 0); err != nil {
				return fmt.Errorf("chown 0:0 %q: %w", p, err)
			}
		}
	}
	return nil
}

func openCtlLedger(ledgerPath, nodeID string, nodeIDExplicit bool) (*ledger.Writer, io.Closer, error) {
	p := strings.TrimSpace(ledgerPath)
	if p == "" {
		return nil, nil, nil
	}
	if err := ensureLedgerDir(p); err != nil {
		return nil, nil, err
	}
	lock, err := acquireLedgerLock(p)
	if err != nil {
		return nil, nil, err
	}
	w, err := ledger.Open(p, nodeID)
	if err != nil {
		_ = lock.Close()
		return nil, nil, fmt.Errorf("open ledger: %w", err)
	}
	evs, err := w.Read(1, 1)
	if err != nil {
		_ = w.Close()
		_ = lock.Close()
		return nil, nil, fmt.Errorf("read ledger head node_id: %w", err)
	}
	if len(evs) > 0 && evs[0].NodeID != "" && evs[0].NodeID != nodeID {
		existingNodeID := evs[0].NodeID
		_ = w.Close()
		if nodeIDExplicit {
			_ = lock.Close()
			return nil, nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("ledger %q uses node_id %q, cannot append with --node-id %q", p, existingNodeID, nodeID))
		}
		w, err = ledger.Open(p, existingNodeID)
		if err != nil {
			_ = lock.Close()
			return nil, nil, fmt.Errorf("reopen ledger with node_id %q: %w", existingNodeID, err)
		}
	}
	return w, lock, nil
}

func runServe(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	ctx, restartServe := context.WithCancel(ctx) // release.apply restart = clean serve exit, trellis-boot restarts us
	defer restartServe()
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)

	var (
		ledgerPath string
		socketPath string
		pipeName   string
		policyDir  string
		stateDir   string
		blobsDir   string
		nodeID     string
		role       string
	)
	fs.StringVar(&ledgerPath, "ledger", "", "path to SQLite ledger.db")
	fs.StringVar(&socketPath, "socket", "", "Unix domain socket path (Linux)")
	fs.StringVar(&pipeName, "pipe", "", "named pipe name or path (Windows)")
	fs.StringVar(&policyDir, "policy", "", "directory containing schema.cedarschema and default.cedar")
	fs.StringVar(&stateDir, "state-dir", "", "core state directory (default: directory containing --ledger)")
	fs.StringVar(&blobsDir, "blobs-dir", "", "blob store directory (default: <state-dir>/blobs)")
	fs.StringVar(&nodeID, "node-id", "n-local", "local node identifier")
	fs.StringVar(&role, "role", "minion", "node role (minion|overlord)")
	egressPath := egressFlag(fs)
	coreConfig := fs.String("core-config", budget.DefaultConfigPath(), "core config file ([budget] keys; missing file = no limits)")
	procOpts := addProcFlags(fs)
	adminOpts := addAdminFlags(fs)
	forceRealm := fs.Bool("force-realm", false, "start an overlord although another realm's overlord exists (audited)")

	if err := fs.Parse(args); err != nil {
		return 2
	}
	adminEP, adminExplicit, err := adminEndpoint(*adminOpts.socket, *adminOpts.pipe)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: %v\n%s\n", err, usageText)
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "trellisd serve: unexpected arguments: %v\n%s\n", fs.Args(), usageText)
		return 2
	}

	socketPath, pipeName = strings.TrimSpace(socketPath), strings.TrimSpace(pipeName)
	if socketPath != "" && pipeName != "" {
		fmt.Fprintf(stderr, "trellisd serve: give --socket (Linux) or --pipe (Windows), not both\n%s\n", usageText)
		return 2
	}
	endpoint := socketPath
	if endpoint == "" {
		endpoint = pipeName
	}
	if strings.TrimSpace(ledgerPath) == "" || endpoint == "" {
		fmt.Fprintf(stderr, "trellisd serve: --ledger and --socket (or --pipe) are required\n%s\n", usageText)
		return 2
	}

	// v1.2.0 M2 (R206): soft memory limit before any heavy work (memlimit.go); GOMEMLIMIT wins when set.
	// core.toml is read here, once; the start steps below get their own tables.
	logf := func(f string, a ...any) { fmt.Fprintf(stderr, "trellisd serve: "+f+"\n", a...) }
	core, err := loadCoreConfig(*coreConfig, logf)
	if err != nil {
		logf("%v", err)
		return 1
	}
	setServeMemoryLimit(core.MemoryMB, logf)

	var (
		eng          *policy.Engine
		bundleHash   string
		policySource string
		policyDetail string
	)
	if strings.TrimSpace(policyDir) != "" {
		// The version store (policy.versions, policy.check, rollback) reads version 0 from the shipped directory.
		policy.PackagedDir = policyDir
	}
	if strings.TrimSpace(policyDir) == "" {
		eng = policy.NewNoBundleEngine()
		policySource = "none"
		policyDetail = "no --policy directory configured; built-in safe set in force"
	} else if bundle, err := policy.LoadBundleFromDir(policy.ResolveDir(stateDir, policyDir)); err != nil {
		eng = policy.NewNoBundleEngine()
		policySource = "none"
		policyDetail = fmt.Sprintf("load policy bundle %q failed: %v", policyDir, err)
	} else if e, err := policy.NewEngine(bundle); err != nil {
		eng = policy.NewNoBundleEngine()
		policySource = "none"
		policyDetail = fmt.Sprintf("init policy engine %q failed: %v", policyDir, err)
	} else {
		eng = e
		bundleHash = policy.BundleHash(bundle)
	}

	if err := ensureLedgerDir(ledgerPath); err != nil {
		fmt.Fprintf(stderr, "trellisd serve: create ledger dir: %v\n", err)
		return 1
	}
	lock, err := acquireLedgerLock(ledgerPath)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: lock ledger: %v\n", err)
		return 1
	}
	defer lock.Close()

	w, err := ledger.Open(ledgerPath, nodeID)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: open ledger: %v\n", err)
		return 1
	}
	defer w.Close()
	setBackupLedger(w) // backup.go: RPC and scheduled backups append their backup_run through this writer

	ln, err := api.Listen(endpoint)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: listen %q: %v\n", endpoint, err)
		return 1
	}
	defer ln.Close()

	if strings.TrimSpace(stateDir) == "" {
		stateDir = filepath.Dir(filepath.Clean(ledgerPath))
	}
	if strings.TrimSpace(blobsDir) == "" {
		blobsDir = filepath.Join(stateDir, "blobs")
	}
	blobs, err := blob.New(blobsDir)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: open blob store: %v\n", err)
		return 1
	}
	// The old agent folders get their new names here (docs/v1.5.0/ax13-linux-folders.md 5.4): the ledger is open, and
	// everything below reads the slots or keeps a socket path (servePane takes the canvas path once).
	release.MoveAgentFolders(ctx, stateDir, w, logf)
	// aux.toml gets its new name once no older agent part can come back: here, and when a trial ends well (5.9).
	renameSettingsFile := func() {
		release.RenameSettingsFile(filepath.Dir(filepath.Clean(stateDir)), backup.DefaultAuxConfig(runtime.GOOS, stateDir), logf)
	}
	renameSettingsFile()
	stopStore, err := stop.NewStore(stop.Config{StateDir: stateDir, Ledger: w})
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: init stop store: %v\n", err)
		return 1
	}
	rec := telemetry.NewRecorder(telemetry.Config{})
	rec.Record("core", fmt.Sprintf("trellisd serve starting node_id=%s role=%s", nodeID, role))

	launcher := supervisor.NewLauncher(supervisor.WithLedger(w))
	launcher.Gate = stopStore.Guard
	var stopPanes atomic.Pointer[func()] // procSvc.StopAllPanes once proc is set up (e2e008 S08)
	onStopChange := func(st stop.Status) {
		rec.Record("core", fmt.Sprintf("stop state changed local=%v kill_inflight=%v by=%s", st.Local, st.KillInflight, st.By))
		if st.Local && st.KillInflight {
			for _, l := range launcher.List() {
				if l.State == supervisor.StateRunning {
					_ = launcher.Signal(l.ID, supervisor.SignalKill)
				}
			}
			killStopCgroups(launcher.List())
			if f := stopPanes.Load(); f != nil {
				(*f)()
			}
		}
	}
	// Baseline read here, not in the goroutine, so no stop written after this line
	// can be missed; a stop already in force at start is applied at once.
	initialStop, initialErr := stopStore.Status()
	if initialErr == nil && (initialStop.Local || initialStop.Fleet) {
		onStopChange(initialStop)
	}
	go func() { _ = stopStore.WatchFrom(ctx, 200*time.Millisecond, initialStop, initialErr, onStopChange) }()

	srv := &api.Server{
		Ledger:       w,
		Policy:       eng,
		Stop:         stopStore,
		Recorder:     rec,
		Blobs:        blobs,
		OnStop:       onStopChange,
		NodeID:       nodeID,
		Role:         role,
		CoreVersion:  version.Version,
		BundleHash:   bundleHash,
		PolicySource: policySource,
		Tail: api.TailConfig{StateDir: stateDir, Restart: restartServe, ReleaseInit: func() (*release.Manager, []ed25519.PublicKey, error) {
			return serveReleaseManager(stateDir, w)
		}},
		Principal: servePrincipalFn(os.Getuid()),
		Logf: func(format string, args ...any) {
			msg := fmt.Sprintf(format, args...)
			rec.Record("core", msg)
			fmt.Fprintln(stderr, msg)
		},
	}
	if policySource == "none" {
		srv.Logf("policy degraded (source=none): %s", policyDetail)
		if auditRec, err := audit.NewRecorder(w); err == nil {
			_, _ = auditRec.Degraded(ctx, audit.Meta{Actor: "core"}, audit.Health{
				What:   "policy",
				Since:  time.Now().UTC().Format(time.RFC3339Nano),
				Detail: policyDetail,
			})
		}
	}

	go func() { // a staged slot left in probation is confirmed (or rolled back) once it has run the window
		out, err := serveProbation(ctx, stateDir, w, release.ConfirmConfig{Probe: srv.AuxStatus, Logf: srv.Logf})
		if err != nil && ctx.Err() == nil {
			srv.Logf("release: probation check: %v", err)
		} else if out != release.ConfirmNone {
			srv.Logf("release: probation %s", out)
		}
		if out == release.ConfirmPromoted {
			renameSettingsFile()
		}
	}()

	v := serveVault(ctx, srv, stateDir, w)
	egressH, err := wireEgress(srv, *egressPath, core.Prototype, rec, v)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: %v\n", err)
		return 1
	}
	srv.CheckChange = fleetd.CheckChange // T1 change guard (overlord and minion alike)
	if err := serveGate(srv, stateDir); err != nil {
		fmt.Fprintf(stderr, "trellisd serve: gate: %v\n", err)
		return 1
	}
	procSvc, err := setupProc(ctx, fs, procOpts, srv, launcher, w, stopStore, stateDir, stderr)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: proc methods: %v\n", err)
		return 1
	}
	if procSvc != nil {
		f := procSvc.StopAllPanes
		stopPanes.Store(&f)
	}
	if _, err := serveBudget(srv, w, core.Budget, stateDir); err != nil {
		fmt.Fprintf(stderr, "trellisd serve: budget: %v\n", err)
		return 1
	}
	releaseRoot := resolveReleaseRoot(fs, procOpts, stateDir)
	serveRestart(srv, stateDir, w, nil) // R34: node.restart with probation guard and ledger audit
	fleetRT, err := serveFleet(ctx, srv, launcher, w, core.Fleet, stateDir, releaseRoot, nodeID, role, *forceRealm)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: fleet: %v\n", err)
		return 1
	}
	var termAccounts term.AgentLister
	if procSvc != nil {
		termAccounts = procSvc.Accounts
	}
	srv.Term = term.New(term.Config{Policy: eng, Launcher: launcher, Accounts: termAccounts, Stop: stopStore,
		Ledger: w, Redact: srv.Redact, NodeID: nodeID}) // term.run
	var degradedFn func() error
	if fleetRT != nil {
		defer fleetRT.Close()
		degradedFn = fleetRT.DegradedErr
		srv.Invites = fleetRT // fleet.invites
		if strings.EqualFold(srv.Role, "overlord") {
			srv.FleetStop = fleetRT.StopFleet // stop.set / stop.clear scope "fleet"
			srv.RemoteRestart = func(ctx context.Context, node, target, principal, reason string) (api.RestartResult, error) {
				res, err := fleetRT.RestartNode(ctx, node, target, principal, reason)
				return api.RestartResult(res), err
			}
		}
		fleetd.RegisterRestart(fleetRT, func(ctx context.Context, target, principal, reason string) (fleetd.RestartResponse, error) {
			res, err := srv.Restart(ctx, principal, api.RestartParams{Target: target, Reason: reason})
			return fleetd.RestartResponse(res), err
		})
	}
	brokerSvc, err := serveBroker(ctx, srv, w, brokerSetup{StateDir: stateDir, NodeID: nodeID, Policy: eng,
		DenyRoots: []string{procOpts.homesDir, procOpts.workspacesDir}, Degraded: degradedFn})
	if err != nil {
		srv.Logf("broker unavailable: %v", err)
	}
	// App-control slice (spec 008, design 10): pane.cdp, pane config, live service, canvas.
	var lv *live.Service
	lv, _, err = servePane(srv, procSvc, egressH, fleetRT, brokerSvc, paneLiveConfig(fleetRT, role, nodeID, stateDir), core, *coreConfig, "")
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: pane: %v\n", err)
		if core.Pane.Enabled {
			return 1
		}
	}
	if lv != nil {
		defer lv.Close()
	}
	// One 'mem' line now and every 5 minutes, until serve stops.
	meterSrc := memSources{CacheStats: srv.CacheStats}
	if lv != nil {
		meterSrc.LiveSubs = lv.SubscriberCount
	}
	if fleetRT != nil {
		meterSrc.FleetSubs = fleetRT.SubscriberCount
	}
	stopMeter := startMemMeter(ctx, srv.Logf, meterSrc, memMeterEvery)
	defer stopMeter() // cancels the meter itself, so it cannot wait on a parent that is still live

	stopAdmin, err := serveAdmin(ctx, srv, adminEP, adminExplicit)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: %v\n", err)
		return 1
	}
	defer stopAdmin()

	// The core listens (api.Listen above). Asked before READY, so systemd starts the agent part after this core is up
	// (After=trellis-boot.service), and never against a stop of trellis-boot that follows READY.
	release.StartAgentPart(ctx, stateDir, logf)

	// Readiness contract with trellis-boot (K0): one "READY" line on stdout once listening.
	fmt.Fprintln(stdout, "READY")
	if err := srv.Serve(ctx, ln); err != nil {
		fmt.Fprintf(stderr, "trellisd serve: %v\n", err)
		return 1
	}
	return 0
}

var servePrincipalFn = servePrincipal

// servePrincipal resolves callers of the single aux endpoint that `trellisd serve` opens
// (docs/spec/05-design.md section 2.1). Only the daemon's own OS user is the aux; root is
// refused here because admin uses its own admin endpoint. Windows peers have no uid (-1):
// the pipe DACL already limits connections to the daemon's SID and SYSTEM.
// Agents get their own endpoints with launch-record pid checks (serve_proc.go).
func servePrincipal(selfUID int) func(api.Peer) (string, error) {
	return func(p api.Peer) (string, error) {
		if p.UID < 0 || p.UID == selfUID {
			return "aux", nil
		}
		return "", fmt.Errorf("peer uid %d (pid %d) is not the aux user %d", p.UID, p.PID, selfUID)
	}
}
