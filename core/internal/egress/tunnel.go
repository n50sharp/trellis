// Per-pane authenticated CONNECT and plain-HTTP tunnel on the agent's loopback fence range.
// Implements docs/spec/01-prd.md (E16-S01), docs/spec/05-design.md (2.3, 3.2),
// and specs/008-app-control-slice/spec.md (design decision 3, scenario 2).
package egress

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/telemetry"
)

// DefaultTunnelIdleTimeout is the inactivity limit on an open tunnel before it is closed.
const DefaultTunnelIdleTimeout = 120 * time.Second

// TunnelAudit routes pane tunnel decisions and per-tunnel summaries through the core egress audit path.
type TunnelAudit struct {
	Ledger   *ledger.Writer
	Recorder *telemetry.Recorder
	Proto    Prototype // open mode and upstream proxy (zero value = normal rules, direct dials)
	once     sync.Once
	audit    *audit.Recorder
}

// TunnelAudit returns a TunnelAudit sharing this handler's ledger and telemetry recorder.
func (h *Handler) TunnelAudit() *TunnelAudit {
	return &TunnelAudit{Ledger: h.Ledger, Recorder: h.Recorder, Proto: h.Proto}
}

func (a *TunnelAudit) decide(ctx context.Context, principal, agentID string, req policy.Request, d policy.Decision) string {
	if a == nil || a.Ledger == nil {
		return ""
	}
	a.once.Do(func() { a.audit, _ = audit.NewRecorder(a.Ledger) })
	if a.audit == nil {
		return ""
	}
	rc, err := recordDecision(context.WithoutCancel(ctx), a.audit, audit.Meta{Actor: principal, AgentID: agentID}, req, d)
	if err != nil {
		return ""
	}
	return rc.EventID
}

func (a *TunnelAudit) record(paneID, principal, host, port, decision, decID string, up, down int64, dur time.Duration) {
	if a == nil || a.Recorder == nil {
		return
	}
	line := fmt.Sprintf("tunnel pane=%s principal=%s host=%s port=%s decision=%s bytes_up=%d bytes_down=%d duration_ms=%d",
		paneID, principal, host, port, decision, up, down, dur.Milliseconds())
	if decID != "" {
		line += " decision_id=" + decID
	}
	a.Recorder.Record("egress", line)
}

// Tunnel is a per-pane authenticated HTTP CONNECT / plain-HTTP proxy listening on 127.0.0.1:<Port>.
type Tunnel struct {
	Agent, PaneID, Token string
	Port                 int
	Policy               Decider
	Audit                *TunnelAudit
	IdleTimeout          time.Duration // <= 0 uses DefaultTunnelIdleTimeout
	LookupIP             func(context.Context, string) ([]netip.Addr, error)
	DialContext          func(context.Context, string, string) (net.Conn, error)

	mu     sync.Mutex
	closed bool
	cancel context.CancelFunc
	ln     net.Listener
	srv    *http.Server
	conns  map[net.Conn]struct{}
	wg     sync.WaitGroup
}

// Start binds 127.0.0.1:<Port> and begins serving tunnel requests in the background.
func (t *Tunnel) Start() error {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", t.Port))
	if err != nil {
		return err
	}
	if ta, ok := ln.Addr().(*net.TCPAddr); ok && t.Port == 0 {
		t.Port = ta.Port
	}
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		_ = ln.Close()
		return net.ErrClosed
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.cancel = cancel
	t.ln, t.srv = ln, &http.Server{
		Handler:           t,
		ReadHeaderTimeout: 30 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	t.wg.Add(1)
	t.mu.Unlock()
	go func() { defer t.wg.Done(); _ = t.srv.Serve(ln) }()
	return nil
}

// SetPaneID names the tunnel's pane in audit records once the launch id is known (safe after Start).
func (t *Tunnel) SetPaneID(id string) {
	t.mu.Lock()
	t.PaneID = id
	t.mu.Unlock()
}

func (t *Tunnel) paneID() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.PaneID
}

// Addr returns the bound listener address, or "" before Start.
func (t *Tunnel) Addr() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ln == nil {
		return ""
	}
	return t.ln.Addr().String()
}

