// Spec 013 tail methods (specs/013-fleet-safety-tail/tasks.md Contracts): each is one call into its package.
package api

import (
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

// dispatchTail answers policy.check, policy.versions, release.apply, backup.run and backup.status.
func (s *Server) dispatchTail(method string, raw json.RawMessage) (out any, code int, e *errs.Error, ok bool) {
	var err error
	switch method {
	case "policy.check":
		var p policy.CheckRequest
		if e = decodeBudgetParams(raw, &p); e == nil {
			out, err = policy.Check(s.Tail.StateDir, p)
		}
	case "policy.versions":
		var p struct {
			Version string `json:"version"`
		}
		if e = decodeBudgetParams(raw, &p); e == nil {
			out, err = policy.Versions(s.Tail.StateDir, p.Version)
		}
	case "release.apply":
		var p struct {
			Targets []release.ApplyTarget `json:"targets"`
		}
		if e = decodeBudgetParams(raw, &p); e == nil {
			var r release.ApplyResult
			mgr, keys, rerr := s.releaseDeps()
			if rerr != nil {
				return nil, rpcCodeServerError, asErrs(rerr), true
			}
			r, err = release.Apply(mgr, s.Blobs, keys, p.Targets)
			if out = r; err == nil && r.Restart && s.Tail.Restart != nil {
				go s.Tail.Restart()
			}
		}
	case "backup.run":
		var p backup.RunParams
		if e = decodeBudgetParams(raw, &p); e == nil {
			out, err = backup.Run(s.Tail.StateDir, p)
		}
	case "backup.status":
		out, err = backup.Status(s.Tail.StateDir)
	default:
		return nil, 0, nil, false
	}
	if e != nil {
		return nil, rpcCodeInvalidParams, e, true
	}
	if err != nil {
		return nil, rpcCodeServerError, asErrs(err), true
	}
	return out, 0, nil, true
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
