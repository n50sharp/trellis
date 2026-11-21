package api

import (
	"context"
	"encoding/json"

	"trellis.dev/core/internal/errs"
)

// MethodFunc handles one core.v1 method that lives in another core package
// (vault, egress, proc; specs/003-m1-agent-thinks/plan.md). The method permission
// check (MethodPermissions) has already passed when it is called; principal is the
// resolved caller ("aux", "agent:<id>", "admin", ...). A returned *errs.Error is sent
// as a JSON-RPC application error.
type MethodFunc func(ctx context.Context, principal string, params json.RawMessage) (any, *errs.Error)

// Handle registers fn for method on s. Register before Serve; later calls replace the
// earlier handler. Methods built into this package (ledger, policy, stop, ...) keep
// their own handlers and cannot be replaced.
func (s *Server) Handle(method string, fn MethodFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.methods == nil {
		s.methods = make(map[string]MethodFunc)
	}
	s.methods[method] = fn
}

func (s *Server) registered(method string) MethodFunc {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.methods[method]
}

// rpcCodeApplication picks the JSON-RPC error code for an application error from a
// registered handler: malformed params map to -32602, everything else to -32000.
func rpcCodeApplication(e *errs.Error) int {
	if e != nil && e.Code == errs.E_BAD_REQUEST {
		return rpcCodeInvalidParams
	}
	return rpcCodeServerError
}
