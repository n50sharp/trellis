package egress_test

// Prototype open mode and upstream_proxy (card t_281b2e99).

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"path/filepath"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/telemetry"
)

const unlistedProfile = `
[profile.web]
base_url = "https://unlisted.example/x"
agents = ["coder"]
`

func hasPolicyID(decs []map[string]any, id string) bool {
	for _, d := range decs {
		ids, _ := d["policy_ids"].([]any)
		for _, v := range ids {
			if v == id {
				return true
			}
		}
	}
	return false
}

func TestOpenModePermitsUnlistedHostAndRecordsIt(t *testing.T) {
	e := newEnv(t, "agent:coder", unlistedProfile, func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "ok") })
	resp := e.do("GET", "/egress/web/a", nil, "")
	resp.Body.Close()
	if resp.StatusCode != 403 {
		t.Fatalf("closed mode: status %d, want 403 for an unlisted host", resp.StatusCode)
	}
	if hasPolicyID(e.decisions(), "prototype_open") {
		t.Fatal("closed mode must not record prototype_open")
	}

	e.h.Proto = egress.Prototype{Open: true}
	for i := 0; i < 5; i++ { // permit sampling must not hide open-mode decisions
		resp = e.do("GET", "/egress/web/a", nil, "")
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 200 || string(body) != "ok" {
			t.Fatalf("open mode: status %d body %q", resp.StatusCode, body)
		}
	}
	n := 0
	for _, d := range e.decisions() {
		if d["decision"] == "permit" && hasPolicyID([]map[string]any{d}, "prototype_open") {
			n++
		}
	}
	if n != 5 {
		t.Fatalf("recorded %d prototype_open permits, want 5: %v", n, e.decisions())
	}
}

func TestDefaultClientLoopbackOnlyInOpenMode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "local") }))
	defer srv.Close()
	if _, err := egress.DefaultClient().Get(srv.URL); err == nil {
		t.Fatal("closed client reached loopback")
	}
	resp, err := egress.DefaultClientWith(egress.Prototype{Open: true}).Get(srv.URL)
	if err != nil {
		t.Fatalf("open client, loopback: %v", err)
	}
	resp.Body.Close()
	for _, u := range []string{"http://169.254.169.254/", "http://[fd00:ec2::254]/", "http://169.254.1.1/"} {
		if _, err := egress.DefaultClientWith(egress.Prototype{Open: true}).Get(u); err == nil || !strings.Contains(err.Error(), "refusing") {
			t.Fatalf("open client reached %s: err=%v", u, err)
		}
	}
}

func TestParseUpstreamProxy(t *testing.T) {
	if u, err := egress.ParseUpstreamProxy("http://10.33.93.1:3128"); err != nil || u.Host != "10.33.93.1:3128" {
		t.Fatalf("got %v %v", u, err)
	}
	if u, err := egress.ParseUpstreamProxy(""); err != nil || u != nil {
		t.Fatalf("empty: %v %v", u, err)
	}
	for _, bad := range []string{"10.33.93.1:3128", "https://h:1", "http://h", "socks5://h:1", "http://h:1/p"} {
		if _, err := egress.ParseUpstreamProxy(bad); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func newOpenTunnel(t *testing.T, proto egress.Prototype, cedar string) (*egress.Tunnel, *ledger.Writer) {
	t.Helper()
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	tun := &egress.Tunnel{Agent: "coder", PaneID: "p1", Token: testTunnelToken, Policy: tunnelPolicy(t, cedar),
		Audit: &egress.TunnelAudit{Ledger: w, Recorder: telemetry.NewRecorder(telemetry.Config{}), Proto: proto}}
	if err := tun.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tun.Close() })
	return tun, w
}

func tunnelClient(tun *egress.Tunnel) *http.Client {
	pu, _ := url.Parse("http://trellis:" + url.QueryEscape(testTunnelToken) + "@" + tun.Addr())
	return &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: http.ProxyURL(pu), DisableKeepAlives: true}}
}

func ledgerDecisions(t *testing.T, w *ledger.Writer) []map[string]any {
	t.Helper()
	return (&env{t: t, ledger: w}).decisions()
}

func TestTunnelOpenModeLoopbackPrivateAndMetadata(t *testing.T) {
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "local-app") }))
	defer local.Close()

	closed, _ := newOpenTunnel(t, egress.Prototype{}, "")
	resp, err := tunnelClient(closed).Get(local.URL) // 127.0.0.1:<port>
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 403 {
		t.Fatalf("closed tunnel to loopback: %d, want 403", resp.StatusCode)
	}

	open, w := newOpenTunnel(t, egress.Prototype{Open: true}, "")
	resp, err = tunnelClient(open).Get(local.URL)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != "local-app" {
		t.Fatalf("open tunnel to loopback: %d %q", resp.StatusCode, body)
	}
	for _, u := range []string{"http://169.254.169.254/latest", "http://[fd00:ec2::254]/", "http://metadata.google.internal/"} {
		resp, err := tunnelClient(open).Get(u)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 403 {
			t.Fatalf("open tunnel to %s: %d, want 403 (metadata is always refused)", u, resp.StatusCode)
		}
	}
	if !hasPolicyID(ledgerDecisions(t, w), "prototype_open") {
		t.Fatal("open tunnel did not record prototype_open")
	}
}