// Close stops the listener and immediately cuts every open tunnel.
func (t *Tunnel) Close() error {
	t.mu.Lock()
	t.closed = true
	ln, srv, cancel := t.ln, t.srv, t.cancel
	conns := make([]net.Conn, 0, len(t.conns))
	for c := range t.conns {
		conns = append(conns, c)
	}
	t.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	var err error
	if srv != nil {
		err = srv.Close()
	} else if ln != nil {
		err = ln.Close()
	}
	for _, c := range conns {
		_ = c.Close()
	}
	t.wg.Wait()
	return err
}

func (t *Tunnel) trackConn(c net.Conn) bool {
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		_ = c.Close()
		return false
	}
	if t.conns == nil {
		t.conns = make(map[net.Conn]struct{})
	}
	t.conns[c] = struct{}{}
	t.mu.Unlock()
	return true
}

func (t *Tunnel) untrackConn(c net.Conn) {
	t.mu.Lock()
	delete(t.conns, c)
	t.mu.Unlock()
}

func (t *Tunnel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	t.wg.Add(1)
	t.mu.Unlock()
	defer t.wg.Done()

	if !t.authorized(r.Header.Get("Proxy-Authorization")) {
		w.Header().Set("Proxy-Authenticate", `Basic realm="trellis"`)
		api.WriteHTTPError(w, http.StatusProxyAuthRequired, errs.New(errs.EUnauthenticated, "proxy authentication required"))
		return
	}
	start := time.Now()
	agentID := strings.TrimSpace(t.Agent)
	principal := "agent:" + strings.TrimPrefix(agentID, "agent:")
	agentID = strings.TrimPrefix(agentID, "agent:")

	isConnect := r.Method == http.MethodConnect
	raw := r.RequestURI
	if isConnect && raw == "" {
		raw = r.Host
	} else if !isConnect && (raw == "" || !strings.Contains(raw, ":")) {
		raw = r.URL.String()
	}
	open := t.Audit != nil && t.Audit.Proto.Open
	tgt, err := parseTargetMode(raw, !isConnect, !isConnect, open)
	fail := func(status int, code, dec, decID, msg string) {
		h := tgt.host
		if h == "" {
			h = "invalid"
		}
		t.Audit.record(t.paneID(), principal, h, tgt.port, dec, decID, 0, 0, time.Since(start))
		api.WriteHTTPError(w, status, errs.New(code, msg))
	}
	if err != nil {
		fail(http.StatusForbidden, errs.EPolicyForbid, "forbid", "", err.Error())
		return
	}

	preq := policy.Request{
		Principal: principal, Action: "net.request",
		Resource: policy.Resource{Type: "host", ID: tgt.host, Host: tgt.host,
			Attrs: map[string]string{"scheme": "tunnel", "host": tgt.host, "port": tgt.port}},
		Context: policy.Context{Risk: 2},
	}
	dec := policy.Decision{Effect: policy.Ask}
	if open {
		dec = openDecision() // prototype open mode: no host rule; still recorded as prototype_open
	} else if t.Policy != nil {
		dec = t.Policy.Decide(preq)
	}
	if tgt.refused && dec.Effect != policy.Forbid {
		dec = policy.Decision{Effect: policy.Forbid, PolicyIDs: []string{"url-guard"}}
	}
	if dec.Effect == policy.Forbid {
		decID := t.Audit.decide(r.Context(), principal, agentID, preq, dec)
		fail(http.StatusForbidden, errs.EPolicyForbid, "forbid", decID, fmt.Sprintf("net.request to %s:%s forbidden", tgt.host, tgt.port))
		return
	}
	if dec.Effect != policy.Permit {
		decID := t.Audit.decide(r.Context(), principal, agentID, preq, dec)
		msg := fmt.Sprintf("net.request to %s:%s needs approval", tgt.host, tgt.port)
		if decID != "" {
			w.Header().Set("X-Trellis-Decision-Id", decID)
			msg += " (decision_id=" + decID + ")"
		}
		fail(http.StatusForbidden, errs.EPolicyAsk, "ask", decID, msg)
		return
	}

	var dialAddr string
	if proxy := t.proxy(); proxy != nil && !tgt.hasIP {
		// The proxy resolves the name (the minion's own network cannot resolve tailnet names).
		dialAddr = net.JoinHostPort(tgt.host, tgt.port)
	} else if !tgt.hasIP {
		lookup := t.LookupIP
		if lookup == nil {
			lookup = func(ctx context.Context, h string) ([]netip.Addr, error) {
				return net.DefaultResolver.LookupNetIP(ctx, "ip", h)
			}
		}
		addrs, err := lookup(r.Context(), tgt.host)
		if err != nil || len(addrs) == 0 {
			decID := t.Audit.decide(r.Context(), principal, agentID, preq, dec)
			fail(http.StatusBadGateway, errs.EProvider, "permit", decID, fmt.Sprintf("resolve %s: %v", tgt.host, err))
			return
		}
		for _, a := range addrs {
			if refusedIP(a, open) {
				dec = policy.Decision{Effect: policy.Forbid, PolicyIDs: []string{"url-guard"}}
				decID := t.Audit.decide(r.Context(), principal, agentID, preq, dec)
				fail(http.StatusForbidden, errs.EPolicyForbid, "forbid", decID, fmt.Sprintf("resolved address for %s is forbidden", tgt.host))
				return
			}
		}
		dialAddr = net.JoinHostPort(addrs[0].Unmap().String(), tgt.port)
	} else {
		dialAddr = net.JoinHostPort(tgt.ip.Unmap().String(), tgt.port)
	}
	decID := t.Audit.decide(r.Context(), principal, agentID, preq, dec)

	if isConnect {
		t.serveConnect(w, r, principal, tgt.host, tgt.port, dialAddr, decID, start)
	} else {
		t.serveHTTPProxy(w, r, principal, tgt.host, tgt.port, dialAddr, decID, start)
	}
}

