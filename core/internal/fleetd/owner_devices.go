// A signed-in device lets another one in with a one-time code, sees the devices and removes one
// (docs/v1.5.0/ax20-tailscale-optional.md D4, "Built by ax26"). Only a local group has these routes.
package fleetd

import (
	"crypto/rand"
	"crypto/subtle"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	"trellis.dev/core/internal/errs"
)

const (
	codeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ" // 32 signs, so a random byte picks each one as often
	codeLife     = 10 * time.Minute
	codeTries    = 5
	addrTries    = 10 // sign-in tries in a minute from one address
	allTries     = 60 // and from all together
)

// ownerCode is the one live code, in memory only. It ends with the device that made it.
type ownerCode struct {
	hash  string
	until time.Time
	wrong int
	by    *ownerDevice
}

type codeTry struct {
	from string
	at   time.Time
}

func (o *ownerDevices) codeNow() time.Time { return ownerNow().Add(o.ahead) }

// deviceRoutes are added by localRoutes.
func (r *Runtime) deviceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /ops/owner/devices/code", r.handleNewCode)
	mux.HandleFunc("POST /ops/owner/signin", r.handleCodeSignIn)
	mux.HandleFunc("GET /ops/owner/devices", r.handleDevices)
	mux.HandleFunc("DELETE /ops/owner/devices/{id}", r.handleRemoveDevice)
	r.caRoutes(mux)
}

func (r *Runtime) handleNewCode(w http.ResponseWriter, q *http.Request) {
	if _, ok := r.missionOwner(w, q); !ok {
		return
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = codeAlphabet[int(b[i])%len(codeAlphabet)]
	}
	o := r.canvas().owners
	o.mu.Lock()
	defer o.mu.Unlock()
	me := o.find(q)
	if me == nil { // signed out since the gate
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": errs.E_UNAUTHENTICATED})
		return
	}
	o.code = &ownerCode{hash: tokenHashHex(string(b)), until: o.codeNow().Add(codeLife), by: me}
	writeJSON(w, http.StatusOK, map[string]any{"code": string(b), "expires_at": o.code.until.Format(time.RFC3339)})
}

// fromHere holds a route that needs no session to the Host and Origin rule of every other route.
func (r *Runtime) fromHere(w http.ResponseWriter, q *http.Request) bool {
	if r.canvasSameOrigin(q) {
		return true
	}
	r.canvas().denied.Add(1)
	writeJSON(w, http.StatusForbidden, map[string]string{"error": errs.E_FORBIDDEN})
	return false
}

func (r *Runtime) handleCodeSignIn(w http.ResponseWriter, q *http.Request) {
	if !r.fromHere(w, q) {
		return
	}
	var in struct {
		Code string `json:"code"`
	}
	if decodeCanvas(w, q, 4<<10, &in) {
		r.canvas().owners.codeSignIn(w, q, in.Code)
	}
}

// codeSignIn answers a typed code: 200 and the cookie, 403 with the tries left, 410 for a dead code, 429 too fast.
func (o *ownerDevices) codeSignIn(w http.ResponseWriter, q *http.Request, typed string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if err := o.sweep(); err != nil { // first, so that "sign out all" also ends the code
		canvasErr(w, err)
		return
	}
	now, from := o.codeNow(), remoteHost(q)
	o.tries = slices.DeleteFunc(o.tries, func(t codeTry) bool { return now.Sub(t.at) >= time.Minute })
	mine := 0
	for _, t := range o.tries {
		if t.from == from {
			mine++
		}
	}
	if mine >= addrTries || len(o.tries) >= allTries { // a refused try is not counted, so the list stays short
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": errs.E_RATE_LIMITED})
		return
	}
	o.tries = append(o.tries, codeTry{from, now})
	dead := func() { writeJSON(w, http.StatusGone, map[string]string{"error": errs.E_EXPIRED}) }
	c := o.code
	if c != nil {
		select {
		case <-c.by.gone:
			c = nil
		default:
		}
	}
	if c == nil || !now.Before(c.until) {
		o.code = nil
		dead()
		return
	}
	typed = strings.Map(func(s rune) rune {
		if s == '-' || unicode.IsSpace(s) {
			return -1
		}
		return unicode.ToUpper(s)
	}, typed)
	if subtle.ConstantTimeCompare([]byte(tokenHashHex(typed)), []byte(c.hash)) != 1 {
		if c.wrong++; c.wrong < codeTries {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": errs.E_FORBIDDEN, "tries_left": codeTries - c.wrong})
			return
		}
		o.code, o.old = nil, o.sum // the list did not change
		o.record(Principal, "code for a new device stopped after 5 wrong tries, the last from "+from)
		dead()
		return
	}
	if err := o.add(w, q, "device added by code: "); err != nil {
		canvasErr(w, err)
		return
	}
	o.code = nil
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (r *Runtime) handleDevices(w http.ResponseWriter, q *http.Request) {
	if _, ok := r.missionOwner(w, q); !ok {
		return
	}
	o := r.canvas().owners
	o.mu.Lock()
	defer o.mu.Unlock()
	me, list := o.find(q), []map[string]any{}
	for _, d := range o.list {
		list = append(list, map[string]any{"id": d.ID, "name": d.Name, "added": d.Added, "last_used": d.LastUsed,
			"last_addr": d.LastAddr, "this_browser": d == me})
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": list})
}

func (r *Runtime) handleRemoveDevice(w http.ResponseWriter, q *http.Request) {
	if _, ok := r.missionOwner(w, q); !ok {
		return
	}
	o := r.canvas().owners
	o.mu.Lock()
	defer o.mu.Unlock()
	i := slices.IndexFunc(o.list, func(d *ownerDevice) bool { return d.ID == q.PathValue("id") })
	if i < 0 {
		canvasErr(w, errs.New(errs.E_NOT_FOUND, "This device is not in the list."))
		return
	}
	d, what := o.list[i], "device removed: "
	if d == o.find(q) { // removing this browser is a sign-out
		what = "device signed out: "
		setOwnerCookie(w, "", -time.Second)
	}
	if err := o.end(d, what); err != nil {
		canvasErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// caRoutes hand out the authority's certificate to anybody: it travels in every handshake. Only https gets this far,
// since localPlainHTTP answers plain requests itself.
func (r *Runtime) caRoutes(mux *http.ServeMux) {
	raw, err := r.cfg.PageCert.CertFile()
	if err != nil {
		r.cfg.Logf("fleetd: authority certificate: %v", err)
		return
	}
	block, _ := pem.Decode(raw) // lannet has read this certificate already
	ca, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		r.cfg.Logf("fleetd: authority certificate: %v", err)
		return
	}
	crt := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ca.Raw}) // nothing else the file may hold
	sha256, sha1 := r.cfg.PageCert.AuthorityFingerprints()
	mux.HandleFunc("GET /ca.crt", func(w http.ResponseWriter, q *http.Request) {
		if r.fromHere(w, q) {
			w.Header().Set("Content-Type", "application/x-x509-ca-cert") // what an iPhone offers to install
			w.Header().Set("Content-Disposition", `attachment; filename="kheira-certificate.crt"`)
			_, _ = w.Write(crt)
		}
	})
	mux.HandleFunc("GET /ca.json", func(w http.ResponseWriter, q *http.Request) {
		if r.fromHere(w, q) {
			writeJSON(w, http.StatusOK, map[string]string{"name": ca.Subject.CommonName, "sha1": sha1, "sha256": sha256})
		}
	})
}
