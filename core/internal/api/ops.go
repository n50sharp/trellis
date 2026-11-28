// Operational core API handlers: stop.status, stop.set, stop.clear, telemetry.flight_recorder
// (docs/spec/05-design.md section 2.2, docs/spec/03-architecture.md K10).
package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/stop"
)

type StopSetParams struct {
	Scope        string `json:"scope,omitempty"`
	KillInflight bool   `json:"kill_inflight,omitempty"`
}

type StopClearParams struct {
	Scope string `json:"scope,omitempty"`
}

type OKResult struct {
	OK bool `json:"ok"`
}

type FlightRecorderResult struct {
	BlobRef string `json:"blob_ref"`
}

// fleetStop forwards a scope "fleet" stop.set / stop.clear to the FleetStop hook (spec 010 T121).
func (s *Server) fleetStop(ctx context.Context, principal string, set, killInflight bool) (any, int, *errs.Error) {
	if s.FleetStop == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "fleet stop is not available on this node")
	}
	if err := s.FleetStop(ctx, principal, set, killInflight); err != nil {
		var e *errs.Error
		if errors.As(err, &e) {
			return nil, rpcCodeServerError, e
		}
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return OKResult{OK: true}, 0, nil
}

func (s *Server) dispatchOps(ctx context.Context, principal, method string, params json.RawMessage) (any, int, *errs.Error) {
	switch method {
	case "stop.status":
		if len(params) > 0 && string(params) != "null" {
			var obj map[string]any
			if err := json.Unmarshal(params, &obj); err != nil {
				return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid stop.status params: %v", err))
			}
		}
		if s.Stop == nil {
			return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "stop store is not configured")
		}
		st, err := s.Stop.Status()
		if err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		return st, 0, nil

	case "stop.set":
		var p StopSetParams
		if len(params) > 0 && string(params) != "null" {
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid stop.set params: %v", err))
			}
		}
		if p.Scope == "fleet" {
			return s.fleetStop(ctx, principal, true, p.KillInflight)
		}
		if p.Scope != "" && p.Scope != stop.ScopeNode {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid stop scope %q", p.Scope))
		}
		if s.Stop == nil {
			return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "stop store is not configured")
		}
		if err := s.Stop.Set(ctx, principal, p.KillInflight); err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		if s.OnStop != nil {
			if st, err := s.Stop.Status(); err == nil {
				s.OnStop(st)
			}
		}
		return OKResult{OK: true}, 0, nil

	case "stop.clear":
		var p StopClearParams
		if len(params) > 0 && string(params) != "null" {
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid stop.clear params: %v", err))
			}
		}
		if p.Scope == "fleet" {
			return s.fleetStop(ctx, principal, false, false)
		}
		if p.Scope != "" && p.Scope != stop.ScopeNode {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid stop scope %q", p.Scope))
		}
		if s.Stop == nil {
			return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "stop store is not configured")
		}
		if err := s.Stop.Clear(ctx, principal); err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		return OKResult{OK: true}, 0, nil

	case "telemetry.flight_recorder":
		if len(params) > 0 && string(params) != "null" {
			var obj map[string]any
			if err := json.Unmarshal(params, &obj); err != nil {
				return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid telemetry.flight_recorder params: %v", err))
			}
		}
		if s.Recorder == nil || s.Blobs == nil {
			return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "flight recorder or blob store is not configured")
		}
		var buf bytes.Buffer
		if err := s.Recorder.WriteJSONL(&buf); err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		h, err := s.Blobs.Put(&buf)
		if err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		return FlightRecorderResult{BlobRef: h.String()}, 0, nil

	case "node.restart":
		return s.handleNodeRestart(ctx, principal, params)

	default:
		if fn := s.registered(method); fn != nil {
			res, e := fn(ctx, principal, params)
			if e != nil {
				return nil, rpcCodeApplication(e), e
			}
			return res, 0, nil
		}
		return nil, rpcCodeMethodNotFound, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("method %q is not implemented in this slice", method))
	}
}
