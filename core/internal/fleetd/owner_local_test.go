package fleetd

// The owner of a local group (docs/v1.5.0/ax20-tailscale-optional.md section D4, card ax25): a real front door with its real
// TLS on 127.0.0.1, a real agent-side socket behind it. Every call here comes from this machine itself.

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"trellis.dev/core/internal/broker"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
)

const (
	ownerBase = "https://ngom-pc:4443"
	pageHdr   = "text/html,application/xhtml+xml"
	edgeUA    = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
)

type auxSaw struct {
	method, path, query, body string
	hdr                       http.Header
}

type ownerRig struct {
	*lanMain
	ap   *fakeApprovals
	cfg  string // core.toml
	mu   sync.Mutex
	seen []auxSaw
}

func newOwnerRig(t *testing.T) *ownerRig {
	t.Helper()
	g := &ownerRig{ap: &fakeApprovals{op: broker.OpAppAct}, cfg: filepath.Join(t.TempDir(), "core.toml")}
	g.lanMain = startLanMain(t, "NGOM-PC", func(m *lanMain, _ *Config) { m.setAddrs("192.168.77.5", "127.0.0.1", "::1") })
	dir, err := os.MkdirTemp("", "ol") // short: a socket path holds 108 bytes
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "aux.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(g.aux)}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	g.rt.SetCanvas(Canvas{AuxSocket: sock, ConfigPath: g.cfg, Live: &fakeLive{}, Approvals: g.ap})
	t.Cleanup(func() { canvases.Delete(g.rt) })
	return g
}

// aux is the agent side: it notes what it gets, and a path that ends in /stream or /ws ticks until the core hangs up.
func (g *ownerRig) aux(w http.ResponseWriter, q *http.Request) {
	b, _ := io.ReadAll(q.Body)
	g.mu.Lock()
	g.seen = append(g.seen, auxSaw{q.Method, q.URL.Path, q.URL.RawQuery, string(b), q.Header.Clone()})
	g.mu.Unlock()
	var out io.Writer = w
	flush := func() { w.(http.Flusher).Flush() }
	switch {
	case strings.HasSuffix(q.URL.Path, "/ws"):
		c, rw, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = io.WriteString(rw, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
		out, flush = c, func() {}
		_ = rw.Flush()
	case !strings.HasSuffix(q.URL.Path, "/stream"):
		_, _ = io.WriteString(w, "aux:"+q.URL.Path)
		return
	}
	for {
		if _, err := io.WriteString(out, "tick\n"); err != nil {
			return
		}
		flush()
		time.Sleep(20 * time.Millisecond)
	}
}

func (g *ownerRig) took() []auxSaw {
	g.mu.Lock()
	defer g.mu.Unlock()
	s := g.seen
	g.seen = nil
	return s
}

func (g *ownerRig) tls(t *testing.T) *tls.Config {
	t.Helper()
	ca, err := g.cert.CertFile()
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(ca)
	return &tls.Config{RootCAs: pool, ServerName: "ngom-pc"} // the Host of a request is another matter
}

// open sends one request; the caller closes the body. hdr is "Name", "value", ...
func (g *ownerRig) open(t *testing.T, method, url, body string, hdr ...string) *http.Response {
	t.Helper()
	cl := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true, TLSClientConfig: g.tls(t), ResponseHeaderTimeout: 10 * time.Second,
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, network, g.at(PortFrontDoor))
			}}}
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i < len(hdr); i += 2 {
		req.Header.Add(hdr[i], hdr[i+1])
	}
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func (g *ownerRig) ask(t *testing.T, method, url, body string, hdr ...string) (*http.Response, string) {
	t.Helper()
	resp := g.open(t, method, url, body, hdr...)
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b)
}

// want sends the request and checks the status, and Location for a redirect.
func (g *ownerRig) want(t *testing.T, code int, loc, method, url, body string, hdr ...string) string {
	t.Helper()
	resp, b := g.ask(t, method, url, body, hdr...)
	if resp.StatusCode != code || resp.Header.Get("Location") != loc {
		t.Errorf("%s %s %q = %d %q %.200s, want %d %q", method, url, hdr, resp.StatusCode, resp.Header.Get("Location"), b, code, loc)
	}
	return b
}

