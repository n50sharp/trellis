package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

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

// T181: Windows wording and paths (no sudo, ProgramData), goos injected.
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
