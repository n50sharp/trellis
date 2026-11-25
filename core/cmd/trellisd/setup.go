// trellisd setup: first-run setup on the overlord (specs/010-ops-setup/spec.md design decision 2; T123).
package main

import (
	"cmp"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"path/filepath"
	"runtime"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/realm"
)

const setupClaimTTL = 15 * time.Minute

// setupHint is the wording of the "run this" lines: Windows has no sudo, so it says to use an Administrator shell.
func setupHint(goos string) string {
	if goos == "windows" {
		return "run as Administrator:"
	}
	return "run:"
}

// setupDataDir is where the get dir and the authkey file live on Windows ("" elsewhere: the usual paths) (install.ps1 -Overlord writes them there).
func setupDataDir(goos string) string {
	if goos == "windows" {
		return `C:\ProgramData\Trellis`
	}
	return ""
}

func runSetup(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if !currentIsAdmin() {
		fmt.Fprintf(stderr, "trellisd setup: %s: admin command requires root or Administrator privileges\n", errs.EForbidden)
		return 1
	}
	fs := flag.NewFlagSet("setup", flag.ContinueOnError)
	fs.SetOutput(stderr)
	stateDir := fs.String("state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	cfgPath := fs.String("core-config", budget.DefaultConfigPath(), "core config file")
	releaseRoot := fs.String("release-root", "", "release root (get_dir defaults to <root>/get)")
	statusFlag := fs.Bool("status", false, "print owner login, authkey present, and get dir status")
	asJSON := fs.Bool("json", false, "print JSON (with --status)")
	adm := addAdminFlags(fs)
	if err := fs.Parse(args); err != nil || fs.NArg() != 0 {
		return 2
	}
	role, err := realm.LoadRole(*stateDir)
	if err != nil || role != realm.RoleOverlord {
		fmt.Fprintf(stderr, "trellisd setup: role is %q (not overlord); %s\n  trellisd role set overlord\n", cmp.Or(string(role), "unset"), setupHint(runtime.GOOS))
		return 1
	}
	fc, err := budget.LoadFleetConfig(*cfgPath)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd setup: %v\n", err)
		return 1
	}
	c := &fleetCmd{stateDir: *stateDir, cfgPath: *cfgPath, admin: adm, ledgerPath: filepath.Join(*stateDir, "ledger.db")}
	var rst fleetd.RealmStatus
	up, _ := c.rpc("realm.status", &rst)
	host := fleetd.Hostname(realm.RoleOverlord, fc.Hostname)
	if up && rst.Host != "" {
		host = rst.Host
	}
	if *statusFlag {
		st := fleetd.InspectSetup(fc.OwnerLogin, *cfgPath, fc.GetDir, *releaseRoot, *stateDir, host)
		if *asJSON {
			_ = json.NewEncoder(stdout).Encode(st)
			return 0
		}
		fmt.Fprintf(stdout, "owner_login: %s\nauthkey_present: %t\nget_dir_ok: %t\noverlord_host: %s\n",
			cmp.Or(st.OwnerLogin, "(unset)"), st.AuthKeyPresent, st.GetDirOK, st.OverlordHost)
		if d := setupDataDir(runtime.GOOS); d != "" && (!st.GetDirOK || !st.AuthKeyPresent) {
			fmt.Fprintf(stdout, "data_dir: %s\n", d)
		}
		return 0
	}
	tok, _, err := fleetd.MintSetupClaim(*stateDir, setupClaimTTL)
	if err != nil {
		fmt.Fprintf(stderr, "trellisd setup: %v\n", err)
		return 1
	}
	fmt.Fprintf(stdout, "http://%s:%s/setup/claim?t=%s\n", host, fleetd.PortFrontDoor, tok)
	_ = ctx
	return 0
}
