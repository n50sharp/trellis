// The owner of a local group (docs/v1.5.0/ax20-tailscale-optional.md D4, card ax25) is a browser that was approved: it
// holds the cookie of a device in <state>/owner-devices.json. Nothing else counts, also not a call from this machine
// itself, because anybody on the network can open the port. missionOwner (mission.go) is the one gate and asks here.
package fleetd

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
)

const (
	ownerCookie         = "__Host-kheira"
	localOwnerLogin     = "owner" // the login every signed-in device has on the agent side and in the ledger
	ownerDevicesFile    = "owner-devices.json"
	ownerSignoutAllFile = "owner-signout-all"
	maxOwnerDevices     = 20
	ownerDeviceUnused   = 90 * 24 * time.Hour
	ownerCookieAge      = 400 * 24 * time.Hour
	signInPage          = "/mission/static/signin.html"
)

// openFiles is all a local group shows without a session: the sign-in page and what it loads.
var openFiles = []string{signInPage, "/mission/static/signin.css", "/mission/static/signin.mjs",
	"/mission/static/theme/ember.css", "/mission/static/theme/assets/startup.jpg"}

type ownerDevice struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Hash     string    `json:"hash"` // SHA-256 of the cookie; the cookie itself is only in the browser
	Added    time.Time `json:"added"`
	LastUsed time.Time `json:"last_used"`
	LastAddr string    `json:"last_addr"`
	CookieAt time.Time `json:"cookie_at"` // when the browser last got the cookie

	saved time.Time     // LastUsed as the file has it
	gone  chan struct{} // closed when the device is signed out
}

// ownerDevices is the list of signed-in devices. The running core is the only one that writes its file.
type ownerDevices struct {
	r        *Runtime
	mu       sync.Mutex // held by the callers of the lower-case helpers sweep, find, drop, save, record, add and end
	loaded   bool
	list     []*ownerDevice
	old, sum string // hash of the file before and after the last save, for the ledger

	code  *ownerCode    // the one live code for a new device, or nil (owner_devices.go)
	tries []codeTry     // sign-in tries of the last minute
	ahead time.Duration // tests move the clock of codes and tries
}

// ownerNow has no monotonic part, which stands still while a machine sleeps.
func ownerNow() time.Time { return time.Now().UTC().Round(0) }

// SignOutAllOwners signs every device out (trellisd setup --sign-out-all). It writes only the time, never the list, so
// a running core cannot write an old list back over it.
func SignOutAllOwners(stateDir string) error {
	return writePrivateFile(filepath.Join(stateDir, ownerSignoutAllFile), []byte(ownerNow().Format(time.RFC3339Nano)+"\n"))
}

// signedOutAllAt reads that time. A file without a readable time counts from when it was written.
func signedOutAllAt(stateDir string) (time.Time, error) {
	path := filepath.Join(stateDir, ownerSignoutAllFile)
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return time.Time{}, nil
	} else if err != nil {
		return time.Time{}, err
	}
	if at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(string(raw))); err == nil {
		return at, nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return time.Time{}, err
	}
	return info.ModTime(), nil
}

// sweep reads the list once and signs out every device that may not be used any more. An error lets nobody in.
func (o *ownerDevices) sweep() error {
	dir := o.r.cfg.StateDir
	if !o.loaded {
		raw, err := os.ReadFile(filepath.Join(dir, ownerDevicesFile))
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err == nil && json.Unmarshal(raw, &o.list) != nil {
			o.r.cfg.Logf("fleetd: %s is damaged: every device is signed out", ownerDevicesFile)
			o.list = nil
		}
		for _, d := range o.list {
			d.saved, d.gone = d.LastUsed, make(chan struct{})
		}
		o.loaded, o.sum = true, tokenHashHex(string(raw))
	}
	at, err := signedOutAllAt(dir)
	if err != nil {
		return err
	}
	now := ownerNow()
	all := o.drop(func(d *ownerDevice) bool { return !d.Added.After(at) })
	unused := o.drop(func(d *ownerDevice) bool { return now.Sub(d.LastUsed) > ownerDeviceUnused })
	if len(all)+len(unused) == 0 {
		return nil
	}
	_ = o.save() // logged there; they are out in any case
	if len(all) > 0 {
		o.record("human:"+localOwnerLogin, fmt.Sprintf("all devices signed out (%d)", len(all)))
	}
	for _, d := range unused {
		o.record(Principal, "device not used for 90 days signed out: "+d.label())
	}
	return nil
}

func (d *ownerDevice) label() string { return d.Name + " (" + d.ID + ")" }

// drop signs out the devices out says yes to, and ends the requests they have open.
func (o *ownerDevices) drop(out func(*ownerDevice) bool) (dropped []*ownerDevice) {
	o.list = slices.DeleteFunc(o.list, func(d *ownerDevice) bool {
		if !out(d) {
			return false
		}
		close(d.gone)
		dropped = append(dropped, d)
		return true
	})
	return dropped
}

