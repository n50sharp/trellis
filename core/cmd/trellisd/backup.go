// Spec 013 (E23-S01): trellisd backup init-key|run|verify. `run` asks a running serve over the admin
// endpoint (it holds the ledger) and falls back to running in-process like ctl does.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/backup"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
)

const backupUsage = "usage: trellisd backup init-key --out <file> [--force] | run [--target dir] [--keep n] | verify <dir>"

func runBackup(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, backupUsage)
		return 2
	}
	sub := args[0]
	fs := flag.NewFlagSet("backup "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)
	defSock, defPipe := defaultCtlEndpoints()
	var out, target, socket, pipe, stateDir string
	var force bool
	var keep int
	fs.StringVar(&stateDir, "state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	fs.StringVar(&out, "out", "", "init-key: private key file to write")
	fs.BoolVar(&force, "force", false, "init-key: replace an existing owner key")
	fs.StringVar(&target, "target", "", "run: backup target directory")
	fs.IntVar(&keep, "keep", 0, "run: backups to keep (default 7)")
	fs.StringVar(&socket, "socket", defSock, "core admin socket")
	fs.StringVar(&pipe, "pipe", defPipe, "core admin pipe (Windows)")
	if err := fs.Parse(args[1:]); err != nil {
		return 2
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
	case "run":
		p := backup.RunParams{Target: target, Keep: keep}
		var res backup.RunResult
		err := callCoreRPC(socket, pipe, "backup.run", p, &res)
		var ee *errs.Error
		if err != nil && errors.As(err, &ee) {
			return fail(err)
		}
		if err != nil { // no serve answering: run in-process
			backup.OpenOwnLedger = true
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
		if fs.NArg() != 1 {
			fmt.Fprintln(stderr, backupUsage)
			return 2
		}
		if err := backup.Verify(fs.Arg(0)); err != nil {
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
