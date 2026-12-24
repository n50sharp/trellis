// trellisd setup: first-run setup on the overlord, and local-group owner recovery
// (docs/v1.5.0/ax20-tailscale-optional.md section D4, card ax27).
package main

import (
	"cmp"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/lannet"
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
		fmt.Fprintf(stderr, "trellisd setup: %s: admin command requires root or Administrator privileges\n", errs.E_FORBIDDEN)
		return 1
	}
	fs := flag.NewFlagSet("setup", flag.ContinueOnError)
	fs.SetOutput(stderr)
	stateDir := fs.String("state-dir", accounts.DefaultConfig().StateDir, "core state directory")
	cfgPath := fs.String("core-config", budget.DefaultConfigPath(), "core config file")
	releaseRoot := fs.String("release-root", "", "release root (get_dir defaults to <root>/get)")
	statusFlag := fs.Bool("status", false, "print owner login, authkey present, and get dir status")
	signOutAll := fs.Bool("sign-out-all", false, "sign every device out and print a new owner link (local group only)")
	asJSON := fs.Bool("json", false, "print JSON (with --status)")
	adm := addAdminFlags(fs)
	if err := fs.Parse(args); err != nil || fs.NArg() != 0 {
		return 2
	}
	if *statusFlag && *signOutAll {
		fmt.Fprintln(stderr, "trellisd setup: --status and --sign-out-all cannot be used together")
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
	if !fc.Local && *signOutAll {
		fmt.Fprintln(stderr, errNotUsedTailscale)
		return 2
	}
	c := &fleetCmd{stateDir: *stateDir, cfgPath: *cfgPath, admin: adm, ledgerPath: filepath.Join(*stateDir, "ledger.db")}
	var rst fleetd.RealmStatus
	up, rpcErr := c.rpc("realm.status", &rst)
	host := fleetd.Hostname(realm.RoleOverlord, fc.Hostname)
	if fc.Local {
		osHost, _ := os.Hostname()
		host = lannet.MachineName(osHost)
	}
	if up && rpcErr == nil && rst.Host != "" {
		host = rst.Host
	}
	if *statusFlag {
		st := fleetd.InspectSetup(fc.OwnerLogin, *cfgPath, fc.GetDir, *releaseRoot, *stateDir, host)
		if fc.Local {
			if *asJSON {
				_ = json.NewEncoder(stdout).Encode(struct {
					OwnerLogin string `json:"owner_login"`
					GetDirOK   bool   `json:"get_dir_ok"`
					Network    string `json:"network"`
					Address    string `json:"address"`
					Name       string `json:"name"`
				}{st.OwnerLogin, st.GetDirOK, fleetd.NetworkLocal, rst.Addr, host})
				return 0
			}
			fmt.Fprintf(stdout, "owner_login: %s\nget_dir_ok: %t\nnetwork: %s\naddress: %s\nname: %s\n",
				cmp.Or(st.OwnerLogin, "(unset)"), st.GetDirOK, fleetd.NetworkLocal, cmp.Or(rst.Addr, "(unset)"), host)
			if d := setupDataDir(runtime.GOOS); d != "" && !st.GetDirOK {
				fmt.Fprintf(stdout, "data_dir: %s\n", d)
			}
			return 0
		}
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
	if fc.Local {
		if rpcErr != nil || !up || rst.Host == "" {
			fmt.Fprintln(stderr, "Kheira is not running on this machine. Start it or restart the computer,\nthen run trellisd setup again.")
			return 1
		}
		if *signOutAll {
			if err := fleetd.SignOutAllOwners(*stateDir); err != nil {
				fmt.Fprintf(stderr, "trellisd setup: %v\n", err)
				return 1
			}
			fmt.Fprintln(stdout, "Every device is signed out now.")
		}
		tok, _, err := fleetd.MintSetupClaim(*stateDir, setupClaimTTL)
		if err != nil {
			fmt.Fprintf(stderr, "trellisd setup: %v\n", err)
			return 1
		}
		printLocalSetup(stdout, rst, tok)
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

// printLocalSetup prints the owner-link block (screens 2a and 2f of docs/v1.5.0/ax20-screens.html).
func printLocalSetup(stdout io.Writer, rst fleetd.RealmStatus, tok string) {
	linkHost := cmp.Or(rst.LocalName, rst.Host)
	addrHost := cmp.Or(rst.Addr, rst.Host)
	fmt.Fprintf(stdout, "\n  Open this link in a browser on THIS machine to become the owner.\n  It works once and for 15 minutes.\n\n    https://%s/setup/claim?t=%s\n\n  Kheira's address for your other devices:\n\n",
		net.JoinHostPort(linkHost, fleetd.PortFrontDoor), tok)
	if rst.LocalName != "" {
		fmt.Fprintf(stdout, "    https://%s\n    if a device does not find that name: https://%s\n",
			net.JoinHostPort(rst.LocalName, fleetd.PortFrontDoor), net.JoinHostPort(addrHost, fleetd.PortFrontDoor))
	} else {
		fmt.Fprintf(stdout, "    https://%s\n    (this machine does not announce its name on the network. If its\n     address changes, your devices sign in again with a new code.\n     Reserve the address in your router.)\n",
			net.JoinHostPort(addrHost, fleetd.PortFrontDoor))
	}
	fmt.Fprintf(stdout, "\n  Other devices show a warning until they trust Kheira's certificate.\n  Before you continue there, compare the fingerprint the browser shows\n  with this one (it is also under Team > Your devices > Add a device):\n\n%s\n  A new owner link at any time (as Administrator, on this machine):\n    trellisd setup\n",
		formatSetupFingerprint(rst.PageFingerprint))
}

func formatSetupFingerprint(fp string) string {
	fields := strings.Fields(fp)
	if len(fields) == 16 {
		return "    " + strings.Join(fields[:8], " ") + "\n    " + strings.Join(fields[8:], " ") + "\n"
	}
	return "    " + fp + "\n"
}
