package api

// Budget API (story E20-S05):
// budget.status (admin; an agent only for itself) and budget.set (admin).

import (
	"context"
	"encoding/json"
	"strings"

	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
)

// BudgetStatusParams are the parameters of budget.status; agent_id "" = every agent (admin only).
type BudgetStatusParams struct {
	AgentID string `json:"agent_id,omitempty"`
}

func (s *Server) handleBudgetStatus(ctx context.Context, principal, method string, raw json.RawMessage) (any, int, *errs.Error) {
	if s.Budget == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "budget is not available")
	}
	var p BudgetStatusParams
	if e := decodeParams(method, raw, &p, paramsStrict); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	if self, isAgent := strings.CutPrefix(principal, "agent:"); isAgent {
		if p.AgentID != "" && budget.AgentID(p.AgentID) != self {
			return nil, rpcCodeServerError, errs.New(errs.E_FORBIDDEN, "an agent may read only its own budget")
		}
		p.AgentID = self
	}
	st, err := s.Budget.Status(ctx, p.AgentID)
	if err != nil {
		return nil, rpcCodeServerError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return st, 0, nil
}

func (s *Server) handleBudgetSet(ctx context.Context, _, method string, raw json.RawMessage) (any, int, *errs.Error) {
	if s.Budget == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "budget is not available")
	}
	var p budget.SetParams
	if e := decodeParams(method, raw, &p, paramsStrict); e != nil {
		return nil, rpcCodeInvalidParams, e
	}
	st, err := s.Budget.Set(ctx, p)
	if err != nil {
		if e, ok := err.(*errs.Error); ok {
			if e.Code == errs.E_BAD_REQUEST {
				return nil, rpcCodeInvalidParams, e
			}
			return nil, rpcCodeServerError, e
		}
		return nil, rpcCodeServerError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return st, 0, nil
}
