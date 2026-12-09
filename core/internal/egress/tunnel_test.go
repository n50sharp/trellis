package egress_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/telemetry"
)

const testTunnelToken = "pane-tok-0123456789abcdef"

func tunnelPolicy(t *testing.T, cedarSrc string) *policy.Engine {
	t.Helper()
	if cedarSrc == "" {
		return testEngine(t)
	}
	schemaBytes, err := os.ReadFile(filepath.Join("..", "..", "..", "policy", "schema.cedarschema"))
	if err != nil {
		t.Fatal(err)
	}
	defaultBytes, err := os.ReadFile(filepath.Join("..", "..", "..", "policy", "default.cedar"))
	if err != nil {
		t.Fatal(err)
	}
	e, err := policy.NewEngine(policy.Bundle{
		Version:  "test-tunnel",
		Schema:   schemaBytes,
		Policies: append(defaultBytes, []byte("\n"+cedarSrc)...),
	})
	if err != nil {
		t.Fatal(err)
	}
	return e
}

type tunnelHarness struct {
	t        *testing.T
	upstream *httptest.Server
	hits     atomic.Int64
	ledger   *ledger.Writer
	rec      *telemetry.Recorder
	tun      *egress.Tunnel
}

func newTunnelHarness(t *testing.T, cedarExtra string, tlsUpstream bool, upHandler http.HandlerFunc) *tunnelHarness {
	t.Helper()
	h := &tunnelHarness{t: t}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.hits.Add(1)
		if upHandler != nil {
			upHandler(w, r)
			return
		}
		_, _ = io.WriteString(w, "ok:"+r.Method+":"+r.URL.RequestURI())
	})
	if tlsUpstream {
		h.upstream = httptest.NewTLSServer(handler)
	} else {
		h.upstream = httptest.NewServer(handler)
	}
	t.Cleanup(h.upstream.Close)

	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	h.ledger = w
	h.rec = telemetry.NewRecorder(telemetry.Config{})

	upAddr := h.upstream.Listener.Addr().String()
	h.tun = &egress.Tunnel{
		Agent:  "coder",
		PaneID: "pane-1",
		Port:   0,
		Token:  testTunnelToken,
		Policy: tunnelPolicy(t, cedarExtra),
		Audit:  &egress.TunnelAudit{Ledger: w, Recorder: h.rec},
		LookupIP: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, upAddr)
		},
	}
	if err := h.tun.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = h.tun.Close() })
	return h
}

func (h *tunnelHarness) ledgerDecisions() []struct {
	EventID string
	Payload map[string]any
} {
	h.t.Helper()
	evs, err := h.ledger.Read(0, 500)
	if err != nil {
		h.t.Fatal(err)
	}
	var out []struct {
		EventID string
		Payload map[string]any
	}
	for _, ev := range evs {
		if ev.Kind != "policy_decision" {
			continue
		}
		var p map[string]any
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			h.t.Fatal(err)
		}
		out = append(out, struct {
			EventID string
			Payload map[string]any
		}{ev.EventID, p})
	}
	return out
}

func (h *tunnelHarness) egressTelemetry() []telemetry.Entry {
	h.t.Helper()
	var out []telemetry.Entry
	for _, e := range h.rec.Snapshot() {
		if e.Source == "egress" {
			out = append(out, e)
		}
	}
	return out
}

func basicAuth(user, pass string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass))
}

func rawProxyReq(t *testing.T, addr, reqLine string, headers map[string]string) (int, http.Header, string) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	var sb strings.Builder
	sb.WriteString(reqLine + "\r\n")
	if _, ok := headers["Host"]; !ok {
		sb.WriteString("Host: proxy\r\n")
	}
	for k, v := range headers {
		sb.WriteString(k + ": " + v + "\r\n")
	}
	sb.WriteString("Connection: close\r\n\r\n")
	if _, err := io.WriteString(conn, sb.String()); err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: "GET"})
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, resp.Header, string(body)
}

