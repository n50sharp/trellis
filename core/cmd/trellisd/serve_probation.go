// Spec 013 / docs/spec/03-architecture.md section 5.1 K2: `trellisd serve` ends aux probation of a staged slot.
package main

import (
	"context"
	"os"
	"path/filepath"

	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/release"
)

// serveProbation confirms (or rolls back) a slot left in probation. It resumes the persisted deadline, so a restart
// mid-window neither confirms early nor restarts the clock. It is a no-op on a node with no aux slots in probation.
// release.ConfirmConfig.Probe is the aux heartbeat session the API server already tracks (Server.AuxStatus).
func serveProbation(ctx context.Context, stateDir string, w *ledger.Writer, cfg release.ConfirmConfig) (string, error) {
	root := filepath.Dir(filepath.Clean(stateDir))
	st, err := release.ReadStatus(root)
	if err != nil {
		if os.IsNotExist(err) {
			return release.ConfirmNone, nil
		}
		return release.ConfirmNone, err
	}
	if st.ProbationUntil == nil {
		return release.ConfirmNone, nil
	}
	mgr, _, err := serveReleaseManager(stateDir, w)
	if err != nil {
		return release.ConfirmNone, err
	}
	return mgr.ConfirmProbation(ctx, cfg)
}
