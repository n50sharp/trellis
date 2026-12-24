package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
)

func TestSetupCommand(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return false }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	var out, errBuf bytes.Buffer
	if code := run([]string{"setup"}, &out, &errBuf); code != 1 || !strings.Contains(errBuf.String(), "admin") {
		t.Fatalf("non-admin setup: code=%d stderr=%q", code, errBuf.String())
	}

	currentIsAdmin = func() bool { return true }
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "core.toml")

	// Not overlord yet -> tells the one command to run.
	out.Reset()
	errBuf.Reset()
	if code := run([]string{"setup", "--state-dir", dir, "--core-config", cfgPath}, &out, &errBuf); code != 1 || !strings.Contains(errBuf.String(), "trellisd role set overlord") {
		t.Fatalf("unset role setup: code=%d stderr=%q", code, errBuf.String())
	}

	// Set role to minion -> still refuses and tells the one command.
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	if err := realm.SetRole(t.Context(), dir, realm.RoleMinion, "admin", "test", false, w); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	errBuf.Reset()
	if code := run([]string{"setup", "--state-dir", dir, "--core-config", cfgPath}, &out, &errBuf); code != 1 || !strings.Contains(errBuf.String(), "trellisd role set overlord") {
		t.Fatalf("minion role setup: code=%d stderr=%q", code, errBuf.String())
	}

	// Set role to overlord -> mints one-time claim token and prints URL.
	if err := realm.SetRole(t.Context(), dir, realm.RoleOverlord, "admin", "test", true, w); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	if err := os.WriteFile(cfgPath, []byte("[fleet]\nenabled = true\nhostname = \"box1\"\nowner_login = \"cheng@example.com\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	out.Reset()
	errBuf.Reset()
	if code := run([]string{"setup", "--state-dir", dir, "--core-config", cfgPath}, &out, &errBuf); code != 0 {
		t.Fatalf("overlord setup: code=%d stderr=%q", code, errBuf.String())
	}
	link := strings.TrimSpace(out.String())
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "http" || u.Host != "trellis-overlord-box1:4443" || u.Path != "/setup/claim" {
		t.Fatalf("unexpected setup link %q (err=%v)", link, err)
	}
	tok := u.Query().Get("t")
	if len(tok) < 32 {
		t.Fatalf("short token %q", tok)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "setup-claim"))
	if err != nil {
		t.Fatalf("read setup-claim: %v", err)
	}
	var claim struct {
		TokenHash string `json:"token_hash"`
		ExpiresAt string `json:"expires_at"`
	}
	if err := json.Unmarshal(raw, &claim); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(tok))
	if claim.TokenHash != hex.EncodeToString(sum[:]) {
		t.Fatalf("token hash mismatch: got %q", claim.TokenHash)
	}
	if exp, err := time.Parse(time.RFC3339Nano, claim.ExpiresAt); err != nil || time.Until(exp) < 14*time.Minute || time.Until(exp) > 16*time.Minute {
		t.Fatalf("bad expires_at %q: %v", claim.ExpiresAt, err)
	}

	// --status prints owner login, authkey present, get dir ok.
	out.Reset()
	errBuf.Reset()
	if code := run([]string{"setup", "--status", "--state-dir", dir, "--core-config", cfgPath}, &out, &errBuf); code != 0 {
		t.Fatalf("setup --status (missing authkey/get): code=%d stderr=%q", code, errBuf.String())
	}
	s := out.String()
	if !strings.Contains(s, "cheng@example.com") || !strings.Contains(s, "authkey_present: false") || !strings.Contains(s, "get_dir_ok: false") {
		t.Fatalf("unexpected --status output:\n%s", s)
	}

	getDir, _, _, _ := writeTestGetDir(t)
	if err := os.WriteFile(filepath.Join(dir, "pending.authkey"), []byte("tskey-auth-ok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cfgPath, []byte("[fleet]\nenabled = true\nhostname = \"box1\"\nowner_login = \"cheng@example.com\"\nget_dir = \""+filepath.ToSlash(getDir)+"\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	errBuf.Reset()
	if code := run([]string{"setup", "--status", "--state-dir", dir, "--core-config", cfgPath}, &out, &errBuf); code != 0 {
		t.Fatalf("setup --status (ready): code=%d stderr=%q", code, errBuf.String())
	}
	s = out.String()
	if !strings.Contains(s, "cheng@example.com") || !strings.Contains(s, "authkey_present: true") || !strings.Contains(s, "get_dir_ok: true") {
		t.Fatalf("unexpected ready --status output:\n%s", s)
	}
}

// Windows wording and paths (no sudo, ProgramData), goos injected.
func TestSetupWindowsWording(t *testing.T) {
	if h := setupHint("windows"); !strings.Contains(h, "Administrator") || strings.Contains(h, "sudo") {
		t.Fatalf("windows hint %q", h)
	}
	if h := setupHint("linux"); strings.Contains(h, "Administrator") {
		t.Fatalf("linux hint %q", h)
	}
	if d := setupDataDir("windows"); d != `C:\ProgramData\Trellis` {
		t.Fatalf("windows data dir %q", d)
	}
	if d := setupDataDir("linux"); d != "" {
		t.Fatalf("linux data dir %q", d)
	}
}

type setupFakeFleet struct {
	api.Fleet
	status fleetd.RealmStatus
}

func (f setupFakeFleet) RealmStatus() fleetd.RealmStatus { return f.status }

func serveSetupLocalCore(t *testing.T, status fleetd.RealmStatus) string {
	t.Helper()
	w := fleetLedger(t, t.TempDir())
	srv := &api.Server{
		Ledger:    w,
		Principal: func(api.Peer) (string, error) { return "admin", nil },
		Fleet:     setupFakeFleet{status: status},
	}
	_, ep := testCtlEndpoint(t)
	ln, err := api.Listen(ep)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	t.Cleanup(func() { cancel(); _ = ln.Close(); <-done })
	return ep
}

func setupOverlordDir(t *testing.T, cfgBody string) (dir, cfgPath string) {
	t.Helper()
	dir = t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	if err := realm.SetRole(t.Context(), dir, realm.RoleOverlord, "admin", "test", true, w); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	cfgPath = filepath.Join(dir, "core.toml")
	if err := os.WriteFile(cfgPath, []byte(cfgBody), 0o600); err != nil {
		t.Fatal(err)
	}
	return dir, cfgPath
}

func verifySetupClaimHash(t *testing.T, dir, tok string) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, "setup-claim"))
	if err != nil {
		t.Fatalf("read setup-claim: %v", err)
	}
	var claim struct {
		TokenHash string `json:"token_hash"`
	}
	if err := json.Unmarshal(raw, &claim); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(tok))
	if claim.TokenHash != hex.EncodeToString(sum[:]) {
		t.Fatalf("setup-claim token_hash = %q, want sha256 of %q", claim.TokenHash, tok)
	}
}

