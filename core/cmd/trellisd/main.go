// Command trellisd is the immutable Trellis core daemon as specified in
// docs/spec/03-architecture.md section 3.1, 4.1 and docs/spec/05-design.md section 2, 6.3, 9.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/version"
)

const (
	defaultCtlLedgerPath = "/var/lib/trellis/core/ledger.db"
	usageText            = `usage: trellisd <command>

Commands:
  version    print version and exit
  serve      run core.v1 API server (--ledger <path> --socket <path>|--pipe <name> --policy <dir>)
  ctl        admin control commands (requires euid 0): ctl agent create|list|remove <name>`

	ctlUsageText = `usage: trellisd ctl agent <subcommand> [flags] [args]

Subcommands:
  create <name>    create agent user, home, and workspace
  list             list provisioned agent accounts
  remove <name>    remove agent user and workspace (archives home unless --archive=false)`
)

var currentEuid = os.Geteuid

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
	default:
		fmt.Fprintln(stderr, usageText)
		return 2
	}
}

func runCtl(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if currentEuid() != 0 {
		fmt.Fprintf(stderr, "trellisd ctl: %s: admin command requires root (euid 0)\n", errs.EForbidden)
		return 1
	}
	if len(args) == 0 || args[0] != "agent" {
		fmt.Fprintln(stderr, ctlUsageText)
		return 2
	}
	return runCtlAgent(ctx, args[1:], stdout, stderr)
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
	var (
		ledgerPath    string
		nodeID        string
		homesDir      string
		workspacesDir string
		archiveDir    string
		archive       bool
		noArchive     bool
	)
	fs.StringVar(&ledgerPath, "ledger", defaultCtlLedgerPath, "path to SQLite ledger.db (empty to skip)")
	fs.StringVar(&nodeID, "node-id", "n-local", "local node identifier")
	fs.StringVar(&homesDir, "homes-dir", defCfg.HomesDir, "parent directory for agent homes")
	fs.StringVar(&workspacesDir, "workspaces-dir", defCfg.WorkspacesDir, "parent directory for agent workspaces")
	fs.StringVar(&archiveDir, "archive-dir", defCfg.ArchiveDir, "directory for archived agent homes")
	if sub == "remove" {
		fs.BoolVar(&archive, "archive", true, "archive agent home before deletion")
		fs.BoolVar(&noArchive, "no-archive", false, "do not archive agent home")
	}

	if err := fs.Parse(subArgs); err != nil {
		return 2
	}

	openLedger := func() (*ledger.Writer, error) {
		p := strings.TrimSpace(ledgerPath)
		if p == "" {
			return nil, nil
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			return nil, err
		}
		return ledger.Open(p, nodeID)
	}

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
		w, err := openLedger()
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent create: open ledger: %v\n", err)
			return 1
		}
		if w != nil {
			defer w.Close()
		}
		mgr, err := accounts.NewManager(accounts.Config{
			HomesDir:      homesDir,
			WorkspacesDir: workspacesDir,
			ArchiveDir:    archiveDir,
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
		w, err := openLedger()
		if err != nil {
			fmt.Fprintf(stderr, "trellisd ctl agent remove: open ledger: %v\n", err)
			return 1
		}
		if w != nil {
			defer w.Close()
		}
		mgr, err := accounts.NewManager(accounts.Config{
			HomesDir:      homesDir,
			WorkspacesDir: workspacesDir,
			ArchiveDir:    archiveDir,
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

func runServe(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)

	var (
		ledgerPath string
		socketPath string
		pipeName   string
		policyDir  string
		nodeID     string
		role       string
	)
	fs.StringVar(&ledgerPath, "ledger", "", "path to SQLite ledger.db")
	fs.StringVar(&socketPath, "socket", "", "Unix domain socket path (Linux)")
	fs.StringVar(&pipeName, "pipe", "", "named pipe name or path (Windows)")
	fs.StringVar(&policyDir, "policy", "", "directory containing schema.cedarschema and default.cedar")
	fs.StringVar(&nodeID, "node-id", "n-local", "local node identifier")
	fs.StringVar(&role, "role", "minion", "node role (minion|overlord)")

	if err := fs.Parse(args); err != nil {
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
	if strings.TrimSpace(ledgerPath) == "" || endpoint == "" || strings.TrimSpace(policyDir) == "" {
		fmt.Fprintf(stderr, "trellisd serve: --ledger, --policy, and --socket (or --pipe) are required\n%s\n", usageText)
		return 2
	}

	bundle, err := policy.LoadBundleFromDir(policyDir)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: load policy bundle: %v\n", err)
		return 1
	}
	eng, err := policy.NewEngine(bundle)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: init policy engine: %v\n", err)
		return 1
	}

	h := sha256.New()
	h.Write(bundle.Schema)
	h.Write([]byte{0})
	h.Write(bundle.Policies)
	bundleHash := "sha256:" + hex.EncodeToString(h.Sum(nil))

	w, err := ledger.Open(ledgerPath, nodeID)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: open ledger: %v\n", err)
		return 1
	}
	defer w.Close()

	ln, err := api.Listen(endpoint)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd serve: listen %q: %v\n", endpoint, err)
		return 1
	}
	defer ln.Close()

	srv := &api.Server{
		Ledger:      w,
		Policy:      eng,
		NodeID:      nodeID,
		Role:        role,
		CoreVersion: version.Version,
		BundleHash:  bundleHash,
		Principal:   servePrincipal(os.Getuid()),
	}

	if err := srv.Serve(ctx, ln); err != nil {
		fmt.Fprintf(stderr, "trellisd serve: %v\n", err)
		return 1
	}
	return 0
}

// servePrincipal resolves callers of the single aux endpoint that `trellisd serve` opens
// (docs/spec/05-design.md section 2.1). Only the daemon's own OS user is the aux; root is
// refused here because admin uses its own admin endpoint. Windows peers have no uid (-1):
// the pipe DACL already limits connections to the daemon's SID and SYSTEM.
// Per-principal endpoints and launch-record pid checks come with proc.launch.
func servePrincipal(selfUID int) func(api.Peer) (string, error) {
	return func(p api.Peer) (string, error) {
		if p.UID < 0 || p.UID == selfUID {
			return "aux", nil
		}
		return "", fmt.Errorf("peer uid %d (pid %d) is not the aux user %d", p.UID, p.PID, selfUID)
	}
}