func TestTunnelAllowedRoundTripAndAudit(t *testing.T) {
	const allowShop = `
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource has scheme && resource.scheme == "tunnel" && resource.host == "shop.example" };
`
	// 1. CONNECT with TLS upstream (no TLS interception).
	h := newTunnelHarness(t, allowShop, true, func(w http.ResponseWriter, r *http.Request) {
		_, _ = fmt.Fprintf(w, "hello-tls:%s:%s", r.URL.Path, r.URL.RawQuery)
	})
	proxyURL, _ := url.Parse("http://trellis:" + url.QueryEscape(testTunnelToken) + "@" + h.tun.Addr())
	pool := x509.NewCertPool()
	pool.AddCert(h.upstream.Certificate())
	client := &http.Client{
		Transport: &http.Transport{
			Proxy:           http.ProxyURL(proxyURL),
			TLSClientConfig: &tls.Config{RootCAs: pool, ServerName: "example.com"},
		},
	}
	resp, err := client.Get("https://shop.example:8443/orders/42?secret=keep-out")
	if err != nil {
		t.Fatalf("CONNECT GET: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != "hello-tls:/orders/42:secret=keep-out" {
		t.Fatalf("CONNECT response status=%d body=%q", resp.StatusCode, body)
	}
	if h.hits.Load() != 1 {
		t.Fatalf("upstream hits = %d, want 1", h.hits.Load())
	}

	// Close idle conns so the CONNECT splice finishes and writes its audit record.
	client.CloseIdleConnections()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && len(h.egressTelemetry()) == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	entries := h.egressTelemetry()
	if len(entries) != 1 {
		t.Fatalf("telemetry entries = %d, want 1: %+v", len(entries), entries)
	}
	line := entries[0].Text
	for _, want := range []string{"host=shop.example", "port=8443", "decision=permit", "bytes_up=", "bytes_down=", "duration_ms="} {
		if !strings.Contains(line, want) {
			t.Fatalf("telemetry %q missing %q", line, want)
		}
	}
	if strings.Contains(line, "bytes_up=0 ") || strings.Contains(line, "bytes_down=0 ") {
		t.Fatalf("expected non-zero byte counts in %q", line)
	}
	for _, forbidden := range []string{"/orders/42", "secret", "keep-out", testTunnelToken} {
		if strings.Contains(line, forbidden) {
			t.Fatalf("telemetry leaked %q in %q", forbidden, line)
		}
	}

	// 2. Absolute-form plain HTTP request (with path and query that must never be audited).
	h2 := newTunnelHarness(t, allowShop, false, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Proxy-Authorization") != "" {
			t.Errorf("upstream saw Proxy-Authorization header")
		}
		_, _ = fmt.Fprintf(w, "plain:%s?%s", r.URL.Path, r.URL.RawQuery)
	})
	proxyURL2, _ := url.Parse("http://pane-1:" + testTunnelToken + "@" + h2.tun.Addr())
	client2 := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL2)}}
	resp2, err := client2.Get("http://shop.example/private/path?token=topsecret123")
	if err != nil {
		t.Fatalf("plain HTTP GET: %v", err)
	}
	body2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != 200 || string(body2) != "plain:/private/path?token=topsecret123" {
		t.Fatalf("plain response status=%d body=%q", resp2.StatusCode, body2)
	}
	entries2 := h2.egressTelemetry()
	if len(entries2) != 1 {
		t.Fatalf("plain telemetry entries = %d, want 1", len(entries2))
	}
	if strings.Contains(entries2[0].Text, "/private/path") || strings.Contains(entries2[0].Text, "topsecret123") {
		t.Fatalf("plain telemetry leaked path/query: %q", entries2[0].Text)
	}
	if !strings.Contains(entries2[0].Text, "host=shop.example") || !strings.Contains(entries2[0].Text, "port=80") {
		t.Fatalf("plain telemetry missing host/port: %q", entries2[0].Text)
	}
	decs := h2.ledgerDecisions()
	if len(decs) != 1 {
		t.Fatalf("ledger decisions = %d, want 1", len(decs))
	}
	rawDec, _ := json.Marshal(decs[0].Payload)
	if strings.Contains(string(rawDec), "/private/path") || strings.Contains(string(rawDec), "topsecret123") {
		t.Fatalf("ledger decision leaked path/query: %s", rawDec)
	}
}

