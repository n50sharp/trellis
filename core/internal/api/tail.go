// Spec 013 tail methods (specs/013-fleet-safety-tail/tasks.md Contracts): each is one call into its package.
package api

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"path/filepath"

	"trellis.dev/core/internal/backup"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/release"
)

// TailConfig is what the spec 013 handlers need beyond the base server fields.
type TailConfig struct {
	StateDir  string
	Release   *release.Manager
	OwnerKeys []ed25519.PublicKey // release signing keys; Blobs comes from Server.Blobs
	Restart   func()              // clean serve exit so trellis-boot restarts the core
	// ReleaseInit builds Release and OwnerKeys on the first release.apply (serve reads the owner keys and opens
	// the aux slots only when an update arrives, so a node without them still serves everything else).
	ReleaseInit func() (*release.Manager, []ed25519.PublicKey, error)
}

// tailResult answers a spec 013 call: its package's result, or the error as a server error.
func tailResult(out any, err error) (any, int, *errs.Error) {
	if err != nil {
		return nil, rpcCodeServerError, asErrs(err)
	}
	return out, 0, nil
}

func (s *Server) handlePolicyCheck(_ context.Context, _, method string, raw json.RawMessage) (any, int, *errs.Error) {
	var p policy.CheckRequest
	if e := decodeParams(method, raw, &p, paramsStrict); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	return tailResult(policy.Check(s.Tail.StateDir, p))
}

func (s *Server) handlePolicyVersions(_ context.Context, _, method string, raw json.RawMessage) (any, int, *errs.Error) {
	var p struct {
		Version string `json:"version"`
	}
	if e := decodeParams(method, raw, &p, paramsStrict); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	return tailResult(policy.Versions(s.Tail.StateDir, p.Version))
}

func (s *Server) handleReleaseApply(_ context.Context, _, method string, raw json.RawMessage) (any, int, *errs.Error) {
	var p struct {
		Targets []release.ApplyTarget `json:"targets"`
	}
	if e := decodeParams(method, raw, &p, paramsStrict); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	mgr, keys, err := s.releaseDeps()
	if err != nil {
		return nil, rpcCodeServerError, asErrs(err)
	}
	r, err := release.Apply(mgr, s.Blobs, keys, p.Targets)
	if err == nil && r.Restart && s.Tail.Restart != nil {
		go s.Tail.Restart()
	}
	return tailResult(r, err)
}

func (s *Server) handleBackupRun(_ context.Context, _, method string, raw json.RawMessage) (any, int, *errs.Error) {
	var p backup.RunParams
	if e := decodeParams(method, raw, &p, paramsStrict); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	return tailResult(backup.Run(s.Tail.StateDir, p))
}

func (s *Server) handleBackupStatus(context.Context, string, string, json.RawMessage) (any, int, *errs.Error) {
	return tailResult(backup.Status(s.Tail.StateDir))
}

// releaseDeps is the release manager and owner keys of release.apply: Tail's own, else what ReleaseInit builds once.
func (s *Server) releaseDeps() (*release.Manager, []ed25519.PublicKey, error) {
	s.tailMu.Lock()
	defer s.tailMu.Unlock()
	if s.Tail.Release == nil && s.Tail.ReleaseInit != nil {
		m, keys, err := s.Tail.ReleaseInit()
		if err != nil {
			return nil, nil, err
		}
		s.Tail.Release, s.Tail.OwnerKeys = m, keys
	}
	return s.Tail.Release, s.Tail.OwnerKeys, nil
}

// activeAuxVersion is the version of the current aux slot under the release root (the state dir's parent), or "".
func (s *Server) activeAuxVersion() string {
	if s.Tail.StateDir == "" {
		return ""
	}
	st, err := release.ReadStatus(filepath.Dir(filepath.Clean(s.Tail.StateDir)))
	if err != nil {
		return ""
	}
	switch st.Current {
	case release.SlotA:
		return st.Slots.A.Version
	case release.SlotB:
		return st.Slots.B.Version
	}
	return ""
}
