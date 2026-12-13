package fleetd

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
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
