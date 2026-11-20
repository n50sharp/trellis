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
	"runtime"
	"strings"
	"syscall"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/version"
)

const usageText = `usage: trellisd <command>

Commands:
  version    print version and exit
  serve      run core.v1 API server (--ledger <path> --socket <path>|--pipe <name> --policy <dir>)`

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
	default:
		fmt.Fprintln(stderr, usageText)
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