func (o *ownerDevices) save() error {
	raw, err := json.Marshal(o.list)
	if err == nil {
		err = writePrivateFile(filepath.Join(o.r.cfg.StateDir, ownerDevicesFile), raw)
	}
	if err != nil {
		o.r.cfg.Logf("fleetd: %s not written: %v", ownerDevicesFile, err)
		return err
	}
	o.old, o.sum = o.sum, tokenHashHex(string(raw))
	for _, d := range o.list {
		d.saved = d.LastUsed
	}
	return nil
}

// record writes the ledger event of a change of the list, after save.
func (o *ownerDevices) record(by, what string) {
	if _, err := o.r.cfg.Recorder.ConfigChange(context.Background(), audit.Meta{Actor: by},
		audit.ConfigChange{File: ownerDevicesFile, Key: what, OldHash: o.old, NewHash: o.sum, By: by}); err != nil {
		o.r.cfg.Logf("fleetd: record %q: %v", what, err)
	}
}

// find is the device whose cookie q carries, or nil.
func (o *ownerDevices) find(q *http.Request) *ownerDevice {
	c, err := q.Cookie(ownerCookie)
	if err != nil {
		return nil
	}
	h := []byte(tokenHashHex(c.Value))
	for _, d := range o.list {
		if subtle.ConstantTimeCompare([]byte(d.Hash), h) == 1 {
			return d
		}
	}
	return nil
}

// signedIn lets q through when it comes from a signed-in device. Otherwise a page request goes to the sign-in page and
// an API call gets 401.
func (o *ownerDevices) signedIn(w http.ResponseWriter, q *http.Request) (string, bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	err := o.sweep()
	d := o.find(q)
	if err != nil || d == nil {
		if err != nil {
			o.r.cfg.Logf("fleetd: signed-in devices: %v", err)
		}
		o.r.canvas().denied.Add(1)
		if q.Method == http.MethodGet && strings.Contains(q.Header.Get("Accept"), "text/html") {
			http.Redirect(w, q, signInPage, http.StatusFound)
		} else {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": errs.E_UNAUTHENTICATED})
		}
		return "", false
	}
	now := ownerNow()
	d.LastUsed, d.LastAddr = now, remoteHost(q)
	renew := now.Sub(d.CookieAt) >= 24*time.Hour
	if renew {
		d.CookieAt = now
		c, _ := q.Cookie(ownerCookie)
		setOwnerCookie(w, c.Value, ownerCookieAge)
	}
	if renew || now.Sub(d.saved) > time.Hour { // not at every request
		_ = o.save()
	}
	o.hold(q, d)
	return localOwnerLogin, true
}

// hold ends the context of q when its device is signed out, so an open stream or WebSocket closes too. It changes q in
// place, because every handler behind the gate goes on with this same request.
func (o *ownerDevices) hold(q *http.Request, d *ownerDevice) {
	req := q.Context()
	ctx, cancel := context.WithCancel(req)
	*q = *q.WithContext(ctx)
	go func() {
		defer cancel()
		t := time.NewTicker(time.Second) // for owner-signout-all, when no other request comes in
		defer t.Stop()
		for {
			select {
			case <-req.Done(): // the request is over
				return
			case <-d.gone:
				return
			case <-t.C:
				o.mu.Lock()
				_ = o.sweep()
				o.mu.Unlock()
			}
		}
	}()
}

// signIn adds the browser of q as a device, for the owner link.
func (o *ownerDevices) signIn(w http.ResponseWriter, q *http.Request) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.add(w, q, "device added: ")
}

// add adds the browser of q as a device and gives it the cookie; what starts the ledger event. A full list loses the
// device not used for longest. mu is held.
func (o *ownerDevices) add(w http.ResponseWriter, q *http.Request, what string) error {
	if err := o.sweep(); err != nil {
		return err
	}
	var lost []*ownerDevice
	if len(o.list) >= maxOwnerDevices {
		last := slices.MinFunc(o.list, func(a, b *ownerDevice) int { return a.LastUsed.Compare(b.LastUsed) })
		lost = o.drop(func(d *ownerDevice) bool { return d == last })
	}
	secret, now := newToken(), ownerNow()
	d := &ownerDevice{ID: tokenHashHex(newToken())[:12], Name: deviceName(q.UserAgent()), Hash: tokenHashHex(secret),
		Added: now, LastUsed: now, LastAddr: remoteHost(q), CookieAt: now, gone: make(chan struct{})}
	o.list = append(o.list, d)
	if err := o.save(); err != nil {
		o.list = o.list[:len(o.list)-1]
		return err
	}
	for _, l := range lost {
		o.record(Principal, "device signed out to make room: "+l.label())
	}
	o.record("human:"+localOwnerLogin, what+d.label())
	setOwnerCookie(w, secret, ownerCookieAge)
	return nil
}

