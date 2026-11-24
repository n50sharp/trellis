// Overlord front door /setup/claim and /ops/setup (specs/010-ops-setup/tasks.md "HTTP shapes"). T121 mount point;
// T123 fills it.
package fleetd

import "net/http"

func (r *Runtime) setupRoutes(mux *http.ServeMux) {}
