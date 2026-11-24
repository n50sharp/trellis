// Overlord front door /ops/stop (specs/010-ops-setup/tasks.md "HTTP shapes"). T121 mount point; T122 fills it.
package fleetd

import "net/http"

func (r *Runtime) stopRoutes(mux *http.ServeMux) {}
