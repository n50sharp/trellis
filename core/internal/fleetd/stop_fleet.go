// Fleet stop (specs/010-ops-setup/tasks.md wave 0 item 3): stop.set / stop.clear scope "fleet" on the overlord.
// T121 stub; T122 sends node.kill / node.pause / node.resume to every active minion.
package fleetd

import (
	"context"

	"trellis.dev/core/internal/errs"
)

// StopFleet stops (set) or resumes (!set) every agent in the fleet on behalf of principal.
func (r *Runtime) StopFleet(ctx context.Context, principal string, set, killInflight bool) error {
	return errs.New(errs.E_UNAVAILABLE, "fleet stop: T122")
}