func TestTunnelAuth407(t *testing.T) {
	h := newTunnelHarness(t, "", false, nil)
	cases := []struct {
		name string
		hdr  map[string]string
	}{
		{"missing", nil},
		{"wrong_token", map[string]string{"Proxy-Authorization": basicAuth("pane-1", "wrong-token")}},
		{"bad_scheme", map[string]string{"Proxy-Authorization": "Bearer " + testTunnelToken}},
		{"bad_base64", map[string]string{"Proxy-Authorization": "Basic !!!"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			status, hdr, _ := rawProxyReq(t, h.tun.Addr(), "CONNECT shop.example:443 HTTP/1.1", tc.hdr)
			if status != http.StatusProxyAuthRequired {
				t.Fatalf("status=%d, want 407", status)
			}
			if !strings.Contains(hdr.Get("Proxy-Authenticate"), "Basic") {
				t.Fatalf("Proxy-Authenticate=%q, want Basic realm", hdr.Get("Proxy-Authenticate"))
			}
		})
	}
	// Empty token on tunnel fails closed with 407 even if client sends empty Basic auth.
	h.tun.Token = ""
	status, _, _ := rawProxyReq(t, h.tun.Addr(), "CONNECT shop.example:443 HTTP/1.1", map[string]string{
		"Proxy-Authorization": basicAuth("", ""),
	})
	if status != http.StatusProxyAuthRequired {
		t.Fatalf("empty token status=%d, want 407", status)
	}
	if h.hits.Load() != 0 {
		t.Fatalf("upstream hit on 407")
	}
}

func TestTunnelPolicyDeniedForbidAndAskWithDecisionID(t *testing.T) {
	h := newTunnelHarness(t, "", false, nil)
	authHdr := map[string]string{"Proxy-Authorization": basicAuth("pane-1", testTunnelToken)}

	// 1. Panes may open any website (owner 2026-11-24: no approved-site list): the CONNECT is permitted and the
	// decision is ledgered as permit with host and port only.
	status, _, body := rawProxyReq(t, h.tun.Addr(), "CONNECT any-site.example:443 HTTP/1.1", authHdr)
	if status != http.StatusOK {
		t.Fatalf("any-site status=%d body=%s, want 200", status, body)
	}
	decs := h.ledgerDecisions()
	if len(decs) != 1 || decs[0].Payload["decision"] != "permit" {
		t.Fatalf("ledger decisions=%+v, want 1 permit", decs)
	}
	var errResp struct {
		Error errs.Error `json:"error"`
	}

	// 2. Metadata / loopback -> 403 E_POLICY_FORBID.
	status2, _, body2 := rawProxyReq(t, h.tun.Addr(), "CONNECT 169.254.169.254:80 HTTP/1.1", authHdr)
	if status2 != http.StatusForbidden {
		t.Fatalf("forbid status=%d body=%s, want 403", status2, body2)
	}
	if err := json.Unmarshal([]byte(body2), &errResp); err != nil {
		t.Fatalf("decode forbid body: %v", err)
	}
	if errResp.Error.Code != errs.EPolicyForbid {
		t.Fatalf("forbid code=%s, want %s", errResp.Error.Code, errs.EPolicyForbid)
	}
	if h.hits.Load() != 0 {
		t.Fatalf("denied requests reached upstream")
	}
}

func TestTunnelDNSRebindingRefusedBeforeDial(t *testing.T) {
	const allowRebind = `
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource has scheme && resource.scheme == "tunnel" && resource.host == "rebind.example" };
`
	h := newTunnelHarness(t, allowRebind, false, nil)
	var dialed atomic.Bool
	h.tun.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		dialed.Store(true)
		return nil, errors.New("must not dial")
	}
	for _, badIP := range []string{"127.0.0.1", "169.254.169.254", "fd00:ec2::254", "::1", "fe80::1"} {
		ip := netip.MustParseAddr(badIP)
		h.tun.LookupIP = func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{ip}, nil
		}
		status, _, body := rawProxyReq(t, h.tun.Addr(), "CONNECT rebind.example:443 HTTP/1.1", map[string]string{
			"Proxy-Authorization": basicAuth("pane-1", testTunnelToken),
		})
		if status != http.StatusForbidden {
			t.Fatalf("resolved IP %s: status=%d body=%s, want 403", badIP, status, body)
		}
		if dialed.Load() {
			t.Fatalf("resolved IP %s dialed upstream", badIP)
		}
	}
}

