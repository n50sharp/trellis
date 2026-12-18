// trellisd backup init-key|set-key|run|verify. `run` asks a running serve over the admin
// endpoint (it holds the ledger) and falls back to running in-process like ctl does.
// v1.3.2 bk1a (docs/v1.3.2/bk0-backup-all-machines.md option A): set-key installs the one fleet owner key on every
// machine; run --aux-config/--aux-state/--core-config/--homes-dir back up other dirs in-process, with serve stopped.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/backup"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

const backupUsage = "usage: trellisd backup init-key --out <file> [--force] | set-key <owner.pub> [--force] | " +
	"run [--target dir] [--keep n] [--aux-config dir] [--aux-state dir] [--core-config file] [--homes-dir dir] | verify <dir>"

func runBackup(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, backupUsage)
		return 2
	}
	sub, rest := args[0], args[1:]
	var pos string // set-key and verify take their file first; flags may follow it
	if len(rest) > 0 && len(rest[0]) > 0 && rest[0][0] != '-' {
		pos, rest = rest[0], rest[1:]
	}
	fs := flag.NewFlagSet("backup "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)
	defSock, defPipe := defaultCtlEndpoints()
	var out, target, socket, pipe, stateDir string
	var dirs backup.Dirs
	var coreConfig string
	var force bool
	var keep int
	fs.StringVar(&stateDir, "state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	fs.StringVar(&out, "out", "", "init-key: private key file to write")
	fs.BoolVar(&force, "force", false, "init-key: replace an existing owner key")
	fs.StringVar(&target, "target", "", "run: backup target directory")
	fs.IntVar(&keep, "keep", 0, "run: backups to keep (default 7)")
	fs.StringVar(&socket, "socket", defSock, "core admin socket")
	fs.StringVar(&pipe, "pipe", defPipe, "core admin pipe (Windows)")
	fs.StringVar(&dirs.AuxConfig, "aux-config", "", "run: aux config dir (default env TRELLIS_AUX_CONFIG, else the install's)")
	fs.StringVar(&dirs.AuxState, "aux-state", "", "run: aux state dir (default env TRELLIS_AUX_STATE, else the install's)")
	fs.StringVar(&coreConfig, "core-config", "", "run: core.toml; its dir holds the core config files (default the install's)")
	fs.StringVar(&dirs.Homes, "homes-dir", "", "run: parent directory of the agent homes (default the install's)")
	if err := fs.Parse(rest); err != nil {
		return 2
	}
	if pos == "" && fs.NArg() > 0 {
		pos = fs.Arg(0)
	}
	if coreConfig != "" {
		dirs.CoreConfig = filepath.Dir(coreConfig)
	}
	fail := func(err error) int { fmt.Fprintln(stderr, "trellisd backup:", err); return 1 }
	switch sub {
	case "init-key":
		if out == "" {
			fmt.Fprintln(stderr, backupUsage)
			return 2
		}
		fp, err := backup.InitKey(stateDir, out, force)
		if err != nil {
			return fail(err)
		}
		fmt.Fprintf(stdout, "owner key fingerprint %s\nkeep %s off this machine\n", fp, out)
	case "set-key":
		if pos == "" {
			fmt.Fprintln(stderr, backupUsage)
			return 2
		}
		fp, err := backup.SetKey(stateDir, pos, force)
		if err != nil {
			return fail(err)
		}
		fmt.Fprintf(stdout, "this machine's backups are sealed to owner key %s\n", fp)
	case "run":
		p := backup.RunParams{Target: target, Keep: keep, Dirs: dirs}
		var res backup.RunResult
		inProcess := dirs != (backup.Dirs{})
		if inProcess {
			// Named dirs: serve backs up its own, so this runs here and only while serve is stopped.
			if err := os.MkdirAll(stateDir, 0o755); err != nil {
				return fail(err)
			}
			lock, err := acquireLedgerLock(filepath.Join(stateDir, "ledger.db"))
			if err != nil {
				return fail(fmt.Errorf("serve is running (%v): it backs up its own dirs; stop it to name others", err))
			}
			defer lock.Close()
		} else if err := callCoreRPC(socket, pipe, "backup.run", p, &res); err != nil {
			var ee *errs.Error
			if errors.As(err, &ee) {
				return fail(err)
			}
			inProcess = true // no serve answering
		}
		if inProcess {
			backup.OpenOwnLedger = true
			var err error
			if res, err = backup.Run(stateDir, p); err != nil {
				return fail(err)
			}
		}
		b, _ := json.Marshal(res)
		fmt.Fprintln(stdout, string(b))
		if !res.OK {
			return 1
		}
	case "verify":
		if pos == "" {
			fmt.Fprintln(stderr, backupUsage)
			return 2
		}
		if err := backup.Verify(pos); err != nil {
			return fail(err)
		}
		fmt.Fprintln(stdout, "backup verified")
	default:
		fmt.Fprintln(stderr, backupUsage)
		return 2
	}
	return 0
}

// setBackupLedger hands serve's ledger writer to the backup package so backups run over RPC or on the daily
// schedule append their backup_run through the one live writer (a second writer would fork the hash chain).
// Called by serve right after ledger.Open (main.go).
func setBackupLedger(w *ledger.Writer) {
	if w != nil {
		backup.Ledger = w
	}
}
