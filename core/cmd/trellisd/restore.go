// Spec 013 (E23-S02): trellisd restore <backup-dir> --owner-key <file> --bump-epoch.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/backup"
)

func runRestore(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("restore", flag.ContinueOnError)
	fs.SetOutput(stderr)
	var key, stateDir, aux string
	var bump bool
	fs.StringVar(&stateDir, "state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	fs.StringVar(&key, "owner-key", "", "owner private key file")
	fs.StringVar(&aux, "aux-state", os.Getenv("TRELLIS_AUX_STATE"), "aux state dir whose projection databases are deleted")
	fs.BoolVar(&bump, "bump-epoch", false, "required: the restored overlord takes a higher epoch")
	// the backup dir comes first; flags may follow it
	var dir string
	if len(args) > 0 && len(args[0]) > 0 && args[0][0] != '-' {
		dir, args = args[0], args[1:]
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if dir == "" && fs.NArg() > 0 {
		dir = fs.Arg(0)
	}
	if dir == "" || key == "" {
		fmt.Fprintln(stderr, "usage: trellisd restore <backup-dir> --owner-key <file> --bump-epoch")
		return 2
	}
	res, err := backup.Restore(backup.RestoreConfig{Dir: dir, StateDir: stateDir, KeyFile: key, AuxState: aux, BumpEpoch: bump,
		Lock: func() (io.Closer, error) {
			if err := os.MkdirAll(stateDir, 0o755); err != nil {
				return nil, err
			}
			return acquireLedgerLock(filepath.Join(stateDir, "ledger.db"))
		}})
	if err != nil {
		fmt.Fprintln(stderr, "trellisd restore:", err)
		return 1
	}
	fmt.Fprintf(stdout, "restored %s: epoch %d -> %d\nstart trellisd: it announces epoch %d and your machines follow it\n", res.BackupID, res.EpochFrom, res.EpochTo, res.EpochTo)
	return 0
}
