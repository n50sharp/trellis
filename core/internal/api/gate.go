// Gate hooks (spec 011 T135): gate.run / gate.report for the aux T1 gate, and the change guard.
// Both answer E_UNAVAILABLE until T137 wires a GateService. Shapes: specs/011-mission-changes-code/tasks.md 'Contracts'.
package api

import (
	"context"
	"encoding/json"

	"trellis.dev/core/internal/errs"
)

// GateFile is one fixture file handed to the aux gate.
type GateFile struct {
	Name    string `json:"name"`
	Content string `json:"content"`
	SHA256  string `json:"sha256"`
}

// GateRunParams are the parameters of gate.run.
type GateRunParams struct {
	Kind         string `json:"kind"` // "t1" | "t2"
	CandidateRef string `json:"candidate_ref"`
}

// GateRunResult is the result of gate.run.
type GateRunResult struct {
	RunID string     `json:"run_id"`
	Kind  string     `json:"kind"`
	Files []GateFile `json:"files"`
}

// GateCheck is one gate check outcome.
type GateCheck struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail"`
}

// GateReport are the parameters of gate.report (a second report for a run is E_CONFLICT).
type GateReport struct {
	RunID         string      `json:"run_id"`
	Result        string      `json:"result"` // "pass" | "fail"
	Checks        []GateCheck `json:"checks"`
	CandidateHash string      `json:"candidate_hash"`
}

// GateService is implemented by the core gate (T137).
type GateService interface {
	Run(ctx context.Context, kind, candidateRef string) (GateRunResult, error)
	Report(ctx context.Context, r GateReport) error
}

func (s *Server) dispatchGate(ctx context.Context, method string, raw json.RawMessage) (any, int, *errs.Error) {
	if s.Gate == nil {
		return nil, rpcCodeServerError, errs.New(errs.EUnavailable, "gate is not configured on this node")
	}
	var err error
	var out any
	if method == "gate.run" {
		var p GateRunParams
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		out, err = s.Gate.Run(ctx, p.Kind, p.CandidateRef)
	} else {
		var p GateReport
		if e := decodeBudgetParams(raw, &p); e != nil {
			return nil, rpcCodeInvalidParams, e
		}
		if err = s.Gate.Report(ctx, p); err == nil {
			out = map[string]bool{"ok": true}
		}
	}
	if err != nil {
		return nil, rpcCodeServerError, asErrs(err)
	}
	return out, 0, nil
}

// checkChange runs Server.CheckChange (nil = allow) for a change_* ledger kind or the change.propose fleet kind.
func (s *Server) checkChange(kind string, payload []byte) *errs.Error {
	if s.CheckChange == nil {
		return nil
	}
	if err := s.CheckChange(kind, payload); err != nil {
		return asErrs(err)
	}
	return nil
}

// checkFleetSend vets a fleet.send of change.propose before the fleet sees it.
func (s *Server) checkFleetSend(raw json.RawMessage) *errs.Error {
	var p struct {
		Kind    string          `json:"kind"`
		Payload json.RawMessage `json:"payload"`
	}
	if s.CheckChange == nil || json.Unmarshal(raw, &p) != nil || p.Kind != "change.propose" {
		return nil
	}
	return s.checkChange(p.Kind, p.Payload)
}
