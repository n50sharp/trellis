package vault

import (
	"bytes"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"trellis.dev/core/internal/errs"
)

// withFakeDPAPI installs an in-memory DPAPI-like wrapper for Linux/CI tests that encodes the
// scope ("user" or "machine") into the wrapped blob, restoring the real hooks on t.Cleanup.
func withFakeDPAPI(t *testing.T, defScope KeyScope) {
	t.Helper()
	origProtect := protectKeyFn
	origUnprotect := unprotectKeyFn
	origDefault := defaultScopeFn

	const prefix = "FAKE-DPAPI:"
	defaultScopeFn = func() KeyScope { return defScope }
	protectKeyFn = func(key []byte, scope KeyScope) ([]byte, error) {
		if scope != KeyScopeUser && scope != KeyScopeMachine {
			return nil, errors.New("fake dpapi: invalid scope")
		}
		// Include scope tag + hex(key) so machine and user blobs are distinct and inspectable.
		return []byte(prefix + string(scope) + ":" + hex.EncodeToString(key)), nil
	}
	unprotectKeyFn = func(blob []byte) ([]byte, KeyScope, error) {
		s := string(blob)
		if !strings.HasPrefix(s, prefix) {
			return nil, "", errors.New("fake dpapi: bad header")
		}
		rest := strings.TrimPrefix(s, prefix)
		scopeStr, hexKey, ok := strings.Cut(rest, ":")
		if !ok {
			return nil, "", errors.New("fake dpapi: malformed")
		}
		key, err := hex.DecodeString(hexKey)
		if err != nil {
			return nil, "", err
		}
		return key, KeyScope(scopeStr), nil
	}

	t.Cleanup(func() {
		protectKeyFn = origProtect
		unprotectKeyFn = origUnprotect
		defaultScopeFn = origDefault
	})
}

func TestUserScopeWrapUnwrapWithFakeDPAPI(t *testing.T) {
	withFakeDPAPI(t, KeyScopeUser)

	dir := filepath.Join(t.TempDir(), "vault-user")
	v := openT(t, dir)
	if err := v.Put(ScopeNode, "api_key", secretVal, "admin"); err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile(filepath.Join(dir, KeyFile))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(raw, []byte("FAKE-DPAPI:user:")) {
		t.Fatalf("vault.key = %q, want FAKE-DPAPI:user: prefix", raw)
	}

	v2 := openT(t, dir)
	got, err := v2.Use(ScopeNode, "api_key", "aux", "test", "")
	if err != nil || !bytes.Equal(got, secretVal) {
		t.Fatalf("Use after reopen = %q, %v; want %q", got, err, secretVal)
	}
}

func TestMigrateBothWaysAndIdempotent(t *testing.T) {
	withFakeDPAPI(t, KeyScopeMachine)

	dir := filepath.Join(t.TempDir(), "vault-mig")
	v := openT(t, dir)
	if err := v.Put(ScopeNode, "openai", secretVal, "admin"); err != nil {
		t.Fatal(err)
	}

	machineBlob, err := os.ReadFile(filepath.Join(dir, KeyFile))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(machineBlob, []byte("FAKE-DPAPI:machine:")) {
		t.Fatalf("initial key = %q, want machine scope", machineBlob)
	}

	// 1. Migrate machine -> user.
	res, err := Migrate(dir, KeyScopeUser)
	if err != nil {
		t.Fatalf("Migrate(user): %v", err)
	}
	if !res.Changed || res.FromScope != KeyScopeMachine || res.ToScope != KeyScopeUser {
		t.Fatalf("Migrate(user) = %+v", res)
	}
	bakPath := filepath.Join(dir, KeyFile+".bak")
	if res.BackupPath != bakPath {
		t.Fatalf("BackupPath = %q, want %q", res.BackupPath, bakPath)
	}
	bakBlob, err := os.ReadFile(bakPath)
	if err != nil {
		t.Fatalf("read backup: %v", err)
	}
	if !bytes.Equal(bakBlob, machineBlob) {
		t.Fatalf("backup mismatch: got %q, want %q", bakBlob, machineBlob)
	}
	userBlob, err := os.ReadFile(filepath.Join(dir, KeyFile))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(userBlob, []byte("FAKE-DPAPI:user:")) {
		t.Fatalf("migrated key = %q, want user scope", userBlob)
	}

	// Vault still decrypts existing secrets after migration.
	got, err := openT(t, dir).Use(ScopeNode, "openai", "aux", "test", "")
	if err != nil || !bytes.Equal(got, secretVal) {
		t.Fatalf("Use after migrate(user) = %q, %v", got, err)
	}

	// 2. Re-run migrate --to user: must be idempotent and keep the original backup intact.
	res2, err := Migrate(dir, KeyScopeUser)
	if err != nil {
		t.Fatalf("Migrate(user) repeat: %v", err)
	}
	if res2.Changed || res2.ToScope != KeyScopeUser {
		t.Fatalf("repeat Migrate(user) = %+v, want Changed=false", res2)
	}
	bakBlob2, _ := os.ReadFile(bakPath)
	if !bytes.Equal(bakBlob2, machineBlob) {
		t.Fatal("idempotent re-run overwrote vault.key.bak")
	}

	// 3. Migrate back: user -> machine.
	res3, err := Migrate(dir, KeyScopeMachine)
	if err != nil {
		t.Fatalf("Migrate(machine): %v", err)
	}
	if !res3.Changed || res3.FromScope != KeyScopeUser || res3.ToScope != KeyScopeMachine {
		t.Fatalf("Migrate(machine) = %+v", res3)
	}
	bakBlob3, _ := os.ReadFile(bakPath)
	if !bytes.Equal(bakBlob3, userBlob) {
		t.Fatalf("backup after reverse migrate = %q, want %q", bakBlob3, userBlob)
	}
	got, err = openT(t, dir).Use(ScopeNode, "openai", "aux", "test", "")
	if err != nil || !bytes.Equal(got, secretVal) {
		t.Fatalf("Use after migrate(machine) = %q, %v", got, err)
	}

	// 4. Re-run migrate --to machine: idempotent.
	res4, err := Migrate(dir, KeyScopeMachine)
	if err != nil {
		t.Fatalf("Migrate(machine) repeat: %v", err)
	}
	if res4.Changed || res4.ToScope != KeyScopeMachine {
		t.Fatalf("repeat Migrate(machine) = %+v, want Changed=false", res4)
	}
}

