// The overlord front door speaks https (docs/spec/03-architecture.md front door) with the node's
// real <name>.<tailnet>.ts.net certificate on the same port as before (:4443) and on :443 when that is free.
// One listener sniffs the first byte: a TLS handshake is served as https, anything else as plain http, and a browser
// page request (Accept: text/html) over plain http is redirected to https. API calls over plain http still work, so an
// extension paired with an old http address keeps working until it upgrades.
//
// A local group (docs/v1.5.0/ax20-tailscale-optional.md D3) has the one port :4443 with the TLS of its lannet node, which
// serves machines and browsers, and answers next to nothing over plain http (localPlainHTTP).
package fleetd

import (
	"bufio"
	"cmp"
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/lannet"
	"trellis.dev/core/internal/tailnet"
)

// frontTLS is the https state of the front door, read by RealmStatus and the invite line.
type frontTLS struct {
	mu   sync.Mutex
	url  string // https://<dns>[:4443], empty when https is off
	note string // one plain line for the owner when https is off

	local string // local group: <name>.local when the network knows this machine by it
}

// localNode is what the overlord of a local group needs of its *lannet.Node besides tailnet.Node.
type localNode interface {
	ServerTLS(page func(*tls.ClientHelloInfo) (*tls.Certificate, error)) *tls.Config
	LinkListen(net.Listener) *lannet.LinkListener
	LocalName(context.Context) string
}

// FrontURL is the https base address of this node's front door, or "" while https is off.
func (r *Runtime) FrontURL() string {
	r.ftls.mu.Lock()
	defer r.ftls.mu.Unlock()
	return r.ftls.url
}

// HTTPSNote is the owner-facing line explaining why https is off ("" when it is on or unsupported).
func (r *Runtime) HTTPSNote() string {
	r.ftls.mu.Lock()
	defer r.ftls.mu.Unlock()
	return r.ftls.note
}

var (
	frontIdleTimeout = 60 * time.Second
	frontReadTimeout = 30 * time.Second
)

// newFrontDoorServer builds a front-door HTTP server with bounded idle and read timeouts.
// WriteTimeout is intentionally unset (0) so reverse-proxied streaming frames are never cut.
func newFrontDoorServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       frontReadTimeout,
		IdleTimeout:       frontIdleTimeout,
	}
}

// serveFrontDoor serves h on the :4443 listener front (https + http redirect when the node has a certificate).
func (r *Runtime) serveFrontDoor(ctx context.Context, front net.Listener, h http.Handler) {
	if r.cfg.Local {
		r.refreshLocal(ctx)
		hs := newFrontDoorServer(localPlainHTTP(h))
		go func() { _ = hs.Serve(newSniffListener(front, r.lan.ServerTLS(r.cfg.PageCert.GetCertificate))) }()
		r.onClose(func() { _ = hs.Close() })
		return
	}
	var dns string
	var get func(*tls.ClientHelloInfo) (*tls.Certificate, error)
	if cs, ok := r.node.(tailnet.CertSource); ok {
		var err error
		if dns, get, err = cs.CertSource(ctx); err != nil {
			dns = ""
			note := "https: " + err.Error()
			if errors.Is(err, tailnet.ErrHTTPSDisabled) {
				note = tailnet.HTTPSNote
			}
			r.ftls.mu.Lock()
			r.ftls.note = note
			r.ftls.mu.Unlock()
			r.cfg.Logf("fleetd: %s (front door stays http)", note)
		}
	}
	if dns == "" {
		hs := newFrontDoorServer(h)
		go func() { _ = hs.Serve(front) }()
		r.onClose(func() { _ = hs.Close() })
		return
	}
	cfg := &tls.Config{GetCertificate: get, MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}}
	base := "https://" + dns
	if ln443, err := r.node.Listen("tcp", ":443"); err == nil {
		hs := newFrontDoorServer(redirectPages(base, h))
		go func() { _ = hs.Serve(newSniffListener(ln443, cfg)) }()
		r.onClose(func() { _ = hs.Close() })
	} else {
		base += ":" + PortFrontDoor
		r.cfg.Logf("fleetd: :443 not available (%v); https links use %s", err, base)
	}
	hs := newFrontDoorServer(redirectPages(base, h))
	go func() { _ = hs.Serve(newSniffListener(front, cfg)) }()
	r.onClose(func() { _ = hs.Close() })
	r.ftls.mu.Lock()
	r.ftls.url, r.ftls.note = base, ""
	r.ftls.mu.Unlock()
}

// refreshLocal brings the page certificate and the name of a local overlord up to date; it runs at start and every ProbeEvery.
func (r *Runtime) refreshLocal(ctx context.Context) {
	self := r.node.Self()
	if len(self.Addrs) > 0 { // none: the network is down, and Ensure would record an address change that did not happen
		if _, err := r.cfg.PageCert.Ensure(self.Addrs, time.Time{}); err != nil {
			r.cfg.Logf("fleetd: page certificate: %v", err)
		}
	}
	name := r.lan.LocalName(ctx)
	r.ftls.mu.Lock()
	r.ftls.local, r.ftls.url = name, "https://"+cmp.Or(name, self.Host)+":"+PortFrontDoor
	r.ftls.mu.Unlock()
}

// localPlainHTTP is all a local group says in the clear: the release files under /get/ (checked by their hashes), and a
// page request goes to https at the address the browser used, since it may not know the machine's name.
func localPlainHTTP(next http.Handler) http.Handler {
	refuse := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": errs.E_BAD_REQUEST})
	})
	return http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		if q.TLS != nil || q.Method == http.MethodGet && strings.HasPrefix(q.URL.Path, "/get/") {
			next.ServeHTTP(w, q)
			return
		}
		redirectPages("https://"+q.Host, refuse).ServeHTTP(w, q)
	})
}

// redirectPages sends a browser page request that arrived over plain http to the https base.
func redirectPages(base string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		if q.TLS == nil && (q.Method == http.MethodGet || q.Method == http.MethodHead) && strings.Contains(q.Header.Get("Accept"), "text/html") {
			http.Redirect(w, q, base+q.URL.RequestURI(), http.StatusPermanentRedirect)
			return
		}
		next.ServeHTTP(w, q)
	})
}

// sniffListener hands out tls.Conn for a TLS ClientHello (first byte 0x16) and the plain conn otherwise.
type sniffListener struct {
	net.Listener
	cfg  *tls.Config
	ch   chan net.Conn
	done chan struct{}
	err  error
}

func newSniffListener(ln net.Listener, cfg *tls.Config) *sniffListener {
	s := &sniffListener{Listener: ln, cfg: cfg, ch: make(chan net.Conn), done: make(chan struct{})}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				s.err = err
				close(s.done)
				return
			}
			go s.sniff(c)
		}
	}()
	return s
}

func (s *sniffListener) sniff(c net.Conn) {
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	br := bufio.NewReader(c)
	b, err := br.Peek(1)
	_ = c.SetReadDeadline(time.Time{})
	if err != nil {
		_ = c.Close()
		return
	}
	var out net.Conn = &bufConn{Conn: c, br: br}
	if b[0] == 0x16 {
		out = tls.Server(out, s.cfg)
	}
	select {
	case s.ch <- out:
	case <-s.done:
		_ = c.Close()
	}
}

func (s *sniffListener) Accept() (net.Conn, error) {
	select {
	case c := <-s.ch:
		return c, nil
	case <-s.done:
		return nil, s.err
	}
}

type bufConn struct {
	net.Conn
	br *bufio.Reader
}

func (b *bufConn) Read(p []byte) (int, error) { return b.br.Read(p) }
