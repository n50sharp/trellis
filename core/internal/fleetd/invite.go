// Install-line builder shared between `trellisd node invite` and the setup front door.
// A group on a local network: docs/v1.5.0/ax20-tailscale-optional.md D3, "Built by ax35".
package fleetd

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/registry"
)

// The owner reads these as they are, on the Team page too (screen 9e of docs/v1.5.0/ax20-screens.html).
const (
	localNoFiles = "The install line could not be made: the files for new machines are missing on this machine. Run the installer again on the main machine."
	localNoLinux = "A Linux machine cannot join a group on a local network in this version of Kheira."
	localNoAddr  = "The install line could not be made: this machine has no address on its local network. Check that it is connected, then try again."
)

// localJoinMarker is the line an install.sh has once it can join a group on a local network.
const localJoinMarker = "# kheira-local-network 1"

// InviteInput configures BuildInstallLine.
type InviteInput struct {
	Ctx         context.Context
	OS          string             // "linux" (default) or "windows"
	GetDir      string             // directory with SHA256SUMS and install.sh/install.ps1
	GetURL      string             // optional; defaults to getBase(Realm)
	Realm       RealmStatus        // overlord Host, NodeKey, RealmID, RealmPub, Epoch; Network and Addr in a local group
	AuthKeyFile string             // path to pending.authkey (0600 on Unix); not read in a local group
	TTL         time.Duration      // positive invite TTL
	Registry    *registry.Registry // mints the single-use invite token
	Label       string             // owner label for the invite
}

// ResolveGetDir picks the first existing directory from explicit, <releaseRoot>/get, or <parent of stateDir>/get.
func ResolveGetDir(getDir, releaseRoot, stateDir string) string {
	if d := strings.TrimSpace(getDir); d != "" {
		return d
	}
	for _, root := range []string{strings.TrimSpace(releaseRoot), filepath.Dir(filepath.Clean(strings.TrimSpace(stateDir)))} {
		if root == "" || root == "." {
			continue
		}
		cand := filepath.Join(root, "get")
		if info, err := os.Stat(cand); err == nil && info.IsDir() {
			return cand
		}
	}
	return ""
}

// PendingAuthKeyPath returns the pending tailnet authkey file next to configPath, or the OS default.
func PendingAuthKeyPath(configPath string) string {
	if p := strings.TrimSpace(configPath); p != "" {
		return filepath.Join(filepath.Dir(filepath.Clean(p)), "pending.authkey")
	}
	if runtime.GOOS == "windows" {
		return filepath.Join(cmp.Or(os.Getenv("ProgramData"), `C:\ProgramData`), "Trellis", "config", "pending.authkey")
	}
	return "/etc/trellis/pending.authkey"
}

