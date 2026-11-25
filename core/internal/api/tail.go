// Spec 013 tail methods (specs/013-fleet-safety-tail/tasks.md Contracts): each is one call into its package.
package api

import (
	"crypto/ed25519"
	"encoding/json"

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
			r, err = release.Apply(s.Tail.Release, s.Blobs, s.Tail.OwnerKeys, p.Targets)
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