func setOwnerCookie(w http.ResponseWriter, secret string, age time.Duration) {
	w.Header().Set("Set-Cookie", (&http.Cookie{Name: ownerCookie, Value: secret, Path: "/", MaxAge: int(age / time.Second),
		Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode}).String())
}

// dropOwnerCookie keeps the secret from the agent side: both proxies call it on the request they send on.
func dropOwnerCookie(h http.Header) {
	if !strings.Contains(strings.Join(h["Cookie"], ";"), ownerCookie) {
		return
	}
	rest := slices.DeleteFunc(strings.Split(strings.Join(h["Cookie"], ";"), ";"), func(c string) bool {
		name, _, _ := strings.Cut(c, "=")
		return strings.TrimSpace(name) == ownerCookie
	})
	h.Del("Cookie")
	if len(rest) > 0 {
		h.Set("Cookie", strings.TrimSpace(strings.Join(rest, ";")))
	}
}

func remoteHost(q *http.Request) string {
	h, _, _ := net.SplitHostPort(q.RemoteAddr)
	return h
}

// deviceName names a device from its User-Agent line, for example "iPhone · Safari". The first match counts: an iPhone
// also says Mac OS X, Android also says Linux, and nearly every browser also says Chrome and Safari.
func deviceName(ua string) string {
	word := func(pairs ...string) string {
		for i := 0; i < len(pairs); i += 2 {
			if strings.Contains(ua, pairs[i]) {
				return pairs[i+1]
			}
		}
		return ""
	}
	system := word("iPhone", "iPhone", "iPad", "iPad", "Android", "Android", "Windows", "Windows", "Macintosh", "Mac", "Linux", "Linux")
	browser := word("Edg", "Edge", "OPR/", "Opera", "SamsungBrowser", "Samsung Internet", "Firefox/", "Firefox", "FxiOS", "Firefox",
		"Chrome/", "Chrome", "CriOS", "Chrome", "Safari/", "Safari")
	if browser == "" {
		browser = "Browser"
	}
	if system == "" {
		return browser
	}
	return system + " · " + browser
}

// isOpenFile: q is a plain GET of one of openFiles, at a host name of this machine.
func (r *Runtime) isOpenFile(q *http.Request) bool {
	return r.cfg.Local && r.canvas().mux != nil && q.Method == http.MethodGet && q.ContentLength == 0 &&
		slices.Contains(openFiles, q.URL.EscapedPath()) && r.canvasSameOrigin(q)
}

// claimLocal is GET /setup/claim in a local group: the one-time link signs this browser in.
func (r *Runtime) claimLocal(w http.ResponseWriter, q *http.Request, st *canvasState) {
	setupClaimMu.Lock()
	defer setupClaimMu.Unlock()
	if err := consumeSetupClaim(r.cfg.StateDir, q.URL.Query().Get("t")); err != nil {
		st.denied.Add(1)
		http.Redirect(w, q, signInPage+"#link", http.StatusFound)
		return
	}
	if st.OwnerLogin != localOwnerLogin {
		if err := writeOwnerLogin(st.ConfigPath, localOwnerLogin); err != nil {
			canvasErr(w, err)
			return
		}
		c := st.Canvas
		c.OwnerLogin = localOwnerLogin
		r.SetCanvas(c)
	}
	if err := st.owners.signIn(w, q); err != nil {
		canvasErr(w, err)
		return
	}
	http.Redirect(w, q, signInPage+"#owner", http.StatusFound)
}

// localRoutes are the routes only a local group has.
func (r *Runtime) localRoutes(mux *http.ServeMux) {
	r.deviceRoutes(mux) // owner_devices.go
	mux.HandleFunc("POST /ops/owner/signout", func(w http.ResponseWriter, q *http.Request) {
		if _, ok := r.missionOwner(w, q); !ok {
			return
		}
		setOwnerCookie(w, "", -time.Second)
		if err := r.canvas().owners.signOut(q); err != nil {
			canvasErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	// The add-on cannot sign in to a local group yet (D8). The Operate page shows this line in its dialog.
	mux.HandleFunc("POST /mission/api/browser/ticket", func(w http.ResponseWriter, q *http.Request) {
		if _, ok := r.missionOwner(w, q); ok {
			writeJSON(w, http.StatusConflict, map[string]any{"error": map[string]string{"code": errs.E_UNAVAILABLE,
				"message": "Connect my browser is not available in a group on a local network yet."}})
		}
	})
}

// signOut removes the device q comes from. An error means the file still has it, although it is out now.
func (o *ownerDevices) signOut(q *http.Request) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	d := o.find(q)
	if d == nil {
		return nil
	}
	return o.end(d, "device signed out: ")
}

// end signs d out and writes that down; what starts the ledger event. mu is held.
func (o *ownerDevices) end(d *ownerDevice, what string) error {
	o.drop(func(e *ownerDevice) bool { return e == d })
	err := o.save()
	o.record("human:"+localOwnerLogin, what+d.label())
	return err
}
