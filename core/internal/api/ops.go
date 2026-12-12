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

// stopScope reads the scope of stop.set / stop.clear: "fleet", or "" for this node.
func stopScope(method string, params json.RawMessage, p any, scope *string) (int, *errs.Error) {
	if e := decodeParams(method, params, p, paramsOptional); e != nil {
		return rpcCodeInvalidParams, e
	}
	if *scope != "" && *scope != "fleet" && *scope != stop.ScopeNode {
		return rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid stop scope %q", *scope))
	}
	return 0, nil
}

func (s *Server) handleStopStatus(_ context.Context, _, method string, params json.RawMessage) (any, int, *errs.Error) {
	var obj map[string]any
	if e := decodeParams(method, params, &obj, paramsOptional); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	if s.Stop == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "stop store is not configured")
	}
	st, err := s.Stop.Status()
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return st, 0, nil
}

func (s *Server) handleStopSet(ctx context.Context, principal, method string, params json.RawMessage) (any, int, *errs.Error) {
	var p StopSetParams
	if code, e := stopScope(method, params, &p, &p.Scope); e != nil {
		return nil, code, e
	}
	if p.Scope == "fleet" {
		return s.fleetStop(ctx, principal, true, p.KillInflight)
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
}

func (s *Server) handleStopClear(ctx context.Context, principal, method string, params json.RawMessage) (any, int, *errs.Error) {
	var p StopClearParams
	if code, e := stopScope(method, params, &p, &p.Scope); e != nil {
		return nil, code, e
	}
	if p.Scope == "fleet" {
		return s.fleetStop(ctx, principal, false, false)
	}
	if s.Stop == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "stop store is not configured")
	}
	if err := s.Stop.Clear(ctx, principal); err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return OKResult{OK: true}, 0, nil
}

// handleFlightRecorder stores the flight recorder as a blob, with secret values filtered out when Redact is set
// (E19-S04).
func (s *Server) handleFlightRecorder(_ context.Context, _, method string, params json.RawMessage) (any, int, *errs.Error) {
	var obj map[string]any
	if e := decodeParams(method, params, &obj, paramsOptional); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	if s.Recorder == nil || s.Blobs == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "flight recorder or blob store is not configured")
	}
	var buf bytes.Buffer
	if err := s.Recorder.WriteJSONL(&buf); err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	data := buf.Bytes()
	if s.Redact != nil {
		data = s.Redact(data)
	}
	h, err := s.Blobs.Put(bytes.NewReader(data))
	if err != nil {
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return FlightRecorderResult{BlobRef: h.String()}, 0, nil
}