func TestTunnelURLGuardFixturesRefused(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "urlguard.json"))
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		MetadataHosts []string `json:"metadata_hosts"`
		Cases         map[string][]struct {
			Label string `json:"label"`
			URL   string `json:"url"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}

	// Even with an overly permissive policy that allows net.request to anything, metadata/unreadable/loopback must be refused!
	const permitAll = `
permit (principal is Agent, action == Action::"net.request", resource is Resource);
`
	hPerm := newTunnelHarness(t, permitAll, false, nil)
	hDefault := newTunnelHarness(t, "", false, nil)
	authHdr := map[string]string{"Proxy-Authorization": basicAuth("pane-1", testTunnelToken)}

	for _, c := range append(append([]struct {
		Label string `json:"label"`
		URL   string `json:"url"`
	}(nil), doc.Cases["metadata"]...), doc.Cases["unreadable"]...) {
		t.Run("guard/"+c.Label, func(t *testing.T) {
			if _, _, err := egress.CheckTunnelURL(c.URL); err == nil {
				t.Fatalf("CheckTunnelURL(%q) succeeded, want refusal", c.URL)
			}
			// Also test over the wire with permitAll policy.
			status, _, body := rawProxyReq(t, hPerm.tun.Addr(), "GET "+c.URL+" HTTP/1.1", authHdr)
			if status != http.StatusForbidden && status != http.StatusBadRequest {
				t.Fatalf("wire GET %q: status=%d body=%s, want 403 or 400", c.URL, status, body)
			}
		})
	}
	for _, mh := range doc.MetadataHosts {
		t.Run("meta_host/"+mh, func(t *testing.T) {
			if _, _, err := egress.CheckTunnelURL("http://" + mh + "/"); err == nil {
				t.Fatalf("CheckTunnelURL(%q) succeeded, want refusal", mh)
			}
			status, _, _ := rawProxyReq(t, hPerm.tun.Addr(), "CONNECT "+mh+":80 HTTP/1.1", authHdr)
			if status != http.StatusForbidden {
				t.Fatalf("CONNECT %q: status=%d, want 403", mh, status)
			}
		})
	}

	// Under default policy every guarded category is refused. not_metadata hosts are ordinary websites, which the
	// default policy now lets a pane open (owner 2026-11-24: no approved-site list), so they are skipped here.
	for cat, cases := range doc.Cases {
		if cat == "not_metadata" {
			continue
		}
		for _, c := range cases {
			t.Run("default/"+cat+"/"+c.Label, func(t *testing.T) {
				status, _, body := rawProxyReq(t, hDefault.tun.Addr(), "GET "+c.URL+" HTTP/1.1", authHdr)
				if status != http.StatusForbidden && status != http.StatusBadRequest {
					t.Fatalf("%s/%s (%s): status=%d body=%s, want 403 or 400", cat, c.Label, c.URL, status, body)
				}
			})
		}
	}

	// Per trellis_note: not_metadata non-loopback hosts must not trigger the metadata guard itself.
	for _, allowedCheck := range []string{"http://10.0.0.5/", "https://example.com/169.254.169.254", "http://example.com.123x/"} {
		if _, _, err := egress.CheckTunnelURL(allowedCheck); err != nil {
			t.Fatalf("CheckTunnelURL(%q) unexpectedly refused by guard: %v", allowedCheck, err)
		}
	}
	if hPerm.hits.Load() != 0 || hDefault.hits.Load() != 0 {
		t.Fatalf("refused urlguard fixtures reached upstream")
	}
}

func TestTunnelCloseCutsLiveTunnels(t *testing.T) {
	const allowShop = `
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource has scheme && resource.scheme == "tunnel" && resource.host == "shop.example" };
`
	upLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer upLn.Close()
	upDone := make(chan struct{})
	go func() {
		defer close(upDone)
		c, err := upLn.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = io.Copy(c, c) // echo until closed
	}()

	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	rec := telemetry.NewRecorder(telemetry.Config{})
	// A token unique to this run, so the after-Close probe below can tell our tunnel from any other
	// tunnel test (another package or -count copy) that rebinds the freed port.
	token := fmt.Sprintf("%s-%d-%d", testTunnelToken, os.Getpid(), time.Now().UnixNano())
	tun := &egress.Tunnel{
		Agent:  "coder",
		PaneID: "pane-close",
		Token:  token,
		Policy: tunnelPolicy(t, allowShop),
		Audit:  &egress.TunnelAudit{Ledger: w, Recorder: rec},
		LookupIP: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, upLn.Addr().String())
		},
	}
	if err := tun.Start(); err != nil {
		t.Fatal(err)
	}

	c, err := net.DialTimeout("tcp", tun.Addr(), 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_, err = fmt.Fprintf(c, "CONNECT shop.example:443 HTTP/1.1\r\nHost: shop.example:443\r\nProxy-Authorization: %s\r\n\r\n", basicAuth("pane-close", token))
	if err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("CONNECT status=%d", resp.StatusCode)
	}
	// Send a ping to confirm the live tunnel is up and splicing.
	if _, err := io.WriteString(c, "ping"); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 4)
	if _, err := io.ReadFull(br, buf); err != nil || string(buf) != "ping" {
		t.Fatalf("echo failed: %q err=%v", buf, err)
	}

	// Close() must cut the live tunnel and stop the listener immediately.
	closeDone := make(chan error, 1)
	go func() { closeDone <- tun.Close() }()
	select {
	case err := <-closeDone:
		if err != nil {
			t.Fatalf("Close: %v", err)
		}
	case <-time.After(1500 * time.Millisecond):
		t.Fatal("Close() blocked on live tunnel")
	}

	_ = c.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	var tmp [1]byte
	if _, err := br.Read(tmp[:]); err == nil {
		t.Fatal("live tunnel remained readable after Close()")
	}
	select {
	case <-upDone:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("upstream connection remained open after Close()")
	}
	// The listener must be gone. A bare "dial fails" check is wrong on a busy machine: the freed loopback
	// port can be rebound at once by another process, so the dial succeeds although our listener is closed
	// (Ryzen, 9 Dec: 332 of 4800 parallel runs, ss showed no LISTEN on the port and self=false every
	// time). So ask whatever answers there for a tunnel with our unique token: only our own tunnel
	// still serving (any 200, including the empty 200 ServeHTTP gives once closed) fails the test.
	if code, ok := connectStatus(tun.Addr(), basicAuth("pane-close", token)); ok && code == http.StatusOK {
		t.Fatal("listener still accepting after Close(): it answered CONNECT 200 with this tunnel's token")
	}
}

// connectStatus dials addr and sends one authenticated CONNECT. ok is false when nothing usable answers
// (dial refused, reset, timeout, or a reply that is not HTTP, such as an echo server's).
func connectStatus(addr, auth string) (code int, ok bool) {
	c, err := net.DialTimeout("tcp", addr, 500*time.Millisecond)
	if err != nil {
		return 0, false
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(time.Second))
	if _, err := fmt.Fprintf(c, "CONNECT shop.example:443 HTTP/1.1\r\nHost: shop.example:443\r\nProxy-Authorization: %s\r\n\r\n", auth); err != nil {
		return 0, false
	}
	resp, err := http.ReadResponse(bufio.NewReader(c), &http.Request{Method: http.MethodConnect})
	if err != nil {
		return 0, false
	}
	resp.Body.Close()
	return resp.StatusCode, true
}

func TestTunnelIdleTimeout(t *testing.T) {
	const allowShop = `
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource has scheme && resource.scheme == "tunnel" && resource.host == "shop.example" };
`
	upLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer upLn.Close()
	go func() {
		c, err := upLn.Accept()
		if err == nil {
			defer c.Close()
			_, _ = io.Copy(io.Discard, c)
		}
	}()

	rec := telemetry.NewRecorder(telemetry.Config{})
	tun := &egress.Tunnel{
		Agent:       "coder",
		PaneID:      "pane-idle",
		Token:       testTunnelToken,
		Policy:      tunnelPolicy(t, allowShop),
		Audit:       &egress.TunnelAudit{Recorder: rec},
		IdleTimeout: 100 * time.Millisecond,
		LookupIP: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, upLn.Addr().String())
		},
	}
	if err := tun.Start(); err != nil {
		t.Fatal(err)
	}
	defer tun.Close()

	c, err := net.DialTimeout("tcp", tun.Addr(), 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_, _ = fmt.Fprintf(c, "CONNECT shop.example:443 HTTP/1.1\r\nHost: shop.example:443\r\nProxy-Authorization: %s\r\n\r\n", basicAuth("pane-idle", testTunnelToken))
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	_ = c.SetReadDeadline(time.Now().Add(1 * time.Second))
	var b [1]byte
	if _, err := br.Read(b[:]); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("expected tunnel idle close, got err=%v", err)
	}
}

func TestTunnelCheckURLCoversAllBytes(t *testing.T) {
	// Ensure CheckTunnelURL normalizes valid IPv4/host+port cleanly.
	host, port, err := egress.CheckTunnelURL("https://SHOP.EXAMPLE.:8443/path?x=1")
	if err != nil || host != "shop.example" || port != "8443" {
		t.Fatalf("got (%q, %q, %v), want (shop.example, 8443, nil)", host, port, err)
	}
	if !bytes.Contains([]byte(host), []byte("shop.example")) {
		t.Fatal("unexpected host")
	}
}

func TestTunnelCloseConcurrentWithRequests(t *testing.T) {
	const allowShop = `