func (g *ownerRig) link(t *testing.T) string {
	t.Helper()
	tok, _, err := MintSetupClaim(g.dir, 15*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	return "/setup/claim?t=" + tok
}

// signIn opens a fresh owner link with a browser and gives its cookie as name=value.
func (g *ownerRig) signIn(t *testing.T, ua string) string {
	t.Helper()
	resp, b := g.ask(t, "GET", ownerBase+g.link(t), "", "Accept", pageHdr, "User-Agent", ua)
	cs := resp.Cookies()
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/mission/static/signin.html#owner" || len(cs) != 1 {
		t.Fatalf("owner link = %d %q, cookies %v, %s", resp.StatusCode, resp.Header.Get("Location"), cs, b)
	}
	return cs[0].Name + "=" + cs[0].Value
}

type deviceRow struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Hash     string    `json:"hash"`
	Added    time.Time `json:"added"`
	LastUsed time.Time `json:"last_used"`
	LastAddr string    `json:"last_addr"`
	CookieAt time.Time `json:"cookie_at"`
}

func (g *ownerRig) devices(t *testing.T) []deviceRow {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(g.dir, "owner-devices.json"))
	if os.IsNotExist(err) {
		return nil
	}
	var l []deviceRow
	if err != nil || json.Unmarshal(raw, &l) != nil {
		t.Fatalf("device list: %v %s", err, raw)
	}
	return l
}

