package broker

import (
	"crypto/ed25519"
	"crypto/rand"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func testGrant(now time.Time) Grant {
	return Grant{GrantID: "g1", RequestID: "r1", ActionDigest: "sha256:aa", NodeID: "n-test",
		Expires: now.Add(5 * time.Minute).UTC().Format(time.RFC3339Nano), SingleUse: true, Approver: "admin"}
}

func TestNodeKeyCreatedOnceOwnerOnly(t *testing.T) {
	dir := t.TempDir()
	s1, err := LoadOrCreateNodeKey(dir)
	if err != nil {
		t.Fatal(err)
	}
	s2, err := LoadOrCreateNodeKey(dir)
	if err != nil {
		t.Fatal(err)
	}
	if s1.KeyID != s2.KeyID || !s1.Public().Equal(s2.Public()) {
		t.Fatal("key changed on reopen")
	}
	fi, err := os.Stat(filepath.Join(dir, ApprovalKeyFile))
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && fi.Mode().Perm() != 0o600 {
		t.Fatalf("key mode %v, want 0600", fi.Mode().Perm())
	}
	if err := os.WriteFile(filepath.Join(dir, ApprovalKeyFile), []byte("zz"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadOrCreateNodeKey(dir); err == nil {
		t.Fatal("corrupt key accepted")
	}
}

func TestGrantVerify(t *testing.T) {
	now := time.Now()
	s, err := LoadOrCreateNodeKey(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	trust := NewTrustStore(s)
	g, err := s.Sign(testGrant(now))
	if err != nil {
		t.Fatal(err)
	}
	if err := trust.Verify(g, "n-test", "sha256:aa", now); err != nil {
		t.Fatalf("valid grant: %v", err)
	}
	if err := trust.Verify(g, "n-test", "sha256:aa", now.Add(6*time.Minute)); codeOf(err) != errs.E_EXPIRED {
		t.Fatalf("expired: %v", err)
	}
	alt := g
	alt.ActionDigest = "sha256:ab"
	if err := trust.Verify(alt, "n-test", "sha256:ab", now); codeOf(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("altered digest: %v", err)
	}
	alt = g
	alt.Expires = now.Add(time.Hour).UTC().Format(time.RFC3339Nano)
	if err := trust.Verify(alt, "n-test", "sha256:aa", now); codeOf(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("altered expiry: %v", err)
	}
	if err := trust.Verify(g, "n-test", "sha256:other", now); codeOf(err) != errs.E_FORBIDDEN {
		t.Fatalf("other action: %v", err)
	}
	if err := trust.Verify(g, "n-other", "sha256:aa", now); codeOf(err) != errs.E_FORBIDDEN {
		t.Fatalf("other node: %v", err)
	}
	// Wrong key: signed by a key not in the trust store, and a forged key id.
	_, priv, _ := ed25519.GenerateKey(rand.Reader)
	rogue := &Signer{KeyID: "node:rogue", key: priv}
	rg, _ := rogue.Sign(testGrant(now))
	if err := trust.Verify(rg, "n-test", "sha256:aa", now); codeOf(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("wrong key: %v", err)
	}
	forged := &Signer{KeyID: s.KeyID, key: priv}
	fg, _ := forged.Sign(testGrant(now))
	if err := trust.Verify(fg, "n-test", "sha256:aa", now); codeOf(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("forged key id: %v", err)
	}
	// A second approver key in the trust store verifies.
	trust.Add(rogue.KeyID, rogue.Public())
	if err := trust.Verify(rg, "n-test", "sha256:aa", now); err != nil {
		t.Fatalf("added key: %v", err)
	}
}

func TestUsedGrantsReplayAfterRestart(t *testing.T) {
	now := time.Now()
	path := filepath.Join(t.TempDir(), "used_grants.json")
	u, err := OpenUsedGrants(path)
	if err != nil {
		t.Fatal(err)
	}
	g := testGrant(now)
	if err := u.Consume(g, now); err != nil {
		t.Fatal(err)
	}
	if err := u.Consume(g, now); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("replay: %v", err)
	}
	u2, err := OpenUsedGrants(path)
	if err != nil {
		t.Fatal(err)
	}
	if !u2.Used("g1") {
		t.Fatal("used grant lost on reopen")
	}
	if err := u2.Consume(g, now); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("replay after restart: %v", err)
	}
	// Entries long past expiry are pruned on the next write.
	g2 := testGrant(now)
	g2.GrantID = "g2"
	if err := u2.Consume(g2, now.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if u2.Used("g1") {
		t.Fatal("expired entry not pruned")
	}
}
