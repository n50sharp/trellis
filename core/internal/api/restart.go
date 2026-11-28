// R34 (v0.10.5): core.v1 node.restart method types and dispatch helper.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"trellis.dev/core/internal/errs"
)

// RestartParams are the parameters of node.restart.
type RestartParams struct {
	Target string `json:"target"`
	Node   string `json:"node,omitempty"`
	Reason string `json:"reason,omitempty"`
}

// RestartResult is returned by node.restart.
type RestartResult struct {
	OK      bool   `json:"ok"`
	Target  string `json:"target"`
	Node    string `json:"node,omitempty"`
	Message string `json:"message"`
}

// RestartFunc executes a validated node.restart call on behalf of principal.
type RestartFunc func(ctx context.Context, principal string, p RestartParams) (RestartResult, error)

func (s *Server) handleNodeRestart(ctx context.Context, principal string, params json.RawMessage) (any, int, *errs.Error) {
	var p RestartParams
	if len(params) > 0 && string(params) != "null" {
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid node.restart params: %v", err))
		}
	}
	p.Target = strings.TrimSpace(strings.ToLower(p.Target))
	if p.Target != "aux" && p.Target != "all" {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid restart target %q (want aux or all)", p.Target))
	}
	if s.Restart != nil {
		res, err := s.Restart(ctx, principal, p)
		if err != nil {
			var e *errs.Error
			if errors.As(err, &e) {
				return nil, rpcCodeApplication(e), e
			}
			return nil, rpcCodeServerError, errs.New(errs.E_INTERNAL, err.Error())
		}
		return res, 0, nil
	}
	if fn := s.registered("node.restart"); fn != nil {
		res, e := fn(ctx, principal, params)
		if e != nil {
			return nil, rpcCodeApplication(e), e
		}
		return res, 0, nil
	}
	return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "restart is not configured on this node")
}
