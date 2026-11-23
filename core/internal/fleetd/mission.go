// Overlord /mission/ front door on :4443 (specs/009-missions/tasks.md O9e). Wave-0 contract: the prefix is in the
// front-door route list next to /canvas/ and answers 404 until T114 proxies it to overlord aux (E36-S09).
package fleetd

import (
	"net/http"

	"trellis.dev/core/internal/errs"
)

func (r *Runtime) missionRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/mission/", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": errs.ENotFound})
	})
}
