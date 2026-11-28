package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"trellis.dev/core/internal/vault"
)

func TestRunVaultMigrateCLI(t *testing.T) {
	dir := t.TempDir()
	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := v.Put(vault.ScopeNode, "k", []byte("super-secret-value"), "admin"); err != nil {
		t.Fatal(err)
	}
	rawKey, err := os.ReadFile(filepath.Join(dir, vault.KeyFile))
	if err != nil {
		t.Fatal(err)
	}

	// Missing subcommand or missing --to returns 2.
	var out, errBuf bytes.Buffer
	if code := runVault(context.Background(), nil, &out, &errBuf); code != 2 {
		t.Fatalf("no args code = %d, want 2", code)
	}
	if code := runVault(context.Background(), []string{"migrate", "--state-dir", dir}, &out, &errBuf); code != 2 {
		t.Fatalf("missing --to code = %d, want 2", code)
	}
	if code := runVault(context.Background(), []string{"migrate", "--to", "bogus", "--state-dir", dir}, &out, &errBuf); code != 2 {
		t.Fatalf("bad --to code = %d, want 2", code)
	}

	// Valid migrate --to user --json succeeds and never prints the key.
	out.Reset()
	errBuf.Reset()
	if code := runVault(context.Background(), []string{"migrate", "--to", "user", "--state-dir", dir, "--json"}, &out, &errBuf); code != 0 {
		t.Fatalf("migrate --to user failed (%d): %s", code, errBuf.String())
	}
	if bytes.Contains(out.Bytes(), rawKey) || strings.Contains(out.String(), "super-secret-value") {
		t.Fatalf("output leaked key or secret: %s", out.String())
	}
	var res vault.MigrateResult
	if err := json.Unmarshal(out.Bytes(), &res); err != nil {
		t.Fatalf("decode JSON: %v (%s)", err, out.String())
	}
	if res.ToScope != vault.KeyScopeUser {
		t.Fatalf("ToScope = %q, want user", res.ToScope)
	}

	// Non-JSON output also succeeds.
	out.Reset()
	errBuf.Reset()
	if code := runVault(context.Background(), []string{"migrate", "--to", "machine", "--state-dir", dir}, &out, &errBuf); code != 0 {
		t.Fatalf("migrate --to machine failed (%d): %s", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "machine") {
		t.Fatalf("unexpected stdout: %q", out.String())
	}
}

// The vault subcommand is reachable from the real trellisd entry point (runContext), not only via runVault.
func TestRunContextDispatchesVault(t *testing.T) {
	dir := t.TempDir()
	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := v.Put(vault.ScopeNode, "k", []byte("x"), "admin"); err != nil {
		t.Fatal(err)
	}
	var out, errBuf bytes.Buffer
	if code := runContext(context.Background(), []string{"vault", "migrate", "--to", "user", "--state-dir", dir, "--json"}, &out, &errBuf); code != 0 {
		t.Fatalf("trellisd vault migrate via runContext = %d: %s", code, errBuf.String())
	}
	if !strings.Contains(usageText, "vault") {
		t.Fatal("usageText does not mention vault")
	}
}
