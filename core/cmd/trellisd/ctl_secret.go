// trellisd ctl secret put|list|rotate|revoke (docs/spec/03-architecture.md K6; docs/spec/05-design.md 2.2
// secret.put/rotate/revoke, secret.list; docs/spec/01-prd.md E19-S03). Admin only (runCtl checks
// isAdmin). Values come from stdin only, never argv; works with the core running or stopped: with the
// ledger held by a running core, secret.changed waits in vault.json and the core appends it.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

// ctlStdin is where `ctl secret put/rotate` reads the value; tests replace it.
var ctlStdin io.Reader = os.Stdin

const ctlSecretUsage = `usage: trellisd ctl secret <put|rotate|revoke> <name> [--scope node|agent:<id>] [--agents a,b (put)]
       trellisd ctl secret list [--scope s] [--json]
The value for put and rotate is read from stdin (hidden on a terminal), never from an argument.
Common flags: --state-dir, --ledger, --node-id`

func runCtlSecret(_ context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, ctlSecretUsage)
		return 2
	}
	sub := args[0]
	cmd := "ctl secret " + sub
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(stderr)
	defState := accounts.DefaultConfig().StateDir
	var stateDir, ledgerPath, nodeID, scope, agents string
	var asJSON bool
	fs.StringVar(&stateDir, "state-dir", defState, "core state directory")
	fs.StringVar(&ledgerPath, "ledger", filepath.Join(defState, "ledger.db"), "path to SQLite ledger.db")
	fs.StringVar(&nodeID, "node-id", "n-local", "local node identifier")
	defScope := vault.ScopeNode
	switch sub {
	case "put":
		fs.StringVar(&agents, "agents", "", "comma-separated agent ids allowed to use a node secret")
	case "list":
		defScope = ""
		fs.BoolVar(&asJSON, "json", false, "print JSON")
	case "rotate", "revoke":
	default:
		fmt.Fprintln(stderr, ctlSecretUsage)
		return 2
	}
	fs.StringVar(&scope, "scope", defScope, "node or agent:<id>")
	// Flags may follow the name: parse, take one positional, repeat.
	var pos []string
	for rest := args[1:]; ; {
		if err := fs.Parse(rest); err != nil {
			return 2
		}
		if fs.NArg() == 0 {
			break
		}
		pos, rest = append(pos, fs.Arg(0)), fs.Args()[1:]
	}
	if !flagVisited(fs, "ledger") && flagVisited(fs, "state-dir") {
		ledgerPath = filepath.Join(filepath.Clean(stateDir), "ledger.db")
	}
	want := 1
	if sub == "list" {
		want = 0
	}
	if len(pos) != want {
		if want == 1 && len(pos) > 1 && sub != "revoke" {
			fmt.Fprintf(stderr, "trellisd %s: %s: the value is read from stdin, never from an argument\n", cmd, errs.E_BAD_REQUEST)
		} else {
			fmt.Fprintln(stderr, ctlSecretUsage)
		}
		return 2
	}

	v, err := vault.Open(stateDir)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd %s: %v\n", cmd, err)
		return 1
	}
	if sub == "list" {
		return printSecretList(stdout, stderr, v.List(scope), asJSON)
	}

	name := pos[0]
	var value []byte
	if sub != "revoke" {
		if value, err = vault.ReadValue(ctlStdin, stderr); err != nil {
			fmt.Fprintf(stderr, "trellisd %s: %v\n", cmd, err)
			return 1
		}
		defer clear(value)
	}
	w, lock, err := openCtlLedger(ledgerPath, nodeID, flagVisited(fs, "node-id"))
	var e *errs.Error
	switch {
	case errors.As(err, &e) && e.Code == errs.E_CONFLICT && !flagVisited(fs, "node-id"):
		fmt.Fprintf(stderr, "trellisd %s: core is running; it records the ledger event\n", cmd)
	case err != nil:
		fmt.Fprintf(stderr, "trellisd %s: %v\n", cmd, err)
		return 1
	}
	if lock != nil {
		defer lock.Close()
	}
	if w != nil {
		defer w.Close()
		v.Ledger = w
	}
	switch sub {
	case "put":
		var allow []string
		if strings.TrimSpace(agents) != "" {
			allow = strings.Split(agents, ",")
			for i := range allow {
				allow[i] = strings.TrimSpace(allow[i])
			}
		}
		err = v.Put(scope, name, value, "admin", allow...)
	case "rotate":
		err = v.Rotate(scope, name, value, "admin")
	default:
		err = v.Revoke(scope, name, "admin")
	}
	if err != nil {
		fmt.Fprintf(stderr, "trellisd %s: %v\n", cmd, err)
		return 1
	}
	fmt.Fprintf(stdout, "%s %s/%s\n", map[string]string{"put": "stored", "rotate": "rotated", "revoke": "revoked"}[sub], scope, name)
	return 0
}

func printSecretList(stdout, stderr io.Writer, list []vault.Meta, asJSON bool) int {
	if asJSON {
		return writeJSONOut(stdout, stderr, "ctl secret list", list)
	}
	ts := func(t *time.Time) string {
		if t == nil {
			return "-"
		}
		return t.Format(time.RFC3339)
	}
	tw := tabwriter.NewWriter(stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "SCOPE\tNAME\tCREATED\tROTATED\tLAST_USED\tREVOKED\tAGENTS")
	for _, m := range list {
		ag := strings.Join(m.Agents, ",")
		if ag == "" {
			ag = "-"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", m.Scope, m.Name, m.Created.Format(time.RFC3339), ts(m.Rotated), ts(m.LastUsed), ts(m.Revoked), ag)
	}
	return map[bool]int{true: 0, false: 1}[tw.Flush() == nil]
}
