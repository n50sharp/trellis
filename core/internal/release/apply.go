// Spec 013: release.apply, owner-signed aux and core artifacts.
package release

import (
	"crypto/ed25519"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/errs"
)

// ApplyTarget is one artifact of a release.apply request.
type ApplyTarget struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"` // "core" | "aux"
	Ref    string `json:"ref"`
	SigRef string `json:"sig_ref"`
}

// ApplyResult is the release.apply answer; Restart true = the core exits cleanly after the reply.
type ApplyResult struct {
	OK      bool           `json:"ok"`
	Staged  []StagedTarget `json:"staged"`
	Restart bool           `json:"restart"`
}

// StagedTarget is one staged artifact.
type StagedTarget struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Version string `json:"version"`
}

// Apply verifies each target against the owner release keys and stages it. STUB(T175).
func Apply(m *Manager, blobs *blob.Store, owner []ed25519.PublicKey, targets []ApplyTarget) (ApplyResult, error) {
	return ApplyResult{}, errs.New(errs.EUnavailable, "release.apply is not implemented yet")
}
