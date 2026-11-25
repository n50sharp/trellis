// Sprint 15 core methods term.run and fleet.invites (spec 015, specs/015-ui-flow/tasks.md Contracts):
// one call each into their package.
package api

import (
	"context"
	"encoding/json"
	"strings"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/term"
)

// InviteLister is satisfied by the fleetd Runtime (fleetd/invites_api.go).
type InviteLister interface {
	ListInvites(ctx context.Context) (fleetd.InvitesResult, error)
}

func (s *Server) dispatchUI(ctx context.Context, method string, raw json.RawMessage) (any, int, *errs.Error) {
	if method == "fleet.invites" {
		if s.Invites == nil {
			return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "fleet is not configured on this node")
		}
		out, err := s.Invites.ListInvites(ctx)
		return uiResult(out, err)
	}
	// api.go strips request_id from params (it is the idempotency key) and hands it over in ctx: the Runner records
	// the result under it, so the ledger ties terminal_result to the owner's terminal_requested. Only a call
	// without any request id has the Runner name the request itself.
	var p term.Params
	if err := json.Unmarshal(raw, &p); err != nil || p.Command == "" || len(p.Command) > 4096 || strings.ContainsRune(p.Command, 0) {
		msg := "term.run needs and command (1..4096, no NUL)"
		if err != nil {
			msg += ": " + err.Error()
		}
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, msg)
	}
	if s.Term == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "term.run is not configured on this node")
	}
	if p.RequestID == "" {
		p.RequestID = requestIDFrom(ctx)
	}
	out, err := s.Term.Run(ctx, p)
	return uiResult(out, err)
}

func uiResult(out any, err error) (any, int, *errs.Error) {
	if err != nil {
		if e, ok := err.(*errs.Error); ok {
			return nil, rpcCodeServerError, e
		}
		return nil, rpcCodeServerError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return out, 0, nil
}