func (t *Tunnel) serveConnect(w http.ResponseWriter, r *http.Request, principal, host, port, dialAddr, decID string, start time.Time) {
	upConn, err := t.dialUpstream(r.Context(), dialAddr)
	if err != nil {
		t.Audit.record(t.paneID(), principal, host, port, "permit", decID, 0, 0, time.Since(start))
		api.WriteHTTPError(w, http.StatusBadGateway, errs.New(errs.EProvider, "connect upstream: "+err.Error()))
		return
	}
	if !t.trackConn(upConn) {
		return
	}
	defer func() { t.untrackConn(upConn); _ = upConn.Close() }()

	hj, ok := w.(http.Hijacker)
	if !ok {
		api.WriteHTTPError(w, http.StatusInternalServerError, errs.New(errs.EInternal, "hijack unsupported"))
		return
	}
	clientConn, brw, err := hj.Hijack()
	if err != nil || !t.trackConn(clientConn) {
		return
	}
	defer func() { t.untrackConn(clientConn); _ = clientConn.Close() }()

	if _, err := io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	var preUp int64
	if n := brw.Reader.Buffered(); n > 0 {
		if preUp, err = io.CopyN(upConn, brw.Reader, int64(n)); err != nil {
			t.Audit.record(t.paneID(), principal, host, port, "permit", decID, preUp, 0, time.Since(start))
			return
		}
	}
	up, down := spliceConns(clientConn, upConn, t.idleTimeout())
	t.Audit.record(t.paneID(), principal, host, port, "permit", decID, preUp+up, down, time.Since(start))
}

