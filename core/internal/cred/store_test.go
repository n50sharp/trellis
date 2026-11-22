package cred

import (
	"crypto/ed25519"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func writeKey(t *testing.T, p string, k ed25519.PrivateKey) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(hex.EncodeToString(k.Seed())), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readKey(t *testing.T, state string) ed25519.PrivateKey {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(state, Dir, KeyFile))
	if err != nil {
		t.Fatal(err)
	}
	seed, err := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || len(seed) != ed25519.SeedSize {
		t.Fatalf("node.key is not one whole key: %q", b)
	}
	return ed25519.NewKeyFromSeed(seed)
}

func mode0600(t *testing.T, p string) {
	t.Helper()
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && fi.Mode().Perm() != 0o600 {
		t.Fatalf("%s mode %v, want 0600", p, fi.Mode().Perm())
	}
}

func TestSaveLoadCred(t *testing.T) {
	state := t.TempDir()
	if _, err := LoadCred(state); codeOf(err) != errs.E_NOT_FOUND {
		t.Fatalf("absent: %v", err)
	}
	k := key(t)
	c, _, err := Issue(k, fields(), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := SaveCred(state, c); err != nil {
		t.Fatal(err)
	}
	if err := SaveCred(state, c); err != nil { // overwrite is fine
		t.Fatal(err)
	}
	got, err := LoadCred(state)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyCred(got, k.Public().(ed25519.PublicKey), t0); err != nil {
		t.Fatal(err)
	}
	if Token(got) != Token(c) {
		t.Fatal("token differs after reload")
	}
	mode0600(t, filepath.Join(state, Dir, CredFile))
	if _, err := os.Stat(filepath.Join(state, Dir, CredFile+".tmp")); !os.IsNotExist(err) {
		t.Fatal("tmp file left behind")
	}
}

func TestKeySwapCommitRollback(t *testing.T) {
	state := t.TempDir()
	kp := filepath.Join(state, Dir, KeyFile)
	oldK, newK := key(t), key(t)
	writeKey(t, kp, oldK)
	if err := WriteKeyAtomic(state, newK); err != nil {
		t.Fatal(err)
	}
	if !readKey(t, state).Equal(newK) {
		t.Fatal("node.key is not the new key")
	}
	mode0600(t, kp)
	mode0600(t, kp+".old")
	if pending, err := RecoverKey(state); err != nil || !pending {
		t.Fatalf("pending %v %v", pending, err)
	}
	if err := WriteKeyAtomic(state, key(t)); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("second swap while pending: %v", err)
	}
	if err := RollbackKey(state); err != nil {
		t.Fatal(err)
	}
	if !readKey(t, state).Equal(oldK) {
		t.Fatal("rollback did not restore the old key")
	}
	if err := WriteKeyAtomic(state, newK); err != nil {
		t.Fatal(err)
	}
	if err := CommitKey(state); err != nil {
		t.Fatal(err)
	}
	if err := CommitKey(state); err != nil { // idempotent
		t.Fatal(err)
	}
	if pending, err := RecoverKey(state); err != nil || pending || !readKey(t, state).Equal(newK) {
		t.Fatalf("after commit: pending %v %v", pending, err)
	}
	// key.json follows the swap: the new key gets its own creation time.
	created, err := KeyCreated(state)
	if err != nil || time.Since(created) > time.Minute {
		t.Fatalf("created %v %v", created, err)
	}
	mode0600(t, filepath.Join(state, Dir, MetaFile))
	if err := RollbackKey(state); err != nil || !readKey(t, state).Equal(newK) {
		t.Fatalf("rollback after commit must keep the new key: %v", err)
	}
	if err := WriteKeyAtomic(state, nil); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("bad key: %v", err)
	}
	// Initial WriteKeyAtomic when node.key does not exist yet succeeds with no .old left behind.
	fresh := t.TempDir()
	if err := WriteKeyAtomic(fresh, oldK); err != nil {
		t.Fatal(err)
	}
	if pending, err := RecoverKey(fresh); err != nil || pending || !readKey(t, fresh).Equal(oldK) {
		t.Fatalf("fresh WriteKeyAtomic: pending=%v err=%v", pending, err)
	}
	mode0600(t, filepath.Join(fresh, Dir, KeyFile))
}

func TestKeySwapCrashRecovers(t *testing.T) {
	oldK, newK := key(t), key(t)
	for name, files := range map[string][]string{
		"before swap":  {KeyFile, KeyFile + ".new"},              // crash after writing node.key.new
		"mid swap":     {KeyFile + ".old", KeyFile + ".new"},     // crash between the two renames
		"half written": {KeyFile, KeyFile + ".new:short"},        // torn node.key.new
		"new only":     {KeyFile + ".new:new"},                   // first key landed only as .new
		"pending":      {KeyFile + ":new", KeyFile + ".old:old"}, // swapped, not committed
	} {
		state := t.TempDir()
		dir := filepath.Join(state, Dir)
		want := oldK
		for _, f := range files {
			name, which, _ := strings.Cut(f, ":")
			k := oldK
			if which == "new" || (which == "" && strings.HasSuffix(name, ".new")) {
				k = newK
			}
			writeKey(t, filepath.Join(dir, name), k)
			if which == "short" {
				if err := os.WriteFile(filepath.Join(dir, name), []byte("ab"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
		}
		if name == "new only" || name == "pending" {
			want = newK
		}
		pending, err := RecoverKey(state)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if got := readKey(t, state); !got.Equal(want) {
			t.Fatalf("%s: recovered to the wrong key", name)
		}
		if _, err := os.Stat(filepath.Join(dir, KeyFile+".new")); !os.IsNotExist(err) {
			t.Fatalf("%s: node.key.new left behind", name)
		}
		if pending != (name == "pending") {
			t.Fatalf("%s: pending %v", name, pending)
		}
		// After recovery a fresh swap works (or reports the pending one).
		err = WriteKeyAtomic(state, key(t))
		if (name == "pending") != (codeOf(err) == errs.E_CONFLICT) || (name != "pending" && err != nil) {
			t.Fatalf("%s: swap after recovery: %v", name, err)
		}
	}
}
