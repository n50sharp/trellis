package main

import (
	"context"
	"path/filepath"
	"testing"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/ledger"
)

func TestServeGateSetsGate(t *testing.T) {
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test01")
	if err != nil {
		t.Fatal(err)
	}
	srv := &api.Server{Ledger: w}
	if err := serveGate(srv, t.TempDir()); err != nil || srv.Gate == nil {
		t.Fatalf("serveGate: %v", err)
	}
	r, err := srv.Gate.Run(context.Background(), "t1", "x")
	if err != nil || len(r.Files) != 3 {
		t.Fatalf("run: %v", err)
	}
}
