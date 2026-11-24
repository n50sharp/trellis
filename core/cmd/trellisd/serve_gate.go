// serveGate installs the core gate service on srv (spec 011 T137; docs/spec/03-architecture.md K11).
// Files live in <stateDir>/gate; the state dir is not reachable by agents (Windows: the state-dir DACL).
package main

import (
	"path/filepath"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/gate"
)

func serveGate(srv *api.Server, stateDir string) error {
	g, err := gate.New(filepath.Join(stateDir, "gate"), srv.Ledger)
	if err != nil {
		return err
	}
	srv.Gate = g
	return nil
}