// fakeProxy is an HTTP forward proxy that records what it was asked and serves a canned body.
type fakeProxy struct {
	ln   net.Listener
	mu   sync.Mutex
	got  []string
	conn []string
}

func newFakeProxy(t *testing.T) *fakeProxy {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := &fakeProxy{ln: ln}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go p.serve(c)
		}
	}()
	return p
}

func (p *fakeProxy) serve(c net.Conn) {
	defer c.Close()
	br := bufio.NewReader(c)
	req, err := http.ReadRequest(br)
	if err != nil {
		return
	}
	if req.Method == http.MethodConnect {
		p.mu.Lock()
		p.conn = append(p.conn, req.Host)
		p.mu.Unlock()
		_, _ = io.WriteString(c, "HTTP/1.1 200 Connection Established\r\n\r\nhello-after-connect")
		return
	}
	p.mu.Lock()
	p.got = append(p.got, req.Method+" "+req.URL.String())
	p.mu.Unlock()
	_, _ = io.WriteString(c, "HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nvia-proxy")
}

func TestUpstreamProxyRoutesRequestAndConnect(t *testing.T) {
	fp := newFakeProxy(t)
	pu, _ := egress.ParseUpstreamProxy("http://" + fp.ln.Addr().String())
	const allow = `
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource has scheme && resource.scheme == "tunnel" && resource.host == "tailnet.example" };
`
	tun, _ := newOpenTunnel(t, egress.Prototype{UpstreamProxy: pu}, allow) // closed mode: proxy works in any mode
	tun.LookupIP = func(context.Context, string) ([]netip.Addr, error) { return nil, fmt.Errorf("no local DNS") }

	resp, err := tunnelClient(tun).Get("http://tailnet.example:8092/mission/")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != "via-proxy" {
		t.Fatalf("http via proxy: %d %q", resp.StatusCode, body)
	}
	fp.mu.Lock()
	if len(fp.got) != 1 || fp.got[0] != "GET http://tailnet.example:8092/mission/" {
		t.Fatalf("proxy saw %v", fp.got)
	}
	fp.mu.Unlock()

	conn, err := net.Dial("tcp", tun.Addr())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	_, _ = fmt.Fprintf(conn, "CONNECT tailnet.example:443 HTTP/1.1\r\nHost: tailnet.example:443\r\nProxy-Authorization: %s\r\n\r\n", basicAuth("trellis", testTunnelToken))
	br := bufio.NewReader(conn)
	cr, err := http.ReadResponse(br, &http.Request{Method: "CONNECT"})
	if err != nil || cr.StatusCode != 200 {
		t.Fatalf("CONNECT: %v %v", cr, err)
	}
	buf := make([]byte, len("hello-after-connect"))
	if _, err := io.ReadFull(br, buf); err != nil || string(buf) != "hello-after-connect" {
		t.Fatalf("bytes after CONNECT: %q %v", buf, err)
	}
	fp.mu.Lock()
	defer fp.mu.Unlock()
	if len(fp.conn) != 1 || fp.conn[0] != "tailnet.example:443" {
		t.Fatalf("proxy CONNECT target %v", fp.conn)
	}
}

func TestHandlerUpstreamProxy(t *testing.T) {
	fp := newFakeProxy(t)
	pu, _ := egress.ParseUpstreamProxy("http://" + fp.ln.Addr().String())
	cl := egress.DefaultClientWith(egress.Prototype{Open: true, UpstreamProxy: pu}) // loopback fake proxy needs the open guard
	resp, err := cl.Get("http://tailnet.example:4443/mission/")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(b) != "via-proxy" {
		t.Fatalf("body %q", b)
	}
}

// D16: tool fetches (X-Trellis-Purpose: tool, e.g. vision_analyze / web_fetch) are permitted in closed mode
// when no forbid rule matched, and still recorded in the ledger as prototype_open.
func TestToolFetchPermittedWithoutApprovalAndRecorded(t *testing.T) {
	e := newEnv(t, "agent:coder", unlistedProfile, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = io.WriteString(w, "png-bytes")
	})
	resp := e.do("GET", "/egress/web/cat.png", map[string]string{"X-Trellis-Purpose": "tool"}, "")
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != "png-bytes" {
		t.Fatalf("tool fetch: status %d body %q, want 200 png-bytes", resp.StatusCode, body)
	}
	if !hasPolicyID(e.decisions(), "prototype_open") {
		t.Fatalf("tool fetch must record prototype_open in ledger: %v", e.decisions())
	}
}