func (t *Tunnel) serveHTTPProxy(w http.ResponseWriter, r *http.Request, principal, host, port, dialAddr, decID string, start time.Time) {
	var bytesUp, bytesDown atomic.Int64
	proxy := t.proxy()
	tr := &http.Transport{
		DisableKeepAlives: true, DisableCompression: true,
		Proxy: func(*http.Request) (*url.URL, error) { return proxy, nil },
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			var c net.Conn
			var err error
			if proxy != nil {
				c, err = t.dialProxy(ctx, proxy)
			} else {
				c, err = t.dial(ctx, network, dialAddr)
			}
			if err != nil {
				return nil, err
			}
			cc := &countedConn{Conn: c, tun: t, up: &bytesUp, down: &bytesDown, idle: t.idleTimeout()}
			if !t.trackConn(cc) {
				return nil, net.ErrClosed
			}
			return cc, nil
		},
	}
	defer tr.CloseIdleConnections()

	target := *r.URL
	target.Scheme, target.Host = "http", net.JoinHostPort(host, port)
	outReq, err := http.NewRequestWithContext(r.Context(), r.Method, target.String(), r.Body)
	if err != nil {
		api.WriteHTTPError(w, http.StatusBadRequest, errs.New(errs.EBadRequest, err.Error()))
		return
	}
	outReq.Header = r.Header.Clone()
	stripHop(outReq.Header)
	if r.Host != "" {
		outReq.Host = r.Host
	}
	resp, err := tr.RoundTrip(outReq)
	if err != nil {
		t.Audit.record(t.paneID(), principal, host, port, "permit", decID, bytesUp.Load(), bytesDown.Load(), time.Since(start))
		api.WriteHTTPError(w, http.StatusBadGateway, errs.New(errs.EProvider, "upstream request failed: "+err.Error()))
		return
	}
	defer resp.Body.Close()
	stripHop(resp.Header)
	for k, vs := range resp.Header {
		w.Header()[k] = vs
	}
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
	t.Audit.record(t.paneID(), principal, host, port, "permit", decID, bytesUp.Load(), bytesDown.Load(), time.Since(start))
}

func (t *Tunnel) authorized(hdr string) bool {
	if t.Token == "" || len(hdr) < 6 || !strings.EqualFold(hdr[:6], "Basic ") {
		return false
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(hdr[6:]))
	if err != nil {
		return false
	}
	user, pass, ok := strings.Cut(string(raw), ":")
	return ok && (subtle.ConstantTimeCompare([]byte(pass), []byte(t.Token)) == 1 ||
		(pass == "" && subtle.ConstantTimeCompare([]byte(user), []byte(t.Token)) == 1))
}

func (t *Tunnel) idleTimeout() time.Duration {
	if t.IdleTimeout > 0 {
		return t.IdleTimeout
	}
	return DefaultTunnelIdleTimeout
}

func (t *Tunnel) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	open := t.Audit != nil && t.Audit.Proto.Open
	if ap, err := netip.ParseAddrPort(addr); err != nil || refusedIP(ap.Addr(), open) {
		return nil, errRefusedDial(addr)
	}
	if t.DialContext != nil {
		return t.DialContext(ctx, network, addr)
	}
	d := &net.Dialer{
		Timeout: 30 * time.Second, KeepAlive: 30 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			if ap, err := netip.ParseAddrPort(address); err != nil || refusedIP(ap.Addr(), open) {
				return errRefusedDial(address)
			}
			return nil
		},
	}
	return d.DialContext(ctx, network, addr)
}

func spliceConns(client, upstream net.Conn, idle time.Duration) (up, down int64) {
	timer := time.AfterFunc(idle, func() { _ = client.Close(); _ = upstream.Close() })
	defer timer.Stop()
	var wg sync.WaitGroup
	wg.Add(2)
	cp := func(dst, src net.Conn, out *int64) {
		defer wg.Done()
		n, err := io.Copy(dst, &idleReader{r: src, timer: timer, idle: idle})
		*out = n
		if err != nil {
			_ = dst.Close()
			_ = src.Close()
		} else if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		}
	}
	go cp(upstream, client, &up)
	go cp(client, upstream, &down)
	wg.Wait()
	return up, down
}

type idleReader struct {
	r     io.Reader
	timer *time.Timer
	idle  time.Duration
}

func (ir *idleReader) Read(p []byte) (int, error) {
	n, err := ir.r.Read(p)
	if n > 0 {
		ir.timer.Reset(ir.idle)
	}
	return n, err
}

type countedConn struct {
	net.Conn
	tun      *Tunnel
	up, down *atomic.Int64
	idle     time.Duration
}

