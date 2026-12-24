package fleetd

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

func writeFakeGetDir(t *testing.T) (dir, shSHA, psSHA, sumsSHA string) {
	t.Helper()
	dir = t.TempDir()
	sh := []byte("#!/bin/sh\necho ok\n")
	ps := []byte("Write-Output ok\n")
	for name, b := range map[string][]byte{"install.sh": sh, "install.ps1": ps} {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sumHex := func(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }
	shSHA, psSHA = sumHex(sh), sumHex(ps)
	sums := []byte(fmt.Sprintf("%s  install.sh\n%s  install.ps1\n", shSHA, psSHA))
	if err := os.WriteFile(filepath.Join(dir, "SHA256SUMS"), sums, 0o600); err != nil {
		t.Fatal(err)
	}
	return dir, shSHA, psSHA, sumHex(sums)
}

func TestBuildInstallLineLinuxAndWindows(t *testing.T) {
	getDir, shSHA, psSHA, sumsSHA := writeFakeGetDir(t)
	akFile := filepath.Join(t.TempDir(), "pending.authkey")
	if err := os.WriteFile(akFile, []byte("tskey-auth-test\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()

	st := RealmStatus{Host: "trellis-overlord-o", NodeKey: "nk-ov", RealmID: "realm-1", RealmPub: "pub-1", Epoch: 3}

	lin, exp, err := BuildInstallLine(InviteInput{
		OS: "linux", GetDir: getDir, Realm: st, AuthKeyFile: akFile, TTL: 24 * time.Hour, Registry: reg,
	})
	if err != nil {
		t.Fatalf("linux BuildInstallLine: %v", err)
	}
	if d := time.Until(exp); d < 23*time.Hour || d > 25*time.Hour {
		t.Fatalf("expires delta = %v, want ~24h", d)
	}
	wantLinPrefix := fmt.Sprintf(`curl -fsSL http://trellis-overlord-o:4443/get/install.sh -o /tmp/trellis-install.sh && echo "%s  /tmp/trellis-install.sh" | sha256sum -c - && sudo sh /tmp/trellis-install.sh t7.`, shSHA)
	if !strings.HasPrefix(lin, wantLinPrefix) {
		t.Fatalf("linux line = %q, want prefix %q", lin, wantLinPrefix)
	}
	fields := strings.Fields(lin)
	raw, _ := strings.CutPrefix(fields[len(fields)-1], "t7.")
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		t.Fatalf("decode join arg: %v", err)
	}
	var got struct {
		V          int    `json:"v"`
		GetURL     string `json:"get_url"`
		SumsSHA256 string `json:"sums_sha256"`
		Invite     string `json:"invite"`
		AuthKey    string `json:"authkey"`
		OS         string `json:"os"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got.V != 1 || got.GetURL != "http://trellis-overlord-o:4443/get" || got.SumsSHA256 != sumsSHA || got.AuthKey != "tskey-auth-test" || got.OS != "linux" {
		t.Fatalf("decoded arg = %+v", got)
	}
	if res, err := reg.ConsumeInvite(context.Background(), got.Invite, "n-test"); err != nil || res != registry.InviteValid {
		t.Fatalf("ConsumeInvite = %q, %v", res, err)
	}

	win, _, err := BuildInstallLine(InviteInput{
		OS: "windows", GetDir: getDir, GetURL: "http://custom:4443/get/", Realm: st, AuthKeyFile: akFile, TTL: time.Hour, Registry: reg,
	})
	if err != nil {
		t.Fatalf("windows BuildInstallLine: %v", err)
	}
	if !strings.Contains(win, "http://custom:4443/get/install.ps1") || !strings.Contains(win, psSHA) || !strings.Contains(win, "Invoke-WebRequest") {
		t.Fatalf("windows line = %q", win)
	}
}

func TestBuildInstallLineValidation(t *testing.T) {
	getDir, _, _, _ := writeFakeGetDir(t)
	akFile := filepath.Join(t.TempDir(), "pending.authkey")
	if err := os.WriteFile(akFile, []byte("tskey-auth-test\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	reg, err := registry.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	st := RealmStatus{Host: "trellis-overlord-o", NodeKey: "nk-ov", RealmID: "realm-1", RealmPub: "pub-1", Epoch: 1}

	if _, _, err := BuildInstallLine(InviteInput{OS: "darwin", GetDir: getDir, Realm: st, AuthKeyFile: akFile, TTL: time.Hour, Registry: reg}); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("bad os err = %v", err)
	}
	if _, _, err := BuildInstallLine(InviteInput{OS: "linux", GetDir: getDir, Realm: st, AuthKeyFile: akFile, TTL: 0, Registry: reg}); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("zero ttl err = %v", err)
	}
	if runtime.GOOS != "windows" {
		badAK := filepath.Join(t.TempDir(), "bad.authkey")
		_ = os.WriteFile(badAK, []byte("tskey-bad\n"), 0o644)
		if _, _, err := BuildInstallLine(InviteInput{OS: "linux", GetDir: getDir, Realm: st, AuthKeyFile: badAK, TTL: time.Hour, Registry: reg}); codeOf(err) != errs.E_FORBIDDEN {
			t.Fatalf("bad perm err = %v", err)
		}
	}
}

// Tests for a group on a plain local network (no Tailscale), ax35.

const (
	localNoFilesMsg  = "The install line could not be made: the files for new machines are missing on this machine. Run the installer again on the main machine."
	localNoLinuxMsg  = "A Linux machine cannot join a group on a local network in this version of Kheira."
	localNoAddrMsg   = "The install line could not be made: this machine has no address on its local network. Check that it is connected, then try again."
	localMarkerLine  = "# kheira-local-network 1"
	localAuthKeyText = "tskey-auth-must-not-travel"
)

func localRealm() RealmStatus {
	return RealmStatus{Network: "local", Addr: "192.168.77.5", Host: "main-pc", NodeKey: "lan:ov", RealmID: "realm-1", RealmPub: "pub-1", Epoch: 2}
}

// writeInstallSh replaces install.sh in a fake get directory.
func writeInstallSh(t *testing.T, getDir, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(getDir, "install.sh"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func localGetDir(t *testing.T) string {
	t.Helper()
	dir, _, _, _ := writeFakeGetDir(t)
	writeInstallSh(t, dir, "#!/bin/sh\n"+localMarkerLine+"\necho ok\n")
	return dir
}

func testRegistry(t *testing.T) *registry.Registry {
	t.Helper()
	reg, err := registry.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reg.Close() })
	return reg
}

func testKeyFile(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "pending.authkey")
	if err := os.WriteFile(p, []byte(localAuthKeyText+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

// joinFields decodes the join argument of an install line.
func joinFields(t *testing.T, line string) (map[string]any, string) {
	t.Helper()
	fields := strings.Fields(line)
	if len(fields) == 0 {
		t.Fatal("empty install line")
	}
	raw, ok := strings.CutPrefix(strings.Trim(fields[len(fields)-1], "'"), "t7.")
	if !ok {
		t.Fatalf("no join argument in %q", line)
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		t.Fatalf("decode join arg: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m, string(b)
}

func messageOf(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Message
	}
	return ""
}

func TestBuildInstallLineLocalHasNoAuthKey(t *testing.T) {
	getDir := localGetDir(t)
	reg := testRegistry(t)
	for name, akFile := range map[string]string{
		"no key file":   filepath.Join(t.TempDir(), "absent.authkey"),
		"key file kept": testKeyFile(t),
	} {
		for _, osName := range []string{"linux", "windows"} {
			t.Run(name+"/"+osName, func(t *testing.T) {
				st := localRealm()
				st.FrontURL = "https://main-pc.example.ts.net"
				line, _, err := BuildInstallLine(InviteInput{OS: osName, GetDir: getDir, Realm: st, AuthKeyFile: akFile, TTL: time.Hour, Registry: reg})
				if err != nil {
					t.Fatalf("BuildInstallLine: %v", err)
				}
				m, raw := joinFields(t, line)
				if _, ok := m["authkey"]; ok {
					t.Errorf("join JSON has an authkey key: %s", raw)
				}
				if strings.Contains(raw, localAuthKeyText) {
					t.Errorf("join JSON holds the auth key: %s", raw)
				}
				for k, want := range map[string]string{"net": "local", "overlord_addr": st.Addr, "overlord_host": st.Host, "get_url": "http://192.168.77.5:4443/get", "os": osName} {
					if m[k] != want {
						t.Errorf("%s = %v, want %q", k, m[k], want)
					}
				}
				script := map[string]string{"linux": "curl -fsSL http://192.168.77.5:4443/get/install.sh ", "windows": "-Uri 'http://192.168.77.5:4443/get/install.ps1'"}[osName]
				if !strings.Contains(line, script) {
					t.Errorf("line = %q, want %q in it", line, script)
				}
			})
		}
	}
}

func TestBuildInstallLineLocalIPv6Address(t *testing.T) {
	st := localRealm()
	st.Addr = "fd00::5"
	line, _, err := BuildInstallLine(InviteInput{OS: "windows", GetDir: localGetDir(t), Realm: st, AuthKeyFile: testKeyFile(t), TTL: time.Hour, Registry: testRegistry(t)})
	if err != nil {
		t.Fatalf("BuildInstallLine: %v", err)
	}
	m, _ := joinFields(t, line)
	if m["get_url"] != "http://[fd00::5]:4443/get" || !strings.Contains(line, "http://[fd00::5]:4443/get/install.ps1") {
		t.Fatalf("get_url = %v, line = %q", m["get_url"], line)
	}
}

func TestBuildInstallLineLocalMissingFiles(t *testing.T) {
	reg := testRegistry(t)
	akFile := testKeyFile(t)
	for _, c := range []struct{ name, remove, os string }{
		{"no get dir", "", "linux"},
		{"no SHA256SUMS", "SHA256SUMS", "linux"},
		{"no install.sh", "install.sh", "linux"},
		{"no install.ps1", "install.ps1", "windows"},
	} {
		t.Run(c.name, func(t *testing.T) {
			getDir := localGetDir(t)
			if c.remove == "" {
				getDir = filepath.Join(getDir, "absent")
			} else if err := os.Remove(filepath.Join(getDir, c.remove)); err != nil {
				t.Fatal(err)
			}
			line, _, err := BuildInstallLine(InviteInput{OS: c.os, GetDir: getDir, Realm: localRealm(), AuthKeyFile: akFile, TTL: time.Hour, Registry: reg})
			if line != "" || messageOf(err) != localNoFilesMsg {
				t.Fatalf("line %q, err %v, want %q", line, err, localNoFilesMsg)
			}
		})
	}
}

func TestBuildInstallLineLocalLinuxNeedsMarker(t *testing.T) {
	reg := testRegistry(t)
	akFile := testKeyFile(t)
	for name, body := range map[string]string{
		"no marker":            "#!/bin/sh\necho ok\n",
		"marker inside a line": "#!/bin/sh\necho '" + localMarkerLine + "'\n",
		"another version":      "#!/bin/sh\n" + localMarkerLine + "0\n",
	} {
		t.Run(name, func(t *testing.T) {
			getDir := localGetDir(t)
			writeInstallSh(t, getDir, body)
			line, _, err := BuildInstallLine(InviteInput{OS: "linux", GetDir: getDir, Realm: localRealm(), AuthKeyFile: akFile, TTL: time.Hour, Registry: reg})
			if line != "" || messageOf(err) != localNoLinuxMsg {
				t.Fatalf("line %q, err %v, want %q", line, err, localNoLinuxMsg)
			}
		})
	}
	t.Run("windows needs no marker", func(t *testing.T) {
		getDir, _, _, _ := writeFakeGetDir(t)
		line, _, err := BuildInstallLine(InviteInput{OS: "windows", GetDir: getDir, Realm: localRealm(), AuthKeyFile: filepath.Join(t.TempDir(), "absent"), TTL: time.Hour, Registry: reg})
		if err != nil || line == "" {
			t.Fatalf("line %q, err %v", line, err)
		}
	})
}

func TestBuildInstallLineLocalNoAddress(t *testing.T) {
	st := localRealm()
	st.Addr = st.Host // the core falls back to the computer's name when it has no address
	line, _, err := BuildInstallLine(InviteInput{OS: "windows", GetDir: localGetDir(t), Realm: st, AuthKeyFile: testKeyFile(t), TTL: time.Hour, Registry: testRegistry(t)})
	if line != "" || messageOf(err) != localNoAddrMsg {
		t.Fatalf("line %q, err %v, want %q", line, err, localNoAddrMsg)
	}
}

// Guard: the join argument of a Tailscale group does not change.
func TestBuildInstallLineTailscaleKeys(t *testing.T) {
	getDir, _, _, _ := writeFakeGetDir(t)
	reg := testRegistry(t)
	akFile := testKeyFile(t)
	st := RealmStatus{Addr: "100.64.0.1", Host: "trellis-overlord-o", NodeKey: "nk-ov", RealmID: "realm-1", RealmPub: "pub-1", Epoch: 1}
	want := []string{"authkey", "epoch", "get_url", "invite", "os", "overlord_host", "overlord_node_key", "realm_id", "realm_pub", "sums_sha256", "v"}
	for _, osName := range []string{"linux", "windows"} {
		line, _, err := BuildInstallLine(InviteInput{OS: osName, GetDir: getDir, Realm: st, AuthKeyFile: akFile, TTL: time.Hour, Registry: reg})
		if err != nil {
			t.Fatalf("%s: %v", osName, err)
		}
		m, _ := joinFields(t, line)
		if got := slices.Sorted(maps.Keys(m)); !slices.Equal(got, want) {
			t.Fatalf("%s: join keys = %v, want %v", osName, got, want)
		}
	}
}

func TestDoctorLocalGroupHasNoFindings(t *testing.T) {
	old := peerAPICompiled
	peerAPICompiled = func() bool { return true }
	t.Cleanup(func() { peerAPICompiled = old })
	for _, role := range []realm.Role{realm.RoleOverlord, realm.RoleMinion} {
		found, err := (&Runtime{cfg: Config{Local: true, Role: role}}).Doctor(context.Background())
		if err != nil || len(found) != 0 {
			t.Errorf("%s: findings %+v, err %v, want none", role, found, err)
		}
	}
}
