// Spec 013: the overlord's policy publish front door (POST /canvas/policy/publish).
package fleetd

import "net/http"

// policyRoutes registers POST /canvas/policy/publish. STUB(T179): 503 until publish exists.
func (r *Runtime) policyRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /canvas/policy/publish", func(w http.ResponseWriter, q *http.Request) {
		http.Error(w, "policy publish is not implemented yet", http.StatusServiceUnavailable)
	})
}
