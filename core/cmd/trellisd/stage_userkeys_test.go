package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// R33: with no system owner-keys.json, serve's key read falls back to the user layout path the installer wrote.
func TestStageOwnerKeysFallsBackToUserLayout(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("linux layout")
	}
	if _, err := os.Stat("/etc/trellis/owner-keys.json"); err == nil {
		t.Skip("a system install exists on this host")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, ".local", "share"))
	dir := filepath.Join(home, ".config", "trellis")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "owner-keys.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := stageOwnerKeys(""); err != nil && os.IsNotExist(err) {
		t.Fatalf("did not read the user key file: %v", err)
	}
}
