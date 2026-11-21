package api

// ServeWith: one Server, several endpoints with different caller identities
// (docs/spec/05-design.md section 2.1 "Endpoint per caller"; specs/003-m1-agent-thinks
// T024: the per-agent core endpoint is served by the same methods as the aux endpoint,
// only the Principal resolver differs).

import (
	"context"
	"errors"
	"maps"
	"reflect"
	"unsafe"
)

// ServeWith serves ln like Serve, but resolves every caller with principal instead of
// s.Principal. Methods registered with Handle before the call, and every other field of
// s (ledger, policy, stop store, hooks other cards add), are shared; idempotency state
// is per endpoint (its keys include the principal anyway).
func (s *Server) ServeWith(ctx context.Context, ln Listener, principal func(Peer) (string, error)) error {
	if principal == nil {
		return errors.New("api: ServeWith needs a principal resolver")
	}
	return s.withPrincipal(principal).Serve(ctx, ln)
}

// serverOwnState names the Server fields that belong to one serving instance and are
// never copied: its lock, its handler map (snapshotted under the lock instead) and its
// idempotency state.
var serverOwnState = map[string]bool{"mu": true, "methods": true, "cache": true, "inflight": true, "Principal": true}

// withPrincipal returns a Server that shares s's configuration but uses principal.
// Fields are copied generically so fields added to Server later are carried too; any
// field of a sync type is skipped (a lock is never copied).
func (s *Server) withPrincipal(principal func(Peer) (string, error)) *Server {
	d := &Server{}
	src := reflect.ValueOf(s).Elem()
	dst := reflect.ValueOf(d).Elem()
	typ := src.Type()
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		if serverOwnState[f.Name] || f.Type.PkgPath() == "sync" {
			continue
		}
		sf := src.Field(i)
		df := dst.Field(i)
		if f.IsExported() {
			df.Set(sf)
			continue
		}
		sf = reflect.NewAt(f.Type, unsafe.Pointer(sf.UnsafeAddr())).Elem()
		df = reflect.NewAt(f.Type, unsafe.Pointer(df.UnsafeAddr())).Elem()
		df.Set(sf)
	}
	s.mu.Lock()
	d.methods = maps.Clone(s.methods)
	s.mu.Unlock()
	d.Principal = principal
	return d
}
