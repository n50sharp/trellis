// v1.2.0 N1 (research/v1.2/03-thermo-nuclear.md): one atomic write and one create-exclusive for the core.
package fsx

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func names(t *testing.T, dir string) []string {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range ents {
		out = append(out, e.Name())
	}
	return out
}

func TestWriteAtomicReplacesContentAndLeavesNoTemp(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "state")
	if err := WriteAtomic(p, []byte("one"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteAtomic(p, []byte("two"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(p)
	if err != nil || string(got) != "two" {
		t.Fatalf("content = %q, %v; want two", got, err)
	}
	if n := names(t, dir); len(n) != 1 || n[0] != "state" {
		t.Fatalf("dir holds %v; want only state", n)
	}
	if runtime.GOOS != "windows" {
		if fi, _ := os.Stat(p); fi.Mode().Perm() != 0o600 {
			t.Fatalf("mode = %v; want 0600", fi.Mode().Perm())
		}
	}
}

func TestWriteAtomicAppliesRequestedMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix mode bits")
	}
	p := filepath.Join(t.TempDir(), "bin")
	if err := WriteAtomic(p, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if fi, _ := os.Stat(p); fi.Mode().Perm() != 0o644 {
		t.Fatalf("mode = %v; want 0644", fi.Mode().Perm())
	}
}

func TestWriteAtomicFailedWriteLeavesNoTempAndKeepsTarget(t *testing.T) {
	dir := t.TempDir()
	// The target is a non-empty directory, so the final rename must fail after the temp file is written.
	p := filepath.Join(dir, "target")
	if err := os.MkdirAll(filepath.Join(p, "child"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := WriteAtomic(p, []byte("data"), 0o600); err == nil {
		t.Fatal("want an error when the target cannot be replaced")
	}
	if n := names(t, dir); len(n) != 1 || n[0] != "target" {
		t.Fatalf("dir holds %v; want only target (no temp file)", n)
	}
	// A missing directory fails before any temp file exists.
	if err := WriteAtomic(filepath.Join(dir, "no", "such", "file"), []byte("x"), 0o600); err == nil {
		t.Fatal("want an error for a missing directory")
	}
}

func TestCreateExclusiveFailsOnExistingFileAndKeepsIt(t *testing.T) {
	p := filepath.Join(t.TempDir(), "key")
	if err := CreateExclusive(p, []byte("first")); err != nil {
		t.Fatal(err)
	}
	err := CreateExclusive(p, []byte("second"))
	if !errors.Is(err, os.ErrExist) {
		t.Fatalf("err = %v; want os.ErrExist", err)
	}
	got, _ := os.ReadFile(p)
	if string(got) != "first" {
		t.Fatalf("content = %q; the first writer's file must survive", got)
	}
	if runtime.GOOS != "windows" {
		if fi, _ := os.Stat(p); fi.Mode().Perm() != 0o600 {
			t.Fatalf("mode = %v; want 0600", fi.Mode().Perm())
		}
	}
}
