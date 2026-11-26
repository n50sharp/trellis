package main

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
)

func TestServeProbationNoSlotsIsNoop(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	out, err := serveProbation(context.Background(), filepath.Join(dir, "state"), w, release.ConfirmConfig{})
	if err != nil || out != release.ConfirmNone {
		t.Fatalf("out=%q err=%v", out, err)
	}
}

func TestServeProbationNotInProbationIsNoop(t *testing.T) {
	dir := t.TempDir()
	w, err := ledger.Open(filepath.Join(dir, "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	if _, err := release.NewManager(release.Config{Root: dir, Ledger: w, Now: time.Now}); err != nil {
		t.Fatal(err)
	}
	out, err := serveProbation(context.Background(), filepath.Join(dir, "state"), w, release.ConfirmConfig{})
	if err != nil || out != release.ConfirmNone {
		t.Fatalf("out=%q err=%v", out, err)
	}
}