func extractLocalClaimToken(t *testing.T, stdout, hostOrLocal string) string {
	t.Helper()
	prefix := "    https://" + hostOrLocal + ":4443/setup/claim?t="
	_, rest, ok := strings.Cut(stdout, prefix)
	if !ok {
		t.Fatalf("missing setup link prefix %q in stdout:\n%s", prefix, stdout)
	}
	tok, _, ok := strings.Cut(rest, "\n")
	if !ok || tok == "" {
		t.Fatalf("missing token after %q in stdout:\n%s", prefix, stdout)
	}
	return tok
}

func assertNoTailscaleWords(t *testing.T, stdout, stderr string) {
	t.Helper()
	lower := strings.ToLower(stdout + "\n" + stderr)
	if strings.Contains(lower, "tailscale") || strings.Contains(lower, "tailnet") {
		t.Fatalf("unexpected tailscale/tailnet mention in stdout=%q stderr=%q", stdout, stderr)
	}
}

func TestSetupTailscaleGuards(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	dir, cfgPath := setupOverlordDir(t, "[fleet]\nenabled = true\nhostname = \"box1\"\nowner_login = \"cheng@example.com\"\n")
	_, none := testCtlEndpoint(t)

	var out, errBuf bytes.Buffer
	args := append([]string{"setup", "--state-dir", dir, "--core-config", cfgPath}, testAdminArgs(none)...)
	if code := run(args, &out, &errBuf); code != 0 || errBuf.String() != "" {
		t.Fatalf("setup: code=%d stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	got := out.String()
	const prefix = "http://trellis-overlord-box1:4443/setup/claim?t="
	if strings.Count(got, "\n") != 1 || !strings.HasPrefix(got, prefix) || !strings.HasSuffix(got, "\n") {
		t.Fatalf("setup stdout = %q, want single line %q<tok>\\n", got, prefix)
	}
	tok := strings.TrimSuffix(strings.TrimPrefix(got, prefix), "\n")
	if got != prefix+tok+"\n" || len(tok) < 32 {
		t.Fatalf("setup stdout = %q, tok = %q", got, tok)
	}
	verifySetupClaimHash(t, dir, tok)

	out.Reset()
	errBuf.Reset()
	statusArgs := append([]string{"setup", "--status", "--state-dir", dir, "--core-config", cfgPath}, testAdminArgs(none)...)
	if code := run(statusArgs, &out, &errBuf); code != 0 || errBuf.String() != "" {
		t.Fatalf("setup --status: code=%d stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	wantStatus := "owner_login: cheng@example.com\nauthkey_present: false\nget_dir_ok: false\noverlord_host: trellis-overlord-box1\n"
	if runtime.GOOS == "windows" {
		wantStatus += "data_dir: C:\\ProgramData\\Trellis\n"
	}
	if out.String() != wantStatus {
		t.Fatalf("setup --status stdout = %q, want %q", out.String(), wantStatus)
	}
}

func TestSetupLocalGroup(t *testing.T) {
	origAdmin := currentIsAdmin
	currentIsAdmin = func() bool { return true }
	t.Cleanup(func() { currentIsAdmin = origAdmin })

	getDir, _, _, _ := writeTestGetDir(t)
	localCfgBody := "[fleet]\nenabled = true\nnetwork = \"local\"\nlocal_subnets = [\"192.168.1.0/24\"]\nowner_login = \"owner\"\nget_dir = \"" + filepath.ToSlash(getDir) + "\"\n"
	baseStatus := fleetd.RealmStatus{
		Network:         "local",
		Host:            "ngom-pc",
		LocalName:       "ngom-pc.local",
		Addr:            "192.168.1.20",
		PageFingerprint: "7C1A 93B0 22F4 D0A1 5E6B 0C39 81AA 4F7D 19C2 6B08 E3D5 A410 77BE 9F02 44D1 0FE2",
		NodeKey:         "lan:ov",
		RealmID:         "realm-1",
		RealmPub:        "pub-1",
		Epoch:           1,
	}
	wantWithLocalName := func(tok string) string {
		return "\n  Open this link in a browser on THIS machine to become the owner.\n" +
			"  It works once and for 15 minutes.\n\n" +
			"    https://ngom-pc.local:4443/setup/claim?t=" + tok + "\n\n" +
			"  Kheira's address for your other devices:\n\n" +
			"    https://ngom-pc.local:4443\n" +
			"    if a device does not find that name: https://192.168.1.20:4443\n\n" +
			"  Other devices show a warning until they trust Kheira's certificate.\n" +
			"  Before you continue there, compare the fingerprint the browser shows\n" +
			"  with this one (it is also under Team > Your devices > Add a device):\n\n" +
			"    7C1A 93B0 22F4 D0A1 5E6B 0C39 81AA 4F7D\n" +
			"    19C2 6B08 E3D5 A410 77BE 9F02 44D1 0FE2\n\n" +
			"  A new owner link at any time (as Administrator, on this machine):\n" +
			"    trellisd setup\n"
	}

	t.Run("with local_name", func(t *testing.T) {
		ep := serveSetupLocalCore(t, baseStatus)
		dir, cfgPath := setupOverlordDir(t, localCfgBody)
		var out, errBuf bytes.Buffer
		args := append([]string{"setup", "--state-dir", dir, "--core-config", cfgPath}, testAdminArgs(ep)...)
		if code := run(args, &out, &errBuf); code != 0 || errBuf.String() != "" {
			t.Fatalf("code=%d stdout=%q stderr=%q", code, out.String(), errBuf.String())
		}
		tok := extractLocalClaimToken(t, out.String(), "ngom-pc.local")
		verifySetupClaimHash(t, dir, tok)
		if want := wantWithLocalName(tok); out.String() != want {
			t.Fatalf("stdout mismatch:\ngot:\n%q\nwant:\n%q", out.String(), want)
		}
		assertNoTailscaleWords(t, out.String(), errBuf.String())
	})

	t.Run("without local_name", func(t *testing.T) {
		st := baseStatus
		st.LocalName = ""
		ep := serveSetupLocalCore(t, st)
		dir, cfgPath := setupOverlordDir(t, localCfgBody)
		var out, errBuf bytes.Buffer
		args := append([]string{"setup", "--state-dir", dir, "--core-config", cfgPath}, testAdminArgs(ep)...)
		if code := run(args, &out, &errBuf); code != 0 || errBuf.String() != "" {
			t.Fatalf("code=%d stdout=%q stderr=%q", code, out.String(), errBuf.String())
		}
		tok := extractLocalClaimToken(t, out.String(), "ngom-pc")
		verifySetupClaimHash(t, dir, tok)
		want := "\n  Open this link in a browser on THIS machine to become the owner.\n" +
			"  It works once and for 15 minutes.\n\n" +
			"    https://ngom-pc:4443/setup/claim?t=" + tok + "\n\n" +
			"  Kheira's address for your other devices:\n\n" +
			"    https://192.168.1.20:4443\n" +
			"    (this machine does not announce its name on the network. If its\n" +
			"     address changes, your devices sign in again with a new code.\n" +
			"     Reserve the address in your router.)\n\n" +
			"  Other devices show a warning until they trust Kheira's certificate.\n" +
			"  Before you continue there, compare the fingerprint the browser shows\n" +
			"  with this one (it is also under Team > Your devices > Add a device):\n\n" +
			"    7C1A 93B0 22F4 D0A1 5E6B 0C39 81AA 4F7D\n" +
			"    19C2 6B08 E3D5 A410 77BE 9F02 44D1 0FE2\n\n" +
			"  A new owner link at any time (as Administrator, on this machine):\n" +
			"    trellisd setup\n"
		if out.String() != want {
			t.Fatalf("stdout mismatch:\ngot:\n%q\nwant:\n%q", out.String(), want)
		}
		assertNoTailscaleWords(t, out.String(), errBuf.String())
	})

	t.Run("core not running", func(t *testing.T) {
		_, none := testCtlEndpoint(t)
		dir, cfgPath := setupOverlordDir(t, localCfgBody)
		var out, errBuf bytes.Buffer
		args := append([]string{"setup", "--state-dir", dir, "--core-config", cfgPath}, testAdminArgs(none)...)
		code := run(args, &out, &errBuf)
		wantErr := "Kheira is not running on this machine. Start it or restart the computer,\nthen run trellisd setup again.\n"
		if code != 1 || out.String() != "" || errBuf.String() != wantErr {
			t.Fatalf("code=%d stdout=%q stderr=%q, want code=1 stdout=\"\" stderr=%q", code, out.String(), errBuf.String(), wantErr)
		}
	})

	t.Run("sign-out-all", func(t *testing.T) {
		ep := serveSetupLocalCore(t, baseStatus)
		dir, cfgPath := setupOverlordDir(t, localCfgBody)
		wantDevices := []byte(`[{"id":"d1","name":"Windows · Edge"}]`)
		devicesPath := filepath.Join(dir, "owner-devices.json")
		if err := os.WriteFile(devicesPath, wantDevices, 0o600); err != nil {
			t.Fatal(err)
		}

		var out, errBuf bytes.Buffer
		args := append([]string{"setup", "--sign-out-all", "--state-dir", dir, "--core-config", cfgPath}, testAdminArgs(ep)...)
		if code := run(args, &out, &errBuf); code != 0 || errBuf.String() != "" {
			t.Fatalf("code=%d stdout=%q stderr=%q", code, out.String(), errBuf.String())
		}
		const head = "Every device is signed out now.\n"
		if !strings.HasPrefix(out.String(), head) {
			t.Fatalf("stdout missing sign-out header:\n%q", out.String())
		}
		rest := strings.TrimPrefix(out.String(), head)
		tok := extractLocalClaimToken(t, rest, "ngom-pc.local")
		verifySetupClaimHash(t, dir, tok)
		if want := wantWithLocalName(tok); rest != want {
			t.Fatalf("setup block after sign-out mismatch:\ngot:\n%q\nwant:\n%q", rest, want)
		}
		rawSignOut, err := os.ReadFile(filepath.Join(dir, "owner-signout-all"))
		if err != nil {
			t.Fatalf("read owner-signout-all: %v", err)
		}
		if _, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(string(rawSignOut))); err != nil {
			t.Fatalf("owner-signout-all = %q: %v", rawSignOut, err)
		}
		gotDevices, err := os.ReadFile(devicesPath)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(gotDevices, wantDevices) {
			t.Fatalf("owner-devices.json changed: got %q, want %q", gotDevices, wantDevices)
		}

		tsDir, tsCfg := setupOverlordDir(t, "[fleet]\nenabled = true\nhostname = \"box1\"\nowner_login = \"cheng@example.com\"\n")
		_, none := testCtlEndpoint(t)
		out.Reset()
		errBuf.Reset()
		tsArgs := append([]string{"setup", "--sign-out-all", "--state-dir", tsDir, "--core-config", tsCfg}, testAdminArgs(none)...)
		if code := run(tsArgs, &out, &errBuf); code != 2 || out.String() != "" || strings.Count(errBuf.String(), "\n") != 1 || strings.TrimSpace(errBuf.String()) == "" {
			t.Fatalf("tailscale --sign-out-all: code=%d stdout=%q stderr=%q, want code=2 stdout=\"\" and one plain line on stderr", code, out.String(), errBuf.String())
		}
	})

	t.Run("status", func(t *testing.T) {
		ep := serveSetupLocalCore(t, baseStatus)
		dir, cfgPath := setupOverlordDir(t, localCfgBody)
		var out, errBuf bytes.Buffer
		args := append([]string{"setup", "--status", "--state-dir", dir, "--core-config", cfgPath}, testAdminArgs(ep)...)
		if code := run(args, &out, &errBuf); code != 0 || errBuf.String() != "" {
			t.Fatalf("code=%d stdout=%q stderr=%q", code, out.String(), errBuf.String())
		}
		want := "owner_login: owner\nget_dir_ok: true\nnetwork: local\naddress: 192.168.1.20\nname: ngom-pc\n"
		if out.String() != want {
			t.Fatalf("status stdout = %q, want %q", out.String(), want)
		}
		if strings.Contains(out.String(), "authkey_present") {
			t.Fatalf("status stdout unexpectedly contains authkey_present: %q", out.String())
		}
		assertNoTailscaleWords(t, out.String(), errBuf.String())
	})
}
