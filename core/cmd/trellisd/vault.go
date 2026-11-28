// trellisd vault migrate --to user|machine (R33 card 3, docs/spec/notes/r33-user-level-services.md).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/vault"
)

const vaultUsageText = `usage: trellisd vault migrate --to <user|machine> [--state-dir <dir>] [--json]

Re-wraps the vault data key for user-level or machine-level operation, keeping a backup
of the previous wrapped key at <state-dir>/vault.key.bak. Safe to re-run.`

func runVault(_ context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, vaultUsageText)
		return 2
	}
	if args[0] != "migrate" {
		fmt.Fprintln(stderr, vaultUsageText)
		return 2
	}
	fs := flag.NewFlagSet("vault migrate", flag.ContinueOnError)
	fs.SetOutput(stderr)
	defState := accounts.DefaultConfig().StateDir
	var to, stateDir string
	var asJSON bool
	fs.StringVar(&to, "to", "", "target key scope: user or machine")
	fs.StringVar(&stateDir, "state-dir", defState, "core state directory")
	fs.BoolVar(&asJSON, "json", false, "print JSON")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
	}
	if fs.NArg() != 0 || to == "" {
		fmt.Fprintln(stderr, vaultUsageText)
		return 2
	}
	scope, err := vault.ParseKeyScope(to)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd vault migrate: %v\n", err)
		return 2
	}
	res, err := vault.Migrate(stateDir, scope)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd vault migrate: %v\n", err)
		return 1
	}
	if asJSON {
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(res)
		return 0
	}
	if res.Changed {
		fmt.Fprintf(stdout, "vault key migrated to %s (backup: %s)\n", res.ToScope, res.BackupPath)
	} else {
		fmt.Fprintf(stdout, "vault key already at %s\n", res.ToScope)
	}
	return 0
}