func TestMigrateUnixPermsAndErrors(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix permissions test")
	}
	dir := filepath.Join(t.TempDir(), "core")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Missing key file returns E_NOT_FOUND.
	if _, err := Migrate(dir, KeyScopeUser); errCode(err) != errs.E_NOT_FOUND {
		t.Fatalf("Migrate missing key: %v, want E_NOT_FOUND", err)
	}
	// Create vault, then migrate: dir must be tightened to 0700.
	v := openT(t, dir)
	if err := v.Put(ScopeNode, "k", []byte("val"), "admin"); err != nil {
		t.Fatal(err)
	}
	if _, err := Migrate(dir, KeyScopeUser); err != nil {
		t.Fatalf("Migrate(user) on unix: %v", err)
	}
	fi, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o700 {
		t.Fatalf("dir mode = %04o, want 0700", fi.Mode().Perm())
	}
	if _, err := Migrate(dir, KeyScope("invalid")); errCode(err) != errs.E_BAD_REQUEST {
		t.Fatalf("invalid scope: %v, want E_BAD_REQUEST", err)
	}
}

func TestMigrateUnixRealKeyAndBackup(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix key format test")
	}
	dir := filepath.Join(t.TempDir(), "core")
	v := openT(t, dir)
	if err := v.Put(ScopeNode, "k", secretVal, "admin"); err != nil {
		t.Fatal(err)
	}

	// Simulate a legacy raw 32-byte vault.key by unwrapping the current key.
	curBlob, err := os.ReadFile(filepath.Join(dir, KeyFile))
	if err != nil {
		t.Fatal(err)
	}
	unwrapped, curScope, err := platformUnprotectKey(curBlob)
	if err != nil || len(unwrapped) != keySize {
		t.Fatalf("platformUnprotectKey: %v (len=%d)", err, len(unwrapped))
	}
	if curScope == "" {
		t.Fatal("fresh unix key should record a scope")
	}
	if err := writeAtomic(filepath.Join(dir, KeyFile), unwrapped); err != nil {
		t.Fatal(err)
	}

	// Migrate legacy raw key -> user: must change, write vault.key.bak with raw bytes, and remain readable.
	res, err := Migrate(dir, KeyScopeUser)
	if err != nil {
		t.Fatalf("Migrate(user) from legacy: %v", err)
	}
	if !res.Changed || res.FromScope != "" || res.ToScope != KeyScopeUser {
		t.Fatalf("Migrate(user) = %+v", res)
	}
	bak, err := os.ReadFile(filepath.Join(dir, KeyFile+".bak"))
	if err != nil || !bytes.Equal(bak, unwrapped) {
		t.Fatalf("backup mismatch: err=%v len=%d", err, len(bak))
	}
	got, err := openT(t, dir).Use(ScopeNode, "k", "aux", "t", "")
	if err != nil || !bytes.Equal(got, secretVal) {
		t.Fatalf("Use after legacy migrate: %q, %v", got, err)
	}

	// Re-run migrate --to user: idempotent, keeps backup intact.
	res2, err := Migrate(dir, KeyScopeUser)
	if err != nil {
		t.Fatalf("Migrate(user) repeat: %v", err)
	}
	if res2.Changed {
		t.Fatalf("repeat Migrate(user) Changed=true, want false")
	}

	// Migrate user -> machine on real Linux: changes, writes vault.key.bak, and still decrypts.
	userBlob, err := os.ReadFile(filepath.Join(dir, KeyFile))
	if err != nil {
		t.Fatal(err)
	}
	res3, err := Migrate(dir, KeyScopeMachine)
	if err != nil {
		t.Fatalf("Migrate(machine): %v", err)
	}
	if !res3.Changed || res3.FromScope != KeyScopeUser || res3.ToScope != KeyScopeMachine {
		t.Fatalf("Migrate(machine) = %+v", res3)
	}
	bak3, err := os.ReadFile(filepath.Join(dir, KeyFile+".bak"))
	if err != nil || !bytes.Equal(bak3, userBlob) {
		t.Fatalf("backup after machine migrate: err=%v", err)
	}
	got, err = openT(t, dir).Use(ScopeNode, "k", "aux", "t", "")
	if err != nil || !bytes.Equal(got, secretVal) {
		t.Fatalf("Use after machine migrate: %q, %v", got, err)
	}
}
