package fleetd

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// spec 009 O9e: /mission/ is routed on the front door (empty handler, 404) and does not shadow /canvas/ or /v1/realm.
func TestFrontDoorMissionPrefix(t *testing.T) {
	rt := &Runtime{}
	fd := rt.frontDoor()
	for _, p := range []string{"/mission/", "/mission/api/missions", "/mission/static/index.html"} {
		w := httptest.NewRecorder()
		fd.ServeHTTP(w, httptest.NewRequest("GET", p, nil))
		if w.Code != http.StatusNotFound || w.Body.String() != "{\"error\":\"E_NOT_FOUND\"}\n" {
			t.Errorf("GET %s = %d %q, want 404 E_NOT_FOUND", p, w.Code, w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	fd.ServeHTTP(w, httptest.NewRequest("GET", "/canvas/", nil))
	if w.Code != http.StatusForbidden { // unconfigured canvas still refuses (canvas.go)
		t.Errorf("GET /canvas/ = %d, want 403", w.Code)
	}
	canvases.Delete(rt)
}