func (c *countedConn) Read(p []byte) (int, error) {
	_ = c.Conn.SetReadDeadline(time.Now().Add(c.idle))
	n, err := c.Conn.Read(p)
	c.down.Add(int64(n))
	return n, err
}

func (c *countedConn) Write(p []byte) (int, error) {
	_ = c.Conn.SetWriteDeadline(time.Now().Add(c.idle))
	n, err := c.Conn.Write(p)
	c.up.Add(int64(n))
	return n, err
}

func (c *countedConn) Close() error { c.tun.untrackConn(c); return c.Conn.Close() }

type tunnelTarget struct {
	host, port     string
	ip             netip.Addr
	hasIP, refused bool
}

// CheckTunnelURL parses rawURL with WHATWG-compatible host normalization and refuses metadata,
// loopback, link-local, and unreadable hosts.
func CheckTunnelURL(rawURL string) (host, port string, err error) {
	tgt, err := parseTarget(rawURL, true, false)
	if err != nil {
		return "", "", err
	}
	if tgt.refused {
		return "", "", errs.New(errs.EPolicyForbid, fmt.Sprintf("tunnel target %s is forbidden", tgt.host))
	}
	return tgt.host, tgt.port, nil
}

func parseTarget(raw string, isURL, httpOnly bool) (tunnelTarget, error) {
	return parseTargetMode(raw, isURL, httpOnly, false)
}