// BuildInstallLine mints a single-use invite and returns the copy-paste install command and its expiry.
func BuildInstallLine(in InviteInput) (string, time.Time, error) {
	targetOS := cmp.Or(strings.TrimSpace(in.OS), "linux")
	if targetOS != "linux" && targetOS != "windows" {
		return "", time.Time{}, errs.New(errs.E_BAD_REQUEST, "os must be linux or windows")
	}
	label := strings.TrimSpace(in.Label)
	if len(label) > 64 || strings.Trim(label, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._ -") != "" {
		return "", time.Time{}, errs.New(errs.E_BAD_REQUEST, "label must be at most 64 characters of letters, digits, . _ - and space")
	}
	if in.TTL <= 0 {
		return "", time.Time{}, errs.New(errs.E_BAD_REQUEST, "ttl must be positive")
	}
	local := in.Realm.Network == NetworkLocal
	if info, err := os.Stat(in.GetDir); err != nil || !info.IsDir() {
		if local {
			return "", time.Time{}, errs.New(errs.E_BAD_REQUEST, localNoFiles)
		}
		return "", time.Time{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("fleet.get_dir %q is not a directory (build one with scripts/release.sh, or set fleet.get_dir)", in.GetDir))
	}
	var authKey string // a local group has none
	if !local {
		akPath := cmp.Or(strings.TrimSpace(in.AuthKeyFile), PendingAuthKeyPath(""))
		info, err := os.Stat(akPath)
		if err != nil {
			if os.IsNotExist(err) {
				return "", time.Time{}, errs.New(errs.E_CONFLICT, fmt.Sprintf("authkey file %q not found", akPath))
			}
			return "", time.Time{}, err
		}
		if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
			return "", time.Time{}, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("authkey file %q has mode %04o (must not be group- or world-readable)", akPath, info.Mode().Perm()))
		}
		akBytes, err := os.ReadFile(akPath)
		if err != nil {
			return "", time.Time{}, err
		}
		authKey = strings.TrimSpace(string(akBytes))
		if authKey == "" {
			return "", time.Time{}, errs.New(errs.E_BAD_REQUEST, "authkey file is empty")
		}
	}
	if in.Realm.Host == "" || in.Realm.NodeKey == "" || in.Realm.RealmID == "" || in.Realm.RealmPub == "" {
		return "", time.Time{}, errs.New(errs.E_UNAVAILABLE, "the overlord core must be running (realm.status unavailable)")
	}
	if in.Registry == nil {
		return "", time.Time{}, errs.New(errs.E_UNAVAILABLE, "fleetd: registry unavailable")
	}
	var addr string // the main machine's address, as the pin holds it
	if local {
		if _, err := netip.ParseAddr(in.Realm.Addr); err != nil { // addrOf gives the name when there is none
			return "", time.Time{}, errs.New(errs.E_UNAVAILABLE, localNoAddr)
		}
		addr = in.Realm.Addr
	}
	// fileErr: in a local group a file that is not there gets the plain message.
	fileErr := func(err error) error {
		if local && os.IsNotExist(err) {
			return errs.New(errs.E_BAD_REQUEST, localNoFiles)
		}
		return err
	}
	sumsSHA, err := fileSHA256Hex(filepath.Join(in.GetDir, "SHA256SUMS"))
	if err != nil {
		return "", time.Time{}, fileErr(err)
	}
	scriptName := map[string]string{"linux": "install.sh", "windows": "install.ps1"}[targetOS]
	scriptSHA, err := fileSHA256Hex(filepath.Join(in.GetDir, scriptName))
	if err != nil {
		return "", time.Time{}, fileErr(err)
	}
	if local && targetOS == "linux" {
		script, err := os.ReadFile(filepath.Join(in.GetDir, scriptName))
		if err != nil {
			return "", time.Time{}, err
		}
		if !slices.Contains(strings.Split(string(script), "\n"), localJoinMarker) {
			return "", time.Time{}, errs.New(errs.E_CONFLICT, localNoLinux)
		}
	}
	u := cmp.Or(strings.TrimRight(strings.TrimSpace(in.GetURL), "/"), getBase(in.Realm))
	ctx := cmp.Or(in.Ctx, context.Background())
	expires := time.Now().UTC().Add(in.TTL)
	tok, err := in.Registry.MintInviteLabeled(ctx, in.TTL, label)
	if err != nil {
		return "", time.Time{}, err
	}
	argJSON, err := json.Marshal(struct {
		V               int    `json:"v"`
		GetURL          string `json:"get_url"`
		OverlordHost    string `json:"overlord_host"`
		OverlordNodeKey string `json:"overlord_node_key"`
		RealmID         string `json:"realm_id"`
		RealmPub        string `json:"realm_pub"`
		Epoch           int64  `json:"epoch"`
		SumsSHA256      string `json:"sums_sha256"`
		Invite          string `json:"invite"`
		AuthKey         string `json:"authkey,omitempty"` // left out in a local group
		OS              string `json:"os"`
		Net             string `json:"net,omitempty"`           // "local", or left out
		OverlordAddr    string `json:"overlord_addr,omitempty"` // with net
	}{1, u, in.Realm.Host, in.Realm.NodeKey, in.Realm.RealmID, in.Realm.RealmPub, in.Realm.Epoch, sumsSHA, tok, authKey, targetOS, in.Realm.Network, addr})
	if err != nil {
		return "", time.Time{}, err
	}
	joinArg := "t7." + base64.RawURLEncoding.EncodeToString(argJSON)
	if targetOS == "windows" {
		return fmt.Sprintf("$f = \"$env:TEMP\\trellis-install.ps1\"; Invoke-WebRequest -UseBasicParsing -Uri '%s/install.ps1' -OutFile $f; if ((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash -ne '%s') { Remove-Item -LiteralPath $f; throw 'trellis: install.ps1 checksum mismatch' }; powershell -NoProfile -ExecutionPolicy Bypass -File $f '%s'", u, scriptSHA, joinArg), expires, nil
	}
	return fmt.Sprintf("curl -fsSL %s/install.sh -o /tmp/trellis-install.sh && echo \"%s  /tmp/trellis-install.sh\" | sha256sum -c - && sudo sh /tmp/trellis-install.sh %s", u, scriptSHA, joinArg), expires, nil
}

func fileSHA256Hex(p string) (string, error) {
	b, err := os.ReadFile(p)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]), nil
}

// getBase is the /get base URL printed in install lines: https on the MagicDNS name when the front door has a
// certificate, else the plain http address. A local group: plain http from the address (the hashes check the files).
func getBase(rs RealmStatus) string {
	if rs.Network == NetworkLocal {
		return "http://" + net.JoinHostPort(rs.Addr, PortFrontDoor) + "/get"
	}
	if rs.FrontURL != "" {
		return strings.TrimRight(rs.FrontURL, "/") + "/get"
	}
	return fmt.Sprintf("http://%s:%s/get", rs.Host, PortFrontDoor)
}
