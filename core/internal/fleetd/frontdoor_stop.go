// Overlord front door /ops/stop (specs/010-ops-setup/tasks.md "HTTP shapes", design decision 3, card T122).
package fleetd

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"trellis.dev/core/internal/errs"
)

func (r *Runtime) stopRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /ops/stop", func(w http.ResponseWriter, q *http.Request) {
		if _, ok := r.missionOwner(w, q); !ok {
			return
		}
		writeJSON(w, http.StatusOK, r.fleetStopStatus())
	})
	mux.HandleFunc("POST /ops/stop", func(w http.ResponseWriter, q *http.Request) {
		login, ok := r.missionOwner(w, q)
		if !ok {
			return
		}
		var in struct {
			KillInflight *bool `json:"kill_inflight"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, q.Body, 4<<10)).Decode(&in); err != nil && !errors.Is(err, io.EOF) {
			canvasErr(w, errs.New(errs.EBadRequest, "stop: bad JSON body"))
			return
		}
		killInflight := true
		if in.KillInflight != nil {
			killInflight = *in.KillInflight
		}
		st, err, _ := r.stopFleet(q.Context(), "human:"+login, true, killInflight)
		if err != nil {
			canvasErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, st)
	})
	mux.HandleFunc("DELETE /ops/stop", func(w http.ResponseWriter, q *http.Request) {
		login, ok := r.missionOwner(w, q)
		if !ok {
			return
		}
		st, err, _ := r.stopFleet(q.Context(), "human:"+login, false, false)
		if err != nil {
			canvasErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, st)
	})
}