func (g *ownerRig) setDevices(t *testing.T, l ...deviceRow) {
	t.Helper()
	raw, _ := json.Marshal(l)
	if err := os.WriteFile(filepath.Join(g.dir, "owner-devices.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

func row(id, secret string, used, cookie time.Duration) deviceRow {
	now := time.Now().UTC()
	return deviceRow{ID: id, Name: "Windows · Edge", Hash: tokenHashHex(secret), Added: now.Add(-100 * 24 * time.Hour),
		LastUsed: now.Add(-used), LastAddr: "192.168.77.9", CookieAt: now.Add(-cookie)}
}

// changes gives the ledger events of the device list, by their key.
func (g *ownerRig) changes(t *testing.T) []string {
	t.Helper()
	evs, err := g.led.Read(1, 100000)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range evs {
		var p struct{ File, Key, By string }
		if e.Kind == events.KindConfigChange && json.Unmarshal(e.Payload, &p) == nil && p.File == "owner-devices.json" {
			out = append(out, p.Key)
		}
	}
	return out
}

func wantChanges(t *testing.T, g *ownerRig, starts ...string) {
	t.Helper()
	got := g.changes(t)
	ok := len(got) == len(starts)
	for i := range starts {
		ok = ok && strings.HasPrefix(got[i], starts[i])
	}
	if !ok {
		t.Errorf("ledger = %q, want %q", got, starts)
	}
}

func TestNoCookieGetsSignInPageOr401(t *testing.T) {
	g := newOwnerRig(t)
	const signin = "/mission/static/signin.html"
	bad := []string{"", "__Host-kheira=", "__Host-kheira=" + strings.Repeat("A", 43), "kheira=x"}
	g.signIn(t, edgeUA) // somebody else is signed in
	for _, c := range bad {
		for _, p := range []string{"/", "/mission/", "/canvas/", "/mission/api/missions", "/ops/setup"} {
			g.want(t, http.StatusFound, signin, "GET", ownerBase+p, "", "Accept", pageHdr, "Cookie", c)
			if b := g.want(t, http.StatusUnauthorized, "", "GET", ownerBase+p, "", "Cookie", c); !strings.Contains(b, errs.E_UNAUTHENTICATED) {
				t.Errorf("GET %s without a session says %s", p, b)
			}
		}
		for _, p := range []string{"/mission/api/missions", "/canvas/approvals/r1", "/canvas/n/p/lease", "/ops/setup/authkey", "/ops/restart",
			"/ops/owner/signout", "/mission/api/browser/ticket"} {
			g.want(t, http.StatusUnauthorized, "", "POST", ownerBase+p, "{}", "Accept", pageHdr, "Cookie", c)
		}
	}
	if s := g.took(); len(s) != 0 || g.ap.decided {
		t.Fatalf("the agent side got %d calls of a stranger: %+v", len(s), s)
	}
}

func TestOwnerLinkSignsThisBrowserIn(t *testing.T) {
	g := newOwnerRig(t)
	link := g.link(t)
	resp, _ := g.ask(t, "GET", ownerBase+link, "", "Accept", pageHdr, "User-Agent", edgeUA)
	if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/mission/static/signin.html#owner" || len(resp.Cookies()) != 1 {
		t.Fatalf("owner link = %d %v", resp.StatusCode, resp.Header)
	}
	c := "__Host-kheira=" + resp.Cookies()[0].Value
	if len(resp.Cookies()[0].Value) != 43 {
		t.Errorf("the secret is %q, want 32 bytes", resp.Cookies()[0].Value)
	}
	if b := g.want(t, 200, "", "GET", ownerBase+"/mission/api/missions", "", "Cookie", c, "Trellis-Login", "mallory"); b != "aux:/mission/api/missions" {
		t.Errorf("body %q", b)
	}
	g.want(t, 200, "", "GET", ownerBase+"/canvas/", "", "Cookie", c, "Trellis-Login", "mallory")
	for _, s := range g.took() {
		if l := s.hdr.Values("Trellis-Login"); len(l) != 1 || l[0] != "owner" {
			t.Errorf("%s reached the agent side with login %q", s.path, l)
		}
	}
	g.want(t, http.StatusFound, "/mission/", "GET", ownerBase+"/", "", "Accept", pageHdr, "Cookie", c)
	g.want(t, 200, "", "POST", ownerBase+"/canvas/approvals/r1", `{"decision":"approve"}`, "Cookie", c)
	if g.ap.approver != "human:owner" {
		t.Errorf("approved by %q", g.ap.approver)
	}
	if raw, _ := os.ReadFile(g.cfg); !strings.Contains(string(raw), `owner_login = "owner"`) {
		t.Errorf("core.toml = %s", raw)
	}
	l := g.devices(t)
	if len(l) != 1 || l[0].Name != "Windows · Edge" || l[0].LastAddr != "127.0.0.1" || l[0].ID == "" || l[0].Added.IsZero() || l[0].LastUsed.IsZero() {
		t.Fatalf("devices = %+v", l)
	}
	raw, _ := os.ReadFile(filepath.Join(g.dir, "owner-devices.json"))
	if strings.Contains(string(raw), resp.Cookies()[0].Value) {
		t.Error("the file holds the secret itself")
	}
	if info, err := os.Stat(filepath.Join(g.dir, "owner-devices.json")); err != nil || info.Mode().Perm()&0o077 != 0 && os.PathSeparator == '/' {
		t.Errorf("the list is not private: %v %v", info.Mode(), err)
	}
	wantChanges(t, g, "device added: Windows · Edge")
	// The link works once.
	resp, _ = g.ask(t, "GET", ownerBase+link, "", "Accept", pageHdr)
	if resp.Header.Get("Location") != "/mission/static/signin.html#link" || len(resp.Cookies()) != 0 || len(g.devices(t)) != 1 {
		t.Errorf("second use = %d %v, %d devices", resp.StatusCode, resp.Header, len(g.devices(t)))
	}
}

func TestDeadOwnerLinkGoesToTheLinkPage(t *testing.T) {
	g := newOwnerRig(t)
	old := g.link(t)
	raw, _ := json.Marshal(setupClaimRecord{TokenHash: tokenHashHex(strings.TrimPrefix(old, "/setup/claim?t=")),
		ExpiresAt: time.Now().UTC().Add(-time.Second).Format(time.RFC3339Nano)})
	if err := os.WriteFile(filepath.Join(g.dir, setupClaimFile), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{old, "/setup/claim?t=unknown", "/setup/claim?t=", "/setup/claim"} {
		for _, accept := range []string{pageHdr, "*/*"} {
			resp, b := g.ask(t, "GET", ownerBase+p, "", "Accept", accept)
			if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != "/mission/static/signin.html#link" ||
				len(resp.Cookies()) != 0 || strings.Contains(b, "{") {
				t.Errorf("GET %s = %d %v %s", p, resp.StatusCode, resp.Header, b)
			}
		}
	}
	if l := g.devices(t); len(l) != 0 {
		t.Errorf("a dead link added %+v", l)
	}
	if raw, _ := os.ReadFile(g.cfg); strings.Contains(string(raw), "owner_login") {
		t.Errorf("a dead link wrote core.toml: %s", raw)
	}
	wantChanges(t, g)
}

func TestCookieFlags(t *testing.T) {
	g := newOwnerRig(t)
	flags := func(resp *http.Response, value string) {
		t.Helper()
		set := resp.Header.Values("Set-Cookie")
		if len(set) != 1 {
			t.Fatalf("Set-Cookie = %q", set)
		}
		c, err := http.ParseSetCookie(set[0])
		if err != nil || c.Name != "__Host-kheira" || !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode ||
			c.Path != "/" || c.MaxAge != 400*24*3600 || strings.Contains(strings.ToLower(set[0]), "domain") || value != "" && c.Value != value {
			t.Errorf("Set-Cookie = %s (%v)", set[0], err)
		}
	}
	// Renewed when it is a day old, with the same value.
	g.setDevices(t, row("aaaa", "day-old", time.Hour, 25*time.Hour), row("bbbb", "fresh", time.Hour, 23*time.Hour))
	resp, _ := g.ask(t, "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira=day-old")
	flags(resp, "day-old")
	for _, c := range []string{"day-old", "fresh"} {
		if resp, _ := g.ask(t, "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira="+c); resp.StatusCode != 200 || len(resp.Header.Values("Set-Cookie")) != 0 {
			t.Errorf("%s: %d, set again: %v", c, resp.StatusCode, resp.Header)
		}
	}
	resp, _ = g.ask(t, "GET", ownerBase+g.link(t), "")
	flags(resp, "")
}

func TestDeviceNameFromUserAgent(t *testing.T) {
	g := newOwnerRig(t)
	names := []struct{ ua, want string }{
		{edgeUA, "Windows · Edge"},
		{"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "iPhone · Safari"},
		{"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Android · Chrome"},
		{"Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0", "Mac · Firefox"},
		{"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Linux · Chrome"},
		{"curl/8.9.1", "Browser"},
		{"<script>alert(1)</script>", "Browser"},
	}
	for i, n := range names {
		g.signIn(t, n.ua)
		if l := g.devices(t); len(l) != i+1 || l[i].Name != n.want {
			t.Errorf("%s\n is %+v, want %q", n.ua, l[len(l)-1], n.want)
		}
	}
}

func TestForeignHostAndForeignOriginRefused(t *testing.T) {
	g := newOwnerRig(t)
	c := g.signIn(t, edgeUA)
	const api = "/mission/api/missions"
	for _, h := range []string{"ngom-pc:4443", "NGOM-PC.local:4443", "192.168.77.5:4443"} {
		g.want(t, 200, "", "GET", "https://"+h+api, "", "Cookie", c)
		g.want(t, 200, "", "POST", "https://"+h+api, "{}", "Cookie", c, "Origin", "https://"+h, "Sec-Fetch-Site", "same-origin")
	}
	g.took()
	for _, h := range []string{"evil.example.com", "ngom-pc.evil.example.com", "ngom-pc.tail1.ts.net", "192.168.77.9", "8.8.8.8", "other.local"} {
		g.want(t, 403, "", "GET", "https://"+h+api, "", "Cookie", c, "Accept", pageHdr)
		g.want(t, 403, "", "POST", "https://"+h+api, "{}", "Cookie", c)
	}
	for _, o := range []string{"https://evil.example.com", "null", "https://ngom-pc:9999", "https://ngom-pc.local:4443"} {
		g.want(t, 403, "", "POST", ownerBase+api, "{}", "Cookie", c, "Origin", o)
		g.want(t, 403, "", "GET", ownerBase+"/mission/api/talk/ws", "", "Cookie", c, "Origin", o, "Connection", "Upgrade", "Upgrade", "websocket")
	}
	g.want(t, 403, "", "POST", ownerBase+api, "{}", "Cookie", c, "Sec-Fetch-Site", "cross-site")
	g.want(t, 403, "", "POST", ownerBase+api, "", "Cookie", c, "Content-Type", "text/plain")
	if s := g.took(); len(s) != 0 {
		t.Errorf("the agent side got %+v", s)
	}
}

func TestLocalhostHostIsRefused(t *testing.T) {
	g := newOwnerRig(t)
	c := g.signIn(t, edgeUA)
	link := g.link(t)
	for _, h := range []string{"localhost:4443", "LOCALHOST", "127.0.0.1:4443", "127.0.0.2", "[::1]:4443", "[::ffff:127.0.0.1]:4443"} {
		for _, p := range []string{"/", "/mission/", "/canvas/", "/mission/static/signin.html", link} {
			resp, b := g.ask(t, "GET", "https://"+h+p, "", "Cookie", c, "Accept", pageHdr)
			if resp.StatusCode != http.StatusForbidden || len(resp.Cookies()) != 0 {
				t.Errorf("GET https://%s%s = %d %v %s, want 403 and no cookie", h, p, resp.StatusCode, resp.Header, b)
			}
		}
	}
	if len(g.devices(t)) != 1 || len(g.took()) != 0 {
		t.Error("a call to localhost added a device or reached the agent side")
	}
	g.want(t, http.StatusFound, "/mission/static/signin.html#owner", "GET", ownerBase+link, "") // the link is still good
}

func TestLoopbackIsNotTheOwner(t *testing.T) {
	g := newOwnerRig(t)
	g.signIn(t, edgeUA)
	for _, h := range []string{"https://192.168.77.5:4443", ownerBase} { // every call here comes from 127.0.0.1
		g.want(t, 401, "", "GET", h+"/mission/api/missions", "", "Trellis-Login", "owner")
		g.want(t, 401, "", "POST", h+"/canvas/approvals/r1", `{"decision":"approve"}`, "Trellis-Login", "owner")
	}
	if g.ap.decided || len(g.took()) != 0 {
		t.Error("a call from the machine itself got through")
	}
}

// ticks reads the lines of an open stream and closes the channel when it ends.
func ticks(r io.Reader) chan struct{} {
	ch := make(chan struct{})
	go func() {
		defer close(ch)
		for br := bufio.NewReader(r); ; {
			if _, err := br.ReadString('\n'); err != nil {
				return
			}
			select {
			case ch <- struct{}{}:
			default:
			}
		}
	}()
	return ch
}

// ends waits until the stream is over.
func ends(t *testing.T, what string, ch chan struct{}, within time.Duration) {
	t.Helper()
	for late := time.After(within); ; {
		select {
		case _, on := <-ch:
			if !on {
				return
			}
		case <-late:
			t.Errorf("%s is still open after %s", what, within)
			return
		}
	}
}

func goesOn(t *testing.T, what string, ch chan struct{}) {
	t.Helper()
	for range 5 {
		select {
		case _, on := <-ch:
			if !on {
				t.Fatalf("%s has ended", what)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%s is silent", what)
		}
	}
}

func (g *ownerRig) websocket(t *testing.T, cookie string) chan struct{} {
	t.Helper()
	c, err := tls.Dial("tcp", g.at(PortFrontDoor), g.tls(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	fmt.Fprintf(c, "GET /mission/api/talk/ws HTTP/1.1\r\nHost: ngom-pc:4443\r\nOrigin: %s\r\nCookie: %s\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n", ownerBase, cookie)
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("websocket: %v %v", resp, err)
	}
	return ticks(br)
}

func (g *ownerRig) stream(t *testing.T, path, cookie string) chan struct{} {
	t.Helper()
	resp := g.open(t, "GET", ownerBase+path, "", "Cookie", cookie)
	if resp.StatusCode != 200 {
		t.Fatalf("%s = %d", path, resp.StatusCode)
	}
	return ticks(resp.Body)
}

func TestSignOutEndsOpenStreams(t *testing.T) {
	g := newOwnerRig(t)
	pc, phone := g.signIn(t, edgeUA), g.signIn(t, "iPhone Safari/")
	picture, events, talk := g.stream(t, "/canvas/n/p/stream", pc), g.stream(t, "/mission/api/stream", pc), g.websocket(t, pc)
	other, otherTalk := g.stream(t, "/canvas/n/p/stream", phone), g.websocket(t, phone)
	for what, ch := range map[string]chan struct{}{"picture": picture, "events": events, "talk": talk, "other": other, "other talk": otherTalk} {
		goesOn(t, what, ch)
	}
	resp, b := g.ask(t, "POST", ownerBase+"/ops/owner/signout", "{}", "Cookie", pc)
	cs := resp.Cookies()
	if resp.StatusCode != 200 || !strings.Contains(b, `"ok":true`) || len(cs) != 1 || cs[0].Name != "__Host-kheira" || cs[0].Value != "" || cs[0].MaxAge >= 0 || !cs[0].Secure {
		t.Fatalf("signout = %d %s %v", resp.StatusCode, b, resp.Header)
	}
	ends(t, "the picture", picture, time.Second)
	ends(t, "the event stream", events, time.Second)
	ends(t, "the websocket", talk, time.Second)
	goesOn(t, "the other device's picture", other)
	goesOn(t, "the other device's websocket", otherTalk)
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", pc)
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", phone)
	if l := g.devices(t); len(l) != 1 || l[0].Name != "iPhone · Safari" {
		t.Errorf("devices = %+v", l)
	}
	wantChanges(t, g, "device added: Windows · Edge", "device added: iPhone · Safari", "device signed out: Windows · Edge")
}

func TestSignOutAllFileEndsOlderDevices(t *testing.T) {
	g := newOwnerRig(t)
	pc, phone := g.signIn(t, edgeUA), g.signIn(t, "iPhone Safari/")
	picture, talk := g.stream(t, "/canvas/n/p/stream", pc), g.websocket(t, phone)
	goesOn(t, "the picture", picture)
	goesOn(t, "the websocket", talk)
	file := filepath.Join(g.dir, "owner-signout-all")
	if err := SignOutAllOwners(g.dir); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(file)
	if at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(string(raw))); err != nil || time.Since(at) > time.Minute {
		t.Errorf("owner-signout-all = %q", raw)
	}
	ends(t, "the picture", picture, 3*time.Second) // no other request comes in
	ends(t, "the websocket", talk, 3*time.Second)
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", pc)
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", phone)
	if l := g.devices(t); len(l) != 0 {
		t.Errorf("devices = %+v", l)
	}
	wantChanges(t, g, "device added", "device added", "all devices signed out (2)")
	c := g.signIn(t, edgeUA) // a new owner link is the way back in
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", c)
	// A file with no readable time counts from when it was written.
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", c)
}

func TestOnlyTheFiveFilesAreOpen(t *testing.T) {
	g := newOwnerRig(t)
	const s = "/mission/static/"
	open := []string{s + "signin.html", s + "signin.css", s + "signin.mjs", s + "theme/ember.css", s + "theme/assets/startup.jpg"}
	for _, p := range open {
		if b := g.want(t, 200, "", "GET", ownerBase+p+"?x=1", "", "Trellis-Login", "owner", "X-Note", "stranger", "If-None-Match", `"e"`); b != "aux:"+p {
			t.Errorf("GET %s = %s", p, b)
		}
		for _, r := range g.took() {
			if r.query != "" || r.hdr.Get("Trellis-Login") != "" || r.hdr.Get("X-Note") != "" || r.hdr.Get("If-None-Match") != `"e"` {
				t.Errorf("a stranger's words reached the agent side: %+v", r)
			}
		}
		for _, m := range []string{"POST", "PUT", "HEAD"} {
			g.want(t, 401, "", m, ownerBase+p, map[bool]string{true: "{}"}[m != "HEAD"])
		}
		g.want(t, 401, "", "GET", ownerBase+p, "{}") // a GET that brings a body
	}
	for _, p := range []string{s, s + "team.html", s + "app.mjs", s + "signin.html/", s + "signin.htm", s + "%73ignin.html", s + "theme/", s + "theme/assets/other.jpg",
		s + "signin.html%2f..%2fteam.html", s + "signin.html;x", "/canvas/static/signin.html", "/mission/signin.html", "/mission/api/missions"} {
		g.want(t, 401, "", "GET", ownerBase+p, "")
	}
	// A websocket on an open path is a plain GET for the agent side.
	g.want(t, 200, "", "GET", ownerBase+open[0], "", "Connection", "Upgrade", "Upgrade", "websocket")
	for _, r := range g.took() {
		if r.path != open[0] || r.hdr.Get("Upgrade") != "" {
			t.Errorf("the agent side got %+v", r)
		}
	}
}

func TestAgentSideNeverSeesTheSecret(t *testing.T) {
	g := newOwnerRig(t)
	c := g.signIn(t, edgeUA)
	_, secret, _ := strings.Cut(c, "=")
	for _, p := range []string{"/mission/", "/mission/api/missions", "/canvas/", "/mission/static/signin.html"} {
		g.want(t, 200, "", "GET", ownerBase+p, "", "Cookie", "a=1; "+c+"; __Host-kheira2=2")
		g.want(t, 200, "", "GET", ownerBase+p, "", "Cookie", c)
		g.want(t, 200, "", "GET", ownerBase+p, "", "Cookie", "a=1", "Cookie", c)
		g.want(t, 200, "", "GET", ownerBase+p, "", "Cookie", c+"; "+c+" ;a=1")
	}
	talk := g.websocket(t, c)
	goesOn(t, "the websocket", talk)
	seen := g.took()
	if len(seen) != 17 {
		t.Fatalf("the agent side got %d calls, want 17", len(seen))
	}
	for _, s := range seen {
		if all := fmt.Sprintf("%+v", s); strings.Contains(all, secret) || strings.Contains(all, "__Host-kheira=") {
			t.Errorf("the secret reached the agent side: %s", all)
		}
	}
	if got := seen[0].hdr.Get("Cookie"); got != "a=1; __Host-kheira2=2" {
		t.Errorf("the other cookies became %q", got)
	}
}

func TestAddOnIsRefusedWithThePlainLine(t *testing.T) {
	g := newOwnerRig(t)
	c := g.signIn(t, edgeUA)
	const ext = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
	for _, o := range []string{ext, "moz-extension://6f1c"} {
		for _, p := range []string{"/mission/api/browser/pair", "/mission/api/assist", "/mission/api/browser/ticket"} {
			g.want(t, 403, "", "POST", ownerBase+p, "{}", "Cookie", c, "Origin", o, "Sec-Fetch-Site", "cross-site")
			g.want(t, 403, "", "GET", ownerBase+p, "", "Cookie", c, "Origin", o)
		}
		g.want(t, 403, "", "GET", ownerBase+"/mission/api/browser/session", "", "Cookie", c, "Origin", o, "Connection", "Upgrade", "Upgrade", "websocket")
	}
	b := g.want(t, 409, "", "POST", ownerBase+"/mission/api/browser/ticket", "{}", "Cookie", c, "Origin", ownerBase, "Sec-Fetch-Site", "same-origin")
	if want := `{"error":{"code":"E_UNAVAILABLE","message":"Connect my browser is not available in a group on a local network yet."}}`; strings.TrimSpace(b) != want {
		t.Errorf("ticket = %s, want %s", b, want)
	}
	if s := g.took(); len(s) != 0 {
		t.Errorf("the agent side got %+v", s)
	}
}

func TestUnused90DaysRemoved(t *testing.T) {
	const day = 24 * time.Hour
	g := newOwnerRig(t)
	g.setDevices(t, row("aaaa", "lost-phone", 90*day+time.Hour, day), row("bbbb", "in-use", 89*day, day))
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira=lost-phone")
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira=in-use")
	l := g.devices(t)
	if len(l) != 1 || l[0].ID != "bbbb" || time.Since(l[0].LastUsed) > time.Minute || l[0].LastAddr != "127.0.0.1" {
		t.Fatalf("devices = %+v", l)
	}
	wantChanges(t, g, "device not used for 90 days signed out: Windows · Edge (aaaa)")
}

// The list holds 20. One more takes the place of the one not used for longest.
func TestTwentyDevicesAtMost(t *testing.T) {
	g := newOwnerRig(t)
	var l []deviceRow
	for i := range 20 {
		l = append(l, row(fmt.Sprint("id", i), fmt.Sprint("secret", i), time.Duration(1+(i+13)%20)*time.Hour, 0)) // i = 6 is the oldest
	}
	g.setDevices(t, l...)
	c := g.signIn(t, edgeUA)
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", c)
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira=secret6")
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira=secret5")
	if n := len(g.devices(t)); n != 20 {
		t.Errorf("%d devices", n)
	}
	wantChanges(t, g, "device signed out to make room: Windows · Edge (id6)", "device added: Windows · Edge")
}

// A list that cannot be read lets nobody in, and a damaged one is an empty one: the owner link still works.
func TestDamagedListLetsNobodyIn(t *testing.T) {
	g := newOwnerRig(t)
	file := filepath.Join(g.dir, "owner-devices.json")
	if err := os.Mkdir(file, 0o700); err != nil { // reading a folder fails
		t.Fatal(err)
	}
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira=x")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(`[{"id":`), 0o600); err != nil {
		t.Fatal(err)
	}
	g.want(t, 401, "", "GET", ownerBase+"/mission/", "", "Cookie", "__Host-kheira=x")
	g.want(t, 200, "", "GET", ownerBase+"/mission/", "", "Cookie", g.signIn(t, edgeUA))
}
