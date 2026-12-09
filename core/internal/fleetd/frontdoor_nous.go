// Overlord front door: Nous subscription sign-in with the device-code flow (v1.1.0 card N1b, R190;
// docs/nous-subscription-assessment.md sections 1-3). Owner-only like /ops/setup/provider:
//
//	POST /ops/setup/nous/start    -> {user_code, verification_url, expires_at}
//	GET  /ops/setup/nous/status   -> {state: pending|signed_in|expired|signed_out|not_configured, message?, ...}
//	POST /ops/setup/nous/signout  -> {ok, state}
//
// The client id is Kheira's own, from core.toml [nous] client_id; the placeholder is refused before any network
// call. Tokens go only to the vault (nousauth.SaveTokens); no answer here carries a token value.
package fleetd

import (
	"net/http"
	"sync"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/vault"
)

// nousOnOverlord is the plain line a minion answers: tokens live on the overlord only (R190).
const nousOnOverlord = "Nous sign-in happens on the overlord; sign in on the overlord"

var nousManagers sync.Map // *Runtime -> *nousauth.Manager (tests store one pointed at a fake portal)

func (r *Runtime) nousRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /ops/setup/nous/start", r.handleNousStart)
	mux.HandleFunc("GET /ops/setup/nous/status", r.handleNousStatus)
	mux.HandleFunc("POST /ops/setup/nous/signout", r.handleNousSignOut)
}

func (r *Runtime) nousManager() *nousauth.Manager {
	m, _ := nousManagers.LoadOrStore(r, &nousauth.Manager{})
	return m.(*nousauth.Manager)
}

// nousGuard: overlord only, then owner only; returns the owner login, the vault and the configured client id.
func (r *Runtime) nousGuard(w http.ResponseWriter, q *http.Request) (string, *vault.Vault, string, bool) {
	if r.cfg.Role == realm.RoleMinion {
		canvasErr(w, errs.New(errs.EForbidden, nousOnOverlord))
		return "", nil, "", false
	}
	login, ok := r.missionOwner(w, q)
	if !ok {
		return "", nil, "", false
	}
	var v *vault.Vault
	if b := providerBackend.Load(); b != nil {
		v = b.Vault
	}
	return login, v, nousauth.ClientIDFromConfig(r.canvas().ConfigPath), true
}

func (r *Runtime) handleNousStart(w http.ResponseWriter, q *http.Request) {
	login, v, id, ok := r.nousGuard(w, q)
	if !ok {
		return
	}
	p, err := r.nousManager().Start(q.Context(), id, v, "human:"+login)
	if err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (r *Runtime) handleNousStatus(w http.ResponseWriter, q *http.Request) {
	_, v, id, ok := r.nousGuard(w, q)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, r.nousManager().Status(id, v))
}

func (r *Runtime) handleNousSignOut(w http.ResponseWriter, q *http.Request) {
	login, v, _, ok := r.nousGuard(w, q)
	if !ok {
		return
	}
	if err := r.nousManager().SignOut(v, "human:"+login); err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "state": nousauth.StateSignedOut})
}
