// trellisd restore <backup-dir> --owner-key <file> [--bump-epoch].
// v1.3.2 bk1a (docs/v1.3.2/bk0-backup-all-machines.md 'Restore order on one machine'): role-aware; --bump-epoch is
// required for an overlord's backup only; the aux, core config and agent home dirs it writes are flags.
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
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/realm"
)

const restoreUsage = "usage: trellisd restore <backup-dir> --owner-key <file> [--bump-epoch (an overlord's backup)] " +
	"[--aux-config dir] [--aux-state dir] [--core-config file] [--homes-dir dir]"

func runRestore(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("restore", flag.ContinueOnError)
	fs.SetOutput(stderr)
	var key, stateDir, auxConfig, auxState, coreConfig, homes string
	var bump bool
	fs.StringVar(&stateDir, "state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	fs.StringVar(&key, "owner-key", "", "owner private key file")
	fs.StringVar(&auxConfig, "aux-config", os.Getenv("TRELLIS_AUX_CONFIG"), "aux config dir the backup's aux config replaces (default the install's)")
	fs.StringVar(&auxState, "aux-state", os.Getenv("TRELLIS_AUX_STATE"), "aux state dir: its databases are deleted, the backup's state files written back (default the install's)")
	fs.StringVar(&coreConfig, "core-config", budget.DefaultConfigPath(), "core.toml; the backup's core config files go into its dir")
	fs.StringVar(&homes, "homes-dir", accounts.DefaultConfig().HomesDir, "parent directory of the agent homes (skills and notes are written back)")
	fs.BoolVar(&bump, "bump-epoch", false, "required for an overlord's backup: the restored overlord takes a higher epoch")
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
		fmt.Fprintln(stderr, restoreUsage)
		return 2
	}
	res, err := backup.Restore(backup.RestoreConfig{Dir: dir, StateDir: stateDir, KeyFile: key, BumpEpoch: bump,
		AuxConfig: auxConfig, AuxState: auxState, CoreConfig: filepath.Dir(coreConfig), Homes: homes,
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
	if res.Role == realm.RoleMinion {
		fmt.Fprintf(stdout, "restored %s: minion, pin and highest epoch kept\nstart trellisd: it follows your overlord's epoch\n", res.BackupID)
		return 0
	}
	fmt.Fprintf(stdout, "restored %s: epoch %d -> %d\nstart trellisd: it announces epoch %d and your machines follow it\n", res.BackupID, res.EpochFrom, res.EpochTo, res.EpochTo)
	return 0
}
