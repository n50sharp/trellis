package fleetd

import "context"
import "trellis.dev/core/internal/realm"

type extState struct{} // sprint-7 state of both roles: lease, orphan, degraded[], objects (T083)

func (r *Runtime) startExtras(ctx context.Context, role realm.Role) error { return nil } // end of Start, after the role's start path (spec 007 O7e)
func (r *Runtime) fillStatus(st *Status)                                  {}             // called from Status; adds lease_expires, orphan, degraded[]