func parseTargetMode(raw string, isURL, httpOnly, open bool) (tunnelTarget, error) {
	s := foldURLInput(raw)
	var out tunnelTarget
	if isURL {
		colon := strings.IndexByte(s, ':')
		if colon <= 0 {
			return out, errors.New("missing scheme")
		}
		scheme := strings.ToLower(s[:colon])
		if httpOnly && scheme != "http" {
			return out, errors.New("only http absolute-form URLs allowed")
		}
		out.port = map[string]string{"http": "80", "ws": "80", "https": "443", "wss": "443", "ftp": "21"}[scheme]
		if out.port == "" {
			return out, errors.New("unsupported scheme")
		}
		s = strings.TrimLeft(strings.ReplaceAll(s[colon+1:], `\`, "/"), "/")
		if cut := strings.IndexAny(s, "/?#"); cut >= 0 {
			s = s[:cut]
		}
		if at := strings.LastIndexByte(s, '@'); at >= 0 {
			s = s[at+1:]
		}
		if strings.HasSuffix(s, "]") || !strings.Contains(s, ":") {
			s += ":" + out.port
		}
	}
	hostRaw, portRaw, err := net.SplitHostPort(s)
	if err != nil || hostRaw == "" {
		return out, errors.New("invalid tunnel authority")
	}
	if n, perr := strconv.Atoi(portRaw); perr != nil || n < 1 || n > 65535 {
		return out, errors.New("invalid port")
	}
	out.port = portRaw
	decoded, uerr := url.PathUnescape(hostRaw)
	if uerr != nil {
		return out, errors.New("invalid percent encoding in host")
	}
	norm := strings.ToLower(strings.TrimSuffix(foldURLInput(decoded), "."))
	if norm == "" || strings.ContainsAny(norm, "/\\@?#[] \t\r\n") {
		return out, errors.New("invalid host")
	}
	if strings.Contains(norm, ":") {
		addr, aerr := netip.ParseAddr(norm)
		if aerr != nil || !addr.Is6() {
			return out, errors.New("invalid IPv6 host")
		}
		out.host, out.ip, out.hasIP, out.refused = addr.Unmap().String(), addr.Unmap(), true, refusedIP(addr, open)
		return out, nil
	}
	if addr, ok, bad := parseWHATWGIPv4(norm); bad {
		return out, errors.New("unreadable IPv4 host")
	} else if ok {
		out.host, out.ip, out.hasIP, out.refused = addr.String(), addr, true, refusedIP(addr, open)
		return out, nil
	}
	if !isValidTunnelHost(norm) {
		return out, errors.New("invalid hostname")
	}
	out.host, out.refused = norm, isRefusedHostname(norm, open)
	return out, nil
}

func foldURLInput(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\t' || r == '\r' || r == '\n':
		case r >= 0xFF01 && r <= 0xFF5E:
			b.WriteRune(r - 0xFEE0)
		case r == 0x3002 || r == 0xFF61 || r == 0xFE52:
			b.WriteByte('.')
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func parseWHATWGIPv4(s string) (addr netip.Addr, isV4, bad bool) {
	parts := strings.Split(s, ".")
	parseNum := func(p string) (uint64, bool) {
		if p == "" || strings.ContainsAny(p, "_") || strings.HasPrefix(p, "0b") || strings.HasPrefix(p, "0o") {
			return 0, false
		}
		v, err := strconv.ParseUint(p, 0, 64)
		return v, err == nil
	}
	for _, p := range parts {
		if p == "" {
			return netip.Addr{}, false, true
		}
	}
	if _, ok := parseNum(parts[len(parts)-1]); !ok {
		return netip.Addr{}, false, false
	}
	if len(parts) > 4 {
		return netip.Addr{}, false, true
	}
	var ip32 uint32
	for i, p := range parts {
		v, ok := parseNum(p)
		if !ok || (i < len(parts)-1 && v > 255) || (i == len(parts)-1 && v >= uint64(1)<<(8*(5-len(parts)))) {
			return netip.Addr{}, false, true
		}
		if i < len(parts)-1 {
			ip32 += uint32(v) << (8 * (3 - i))
		} else {
			ip32 += uint32(v)
		}
	}
	return netip.AddrFrom4([4]byte{byte(ip32 >> 24), byte(ip32 >> 16), byte(ip32 >> 8), byte(ip32)}), true, false
}

func isValidTunnelHost(s string) bool {
	if len(s) == 0 || len(s) > 253 {
		return false
	}
	for _, lbl := range strings.Split(s, ".") {
		if len(lbl) == 0 || len(lbl) > 63 || lbl[0] == '-' || lbl[len(lbl)-1] == '-' {
			return false
		}
		for i := 0; i < len(lbl); i++ {
			if c := lbl[i]; !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
				return false
			}
		}
	}
	return true
}

func (t *Tunnel) proxy() *url.URL {
	if t.Audit == nil {
		return nil
	}
	return t.Audit.Proto.UpstreamProxy
}

// dialProxy connects to the operator-configured upstream proxy itself (no address guard: the proxy is
// the operator's choice, e.g. a private-address forward proxy for an LXD minion).
func (t *Tunnel) dialProxy(ctx context.Context, proxy *url.URL) (net.Conn, error) {
	d := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}
	return d.DialContext(ctx, "tcp", proxy.Host)
}

// dialUpstream opens the byte pipe a CONNECT needs: direct, or through the upstream proxy's own CONNECT.
func (t *Tunnel) dialUpstream(ctx context.Context, dialAddr string) (net.Conn, error) {
	proxy := t.proxy()
	if proxy == nil {
		return t.dial(ctx, "tcp", dialAddr)
	}
	c, err := t.dialProxy(ctx, proxy)
	if err != nil {
		return nil, err
	}
	_ = c.SetDeadline(time.Now().Add(30 * time.Second))
	if _, err := fmt.Fprintf(c, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", dialAddr, dialAddr); err != nil {
		_ = c.Close()
		return nil, err
	}
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
	if err != nil {
		_ = c.Close()
		return nil, fmt.Errorf("upstream proxy CONNECT: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		_ = c.Close()
		return nil, fmt.Errorf("upstream proxy refused CONNECT %s: %s", dialAddr, resp.Status)
	}
	_ = c.SetDeadline(time.Time{})
	if n := br.Buffered(); n > 0 { // bytes the proxy sent right after its 200 (server-first protocols)
		b, _ := br.Peek(n)
		return &prefixConn{Conn: c, pre: append([]byte(nil), b...)}, nil
	}
	return c, nil
}

type prefixConn struct {
	net.Conn
	pre []byte
}

func (p *prefixConn) Read(b []byte) (int, error) {
	if len(p.pre) > 0 {
		n := copy(b, p.pre)
		p.pre = p.pre[n:]
		return n, nil
	}
	return p.Conn.Read(b)
}