permit (principal is Agent, action == Action::"net.request", resource is Resource)
when { resource has scheme && resource.scheme == "tunnel" && resource.host == "shop.example" };
`
	for iter := 0; iter < 15; iter++ {
		h := newTunnelHarness(t, allowShop, false, nil)
		proxyURL, _ := url.Parse("http://pane-1:" + testTunnelToken + "@" + h.tun.Addr())
		client := &http.Client{
			Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)},
			Timeout:   2 * time.Second,
		}
		var wg sync.WaitGroup
		for i := 0; i < 6; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				if idx%2 == 0 {
					resp, err := client.Get("http://shop.example/ping")
					if err == nil {
						resp.Body.Close()
					}
					return
				}
				c, err := net.DialTimeout("tcp", h.tun.Addr(), time.Second)
				if err != nil {
					return
				}
				defer c.Close()
				_, _ = fmt.Fprintf(c, "CONNECT shop.example:443 HTTP/1.1\r\nHost: shop.example:443\r\nProxy-Authorization: %s\r\n\r\n",
					basicAuth("pane-1", testTunnelToken))
				_, _ = io.ReadAll(c)
			}(i)
		}
		time.Sleep(time.Duration(iter%5) * time.Millisecond)
		if err := h.tun.Close(); err != nil {
			t.Fatalf("iter %d Close: %v", iter, err)
		}
		wg.Wait()
	}
}

func TestTunnelDialContextEnforcesResolveAndIPGuard(t *testing.T) {
	const permitAll = `permit (principal is Agent, action == Action::"net.request", resource is Resource);`
	h := newTunnelHarness(t, permitAll, false, nil)
	upAddr := h.upstream.Listener.Addr().String()

	var seenAddr atomic.Value
	h.tun.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		seenAddr.Store(addr)
		return (&net.Dialer{}).DialContext(ctx, network, upAddr)
	}
	h.tun.LookupIP = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
	}
	authHdr := map[string]string{"Proxy-Authorization": basicAuth("pane-1", testTunnelToken)}
	status, _, body := rawProxyReq(t, h.tun.Addr(), "GET http://shop.example:8080/ok HTTP/1.1", authHdr)
	if status != http.StatusOK || !strings.HasPrefix(body, "ok:") {
		t.Fatalf("GET status=%d body=%q", status, body)
	}
	if got, _ := seenAddr.Load().(string); got != "93.184.216.34:8080" {
		t.Fatalf("DialContext saw %q, want resolved IP 93.184.216.34:8080", got)
	}

	// Mixed public + loopback DNS answer must refuse before calling DialContext.
	var dialed atomic.Bool
	h.tun.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		dialed.Store(true)
		return nil, errors.New("must not dial")
	}
	h.tun.LookupIP = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34"), netip.MustParseAddr("127.0.0.1")}, nil
	}
	status, _, _ = rawProxyReq(t, h.tun.Addr(), "CONNECT shop.example:443 HTTP/1.1", authHdr)
	if status != http.StatusForbidden || dialed.Load() {
		t.Fatalf("mixed DNS answer: status=%d dialed=%v, want 403 and false", status, dialed.Load())
	}

	// Even with LookupIP == nil and DialContext != nil, refused hostnames/IPs never reach DialContext.
	h.tun.LookupIP = nil
	for _, reqLine := range []string{
		"CONNECT localhost:443 HTTP/1.1",
		"CONNECT 127.0.0.1:443 HTTP/1.1",
		"CONNECT 169.254.169.254:80 HTTP/1.1",
	} {
		status, _, _ = rawProxyReq(t, h.tun.Addr(), reqLine, authHdr)
		if status != http.StatusForbidden || dialed.Load() {
			t.Fatalf("%s with LookupIP=nil: status=%d dialed=%v, want 403 and false", reqLine, status, dialed.Load())
		}
	}
}

func TestTunnelAuditMatchesGuardRefusal(t *testing.T) {
	const permitAll = `permit (principal is Agent, action == Action::"net.request", resource is Resource);`
	authHdr := map[string]string{"Proxy-Authorization": basicAuth("pane-1", testTunnelToken)}

	checkCase := func(t *testing.T, cedarExtra, target string, lookup func(context.Context, string) ([]netip.Addr, error)) {
		t.Helper()
		h := newTunnelHarness(t, cedarExtra, false, nil)
		if lookup != nil {
			h.tun.LookupIP = lookup
		}
		status, _, body := rawProxyReq(t, h.tun.Addr(), "CONNECT "+target+" HTTP/1.1", authHdr)
		if status != http.StatusForbidden {
			t.Fatalf("%s status=%d body=%s, want 403", target, status, body)
		}
		var errResp struct {
			Error errs.Error `json:"error"`
		}
		if err := json.Unmarshal([]byte(body), &errResp); err != nil || errResp.Error.Code != errs.EPolicyForbid {
			t.Fatalf("%s body=%s, want E_POLICY_FORBID", target, body)
		}
		decs := h.ledgerDecisions()
		if len(decs) != 1 || decs[0].Payload["decision"] != "forbid" {
			t.Fatalf("%s ledger decisions=%+v, want 1 forbid", target, decs)
		}
		entries := h.egressTelemetry()
		if len(entries) != 1 {
			t.Fatalf("%s telemetry=%+v, want 1 entry", target, entries)
		}
		line := entries[0].Text
		if !strings.Contains(line, "decision=forbid") || !strings.Contains(line, "decision_id="+decs[0].EventID) {
			t.Fatalf("%s telemetry %q disagrees with ledger decision %s (%v)", target, line, decs[0].EventID, decs[0].Payload["decision"])
		}
	}

	// Default policy would classify 100.100.100.200 / metadata.goog as ask; guard forces forbid in both ledger & telemetry.
	t.Run("default_policy_alibaba_metadata", func(t *testing.T) {
		checkCase(t, "", "100.100.100.200:80", nil)
	})
	t.Run("permissive_policy_metadata_host", func(t *testing.T) {
		checkCase(t, permitAll, "metadata.goog:80", nil)
	})
	t.Run("permissive_policy_dns_rebind", func(t *testing.T) {
		checkCase(t, permitAll, "rebind.example:443", func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		})
	})
}
