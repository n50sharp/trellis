// Command trellis-priv is the optional admin helper of Trellis isolation (R33 card 4a,
// docs/spec/notes/r33-user-level-services.md Option B). It runs as root (a socket-activated systemd unit) or LocalSystem
// (a Windows service) and answers only the owner's user-level core with three requests: account.create, account.delete,
// acl.apply (internal/priv). It never runs a command it is handed. Launch-as is card 4b.
//
//	trellis-priv version
//	trellis-priv serve   --owner-uid N|--owner-sid S --root DIR --homes-dir DIR [--stdio | --socket PATH | --pipe NAME]
//	trellis-priv install --owner-uid N [--owner-gid N] | --owner-sid S  --root DIR --homes-dir DIR [--src EXE] [--dry-run]
//	trellis-priv uninstall  (same owner flags)
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"os/user"
	"runtime"
	"strconv"
	"time"

	"trellis.dev/core/internal/install"
	"trellis.dev/core/internal/priv"
	"trellis.dev/core/internal/version"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Stdout, os.Stderr))
}

type common struct {
	ownerUID, ownerGID       int
	ownerSID, root, homesDir string
	stdio                    bool
	socket, pipe, src        string
	dryRun                   bool
}

func (c *common) flags(name string, stderr io.Writer) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.IntVar(&c.ownerUID, "owner-uid", 0, "Linux: the only uid served")
	fs.IntVar(&c.ownerGID, "owner-gid", 0, "Linux: gid of the socket (default: the owner's primary group)")
	fs.StringVar(&c.ownerSID, "owner-sid", "", "Windows: the only SID served")
	fs.StringVar(&c.root, "root", "", "the owner's Trellis state dir; acl.apply is limited to it")
	fs.StringVar(&c.homesDir, "homes-dir", "", "agent homes dir (account home paths)")
	fs.BoolVar(&c.stdio, "stdio", false, "serve one connection on stdin/stdout (systemd Accept=yes)")
	fs.StringVar(&c.socket, "socket", "", "Linux: serve this unix socket path (tests, manual runs)")
	fs.StringVar(&c.pipe, "pipe", "", "Windows: pipe name (default derived from the SID)")
	fs.StringVar(&c.src, "src", "", "install: the trellis-priv binary to copy to the root-owned path (default: this one)")
	fs.BoolVar(&c.dryRun, "dry-run", false, "install: report, write nothing")
	return fs
}

func run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "usage: trellis-priv <version|serve|install|uninstall> [flags]")
		return 2
	}
	switch args[0] {
	case "version":
		fmt.Fprintf(stdout, "trellis-priv %s (%s) %s/%s protocol %d\n", version.Version, version.Commit, runtime.GOOS, runtime.GOARCH, priv.Version)
		return 0
	case "serve":
		var c common
		if err := c.flags("serve", stderr).Parse(args[1:]); err != nil {
			return 2
		}
		return runServe(ctx, c, stderr)
	case "install", "uninstall":
		var c common
		if err := c.flags(args[0], stderr).Parse(args[1:]); err != nil {
			return 2
		}
		return runInstall(args[0], c, stdout, stderr)
	}
	fmt.Fprintf(stderr, "trellis-priv: unknown command %q\n", args[0])
	return 2
}

func (c common) spec() (install.IsolationSpec, error) {
	gid := c.ownerGID
	if gid == 0 && runtime.GOOS != "windows" {
		if u, err := user.LookupId(strconv.Itoa(c.ownerUID)); err == nil {
			gid, _ = strconv.Atoi(u.Gid)
		}
	}
	s := install.IsolationSpec{GOOS: runtime.GOOS, OwnerUID: c.ownerUID, OwnerGID: gid, OwnerSID: c.ownerSID, Root: c.root, HomesDir: c.homesDir}
	if runtime.GOOS != "windows" && gid == 0 {
		return s, fmt.Errorf("cannot find the primary group of uid %d; pass --owner-gid", c.ownerUID)
	}
	return s, nil
}

func runInstall(cmd string, c common, stdout, stderr io.Writer) int {
	s, err := c.spec()
	if err == nil && cmd == "install" {
		if c.src == "" {
			c.src, err = os.Executable()
		}
		if err == nil {
			err = install.ApplyIsolation(s, c.src, install.ApplyOptions{DryRun: c.dryRun})
		}
	} else if err == nil {
		err = install.RemoveIsolation(s, install.ApplyOptions{DryRun: c.dryRun})
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellis-priv %s: %v (this step needs root / an elevated prompt)\n", cmd, err)
		return 1
	}
	for _, f := range install.IsolationFiles(s) {
		fmt.Fprintf(stdout, "%s: %s\n", cmd, f)
	}
	return 0
}

// auditLog writes one JSON line per request and answer to stderr (the journal / service log).
func auditLog(w io.Writer) priv.AuditFunc {
	return func(peer string, r priv.Request, resp priv.Response) {
		b, _ := json.Marshal(map[string]any{"ts": time.Now().UTC().Format(time.RFC3339), "peer": peer, "op": r.Op,
			"name": r.Name, "path": r.Path, "account": r.Account, "rights": r.Rights, "ok": resp.OK, "code": resp.Code, "error": resp.Error})
		fmt.Fprintln(w, string(b))
	}
}
