// Overlord /mission/ front door on :4443 (E36-S09).
// /mission/ and /mission/api/* go to the overlord aux canvas server exactly like /canvas/: owner-only WhoIs, the
// same-origin rule, Trellis-Login set by the core. GET / sends the owner to /mission/, the mission home.
// In a local group the owner is a signed-in device instead of a WhoIs login (owner_local.go).
package fleetd

import (
	"context"
	"net"
	"net/http"
	"net/http/httputil"
	"sync"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/tailnet"
)

var missionProxies sync.Map // aux socket path -> *httputil.ReverseProxy

func (r *Runtime) missionRoutes(mux *http.ServeMux) {
	if r.cfg.Local {
		r.localRoutes(mux)
	}
	mux.HandleFunc("/mission/", func(w http.ResponseWriter, q *http.Request) {
		if r.isOpenFile(q) { // nothing a stranger can write goes on to the agent side
			q.Header, q.URL.RawQuery = http.Header{"If-None-Match": q.Header["If-None-Match"]}, ""
			missionProxy(r.canvas().AuxSocket).ServeHTTP(w, q)
			return
		}
		if login, ok := r.missionOwner(w, q); ok {
			q.Header.Set(HeaderLogin, login) // replaces every client copy
			missionProxy(r.canvas().AuxSocket).ServeHTTP(w, q)
		}
	})
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, q *http.Request) {
		if _, ok := r.missionOwner(w, q); ok {
			http.Redirect(w, q, "/mission/", http.StatusFound)
		}
	})
}

// missionOwner is the one gate of every owner route, /canvas/ too: an untagged device of the owner login, same origin;
// else 403 and counted. In a local group it is a signed-in device, same origin.
func (r *Runtime) missionOwner(w http.ResponseWriter, q *http.Request) (string, bool) {
	st := r.canvas()
	ln, lok := r.node.(LoginWhoIs)
	var p tailnet.Peer
	var login string
	var err error = errs.New(errs.E_FORBIDDEN, "mission: not configured")
	if st.mux != nil && r.cfg.Local {
		if r.canvasSameOrigin(q) {
			return st.owners.signedIn(w, q)
		}
	} else if st.mux != nil && lok {
		p, login, err = ln.WhoIsLogin(q.Context(), q.RemoteAddr)
	}
	if err != nil || len(p.Tags) > 0 || st.OwnerLogin == "" || login != st.OwnerLogin || !r.canvasSameOrigin(q) {
		st.denied.Add(1)
		writeJSON(w, http.StatusForbidden, map[string]string{"error": errs.E_FORBIDDEN})
		return "", false
	}
	return login, true
}

func missionProxy(sock string) *httputil.ReverseProxy {
	if v, ok := missionProxies.Load(sock); ok {
		return v.(*httputil.ReverseProxy)
	}
	rp := &httputil.ReverseProxy{FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme, pr.Out.URL.Host, pr.Out.Host = "http", "canvas", "canvas"
			dropOwnerCookie(pr.Out.Header)
			pr.Out.Header.Set("X-Forwarded-Host", pr.In.Host)
			proto := "http"
			if pr.In.TLS != nil {
				proto = "https"
			}
			pr.Out.Header.Set("X-Forwarded-Proto", proto)
		},
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialAux(ctx, sock)
		}}}
	v, _ := missionProxies.LoadOrStore(sock, rp)
	return v.(*httputil.ReverseProxy)
}
