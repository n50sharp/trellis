package nousauth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

// fakeClock: Sleep advances Now, so the poll loop runs instantly and the deadline is testable.
type fakeClock struct {
	mu     sync.Mutex
	t      time.Time
	sleeps []time.Duration
}

func newFakeClock() *fakeClock { return &fakeClock{t: time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC)} }

func (c *fakeClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }

func (c *fakeClock) Sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.sleeps = append(c.sleeps, d)
	c.mu.Unlock()
	return ctx.Err()
}

// portal is a fake Nous portal: /api/oauth/device/code and /api/oauth/token. tokenSteps answers polls in order
// (the last one repeats).
type portal struct {
	t          *testing.T
	srv        *httptest.Server
	hits       atomic.Int32
	codeSteps  []func(http.ResponseWriter)
	codeCalls  atomic.Int32
	tokenSteps []func(http.ResponseWriter)
	tokenCalls atomic.Int32
	lastForm   sync.Map
}

func jsonReply(code int, v any) func(http.ResponseWriter) {
	return func(w http.ResponseWriter) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(v)
	}
}

// checkpoint is the Vercel Security Checkpoint page a non-browser client sometimes gets.
func checkpoint(code int) func(http.ResponseWriter) {
	return func(w http.ResponseWriter) {
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("X-Vercel-Mitigated", "challenge")
		w.Header().Set("Retry-After", "2")
		w.WriteHeader(code)
		_, _ = w.Write([]byte("<html><body>Vercel Security Checkpoint</body></html>"))
	}
}

var okCode = jsonReply(200, map[string]any{"device_code": "dev-123", "user_code": "ABCD-EFGH",
	"verification_uri": "https://portal.example/device", "verification_uri_complete": "https://portal.example/device?code=ABCD-EFGH",
	"expires_in": 600, "interval": 5})

const accessTok = "eyJhbGciOiJIUzI1NiJ9.access-token-value.sig"
const refreshTok = "refresh-token-value-0123456789"

var okToken = jsonReply(200, map[string]any{"access_token": accessTok, "refresh_token": refreshTok,
	"token_type": "Bearer", "expires_in": 3600, "scope": Scope})

func newPortal(t *testing.T) *portal {
	p := &portal{t: t, codeSteps: []func(http.ResponseWriter){okCode}}
	p.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		p.hits.Add(1)
		if q.Method != http.MethodPost || !strings.HasPrefix(q.Header.Get("Content-Type"), "application/x-www-form-urlencoded") {
			t.Errorf("%s %s content-type %q", q.Method, q.URL.Path, q.Header.Get("Content-Type"))
		}
		_ = q.ParseForm()
		for k := range q.PostForm {
			p.lastForm.Store(q.URL.Path+" "+k, q.PostForm.Get(k))
		}
		pick := func(steps []func(http.ResponseWriter), n int32) func(http.ResponseWriter) {
			return steps[min(int(n), len(steps)-1)]
		}
		switch q.URL.Path {
		case "/api/oauth/device/code":
			pick(p.codeSteps, p.codeCalls.Add(1)-1)(w)
		case "/api/oauth/token":
			pick(p.tokenSteps, p.tokenCalls.Add(1)-1)(w)
		default:
			http.NotFound(w, q)
		}
	}))
	t.Cleanup(p.srv.Close)
	return p
}

func (p *portal) form(path, key string) string {
	v, _ := p.lastForm.Load(path + " " + key)
	s, _ := v.(string)
	return s
}

func (p *portal) client(clk *fakeClock) *Client {
	return &Client{PortalURL: p.srv.URL, ClientID: "kheira-test", HTTP: p.srv.Client(), Now: clk.Now, Sleep: clk.Sleep}
}

func TestRequestDeviceCode(t *testing.T) {
	p := newPortal(t)
	dc, err := p.client(newFakeClock()).RequestDeviceCode(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if dc.UserCode != "ABCD-EFGH" || dc.DeviceCode != "dev-123" || dc.VerificationURL() != "https://portal.example/device?code=ABCD-EFGH" || dc.Interval != 5 || dc.ExpiresIn != 600 {
		t.Fatalf("device code = %+v", dc)
	}
	if got := p.form("/api/oauth/device/code", "client_id"); got != "kheira-test" {
		t.Fatalf("client_id = %q", got)
	}
	if got := p.form("/api/oauth/device/code", "scope"); got != "inference:invoke" {
		t.Fatalf("scope = %q", got)
	}
}

func TestRequestDeviceCodeRetriesCheckpointAnd5xx(t *testing.T) {
	p := newPortal(t)
	p.codeSteps = []func(http.ResponseWriter){checkpoint(429), checkpoint(403), func(w http.ResponseWriter) { w.WriteHeader(502) }, okCode}
	clk := newFakeClock()
	dc, err := p.client(clk).RequestDeviceCode(context.Background())
	if err != nil || dc.UserCode != "ABCD-EFGH" {
		t.Fatalf("after checkpoint: %+v, %v", dc, err)
	}
	if n := p.codeCalls.Load(); n != 4 {
		t.Fatalf("device code calls = %d, want 4", n)
	}
	if len(clk.sleeps) != 3 {
		t.Fatalf("backoff sleeps = %v", clk.sleeps)
	}
}

func TestRequestDeviceCodeGivesUpOnCheckpoint(t *testing.T) {
	p := newPortal(t)
	p.codeSteps = []func(http.ResponseWriter){checkpoint(429)}
	_, err := p.client(newFakeClock()).RequestDeviceCode(context.Background())
	if err == nil || !strings.Contains(err.Error(), "try again") {
		t.Fatalf("err = %v", err)
	}
}

func TestPollPendingSlowDownCheckpointThenToken(t *testing.T) {
	p := newPortal(t)
	p.tokenSteps = []func(http.ResponseWriter){
		jsonReply(400, map[string]string{"error": "authorization_pending"}),
		jsonReply(400, map[string]string{"error": "slow_down"}),
		checkpoint(403),
		func(w http.ResponseWriter) { w.WriteHeader(503) },
		jsonReply(400, map[string]string{"error": "authorization_pending"}),
		okToken,
	}
	clk := newFakeClock()
	c := p.client(clk)
	dc, err := c.RequestDeviceCode(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	tok, err := c.PollToken(context.Background(), dc)
	if err != nil {
		t.Fatal(err)
	}
	if tok.AccessToken != accessTok || tok.RefreshToken != refreshTok || !tok.ExpiresAt.Equal(clk.Now().Add(time.Hour)) {
		t.Fatalf("token = %+v", tok)
	}
	if got := p.form("/api/oauth/token", "grant_type"); got != DeviceCodeGrantType {
		t.Fatalf("grant_type = %q", got)
	}
	if got := p.form("/api/oauth/token", "device_code"); got != "dev-123" {
		t.Fatalf("device_code = %q", got)
	}
	// pending waits the returned interval (5s); slow_down grows it by 5s (RFC 8628 3.5); the checkpoint honours Retry-After.
	if len(clk.sleeps) < 3 || clk.sleeps[0] != 5*time.Second || clk.sleeps[1] != 10*time.Second || clk.sleeps[2] < 2*time.Second {
		t.Fatalf("sleeps = %v", clk.sleeps)
	}
	if last := clk.sleeps[len(clk.sleeps)-1]; last != 10*time.Second {
		t.Fatalf("interval after slow_down = %v, want 10s", last)
	}
}

func TestPollExpiredAndDenied(t *testing.T) {
	for _, tc := range []struct {
		name string
		step func(http.ResponseWriter)
		want error
	}{
		{"expired", jsonReply(400, map[string]string{"error": "expired_token"}), ErrExpired},
		{"denied", jsonReply(400, map[string]string{"error": "access_denied"}), ErrDenied},
		{"deadline", jsonReply(400, map[string]string{"error": "authorization_pending"}), ErrExpired},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newPortal(t)
			p.tokenSteps = []func(http.ResponseWriter){tc.step}
			c := p.client(newFakeClock())
			dc, err := c.RequestDeviceCode(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			if _, err = c.PollToken(context.Background(), dc); !errors.Is(err, tc.want) {
				t.Fatalf("err = %v, want %v", err, tc.want)
			}
		})
	}
}

func TestPollOtherOAuthErrorIsPlain(t *testing.T) {
	p := newPortal(t)
	p.tokenSteps = []func(http.ResponseWriter){jsonReply(400, map[string]string{"error": "invalid_client", "error_description": "unknown client"})}
	c := p.client(newFakeClock())
	dc, _ := c.RequestDeviceCode(context.Background())
	_, err := c.PollToken(context.Background(), dc)
	if err == nil || !strings.Contains(err.Error(), "invalid_client") || errors.Is(err, ErrExpired) {
		t.Fatalf("err = %v", err)
	}
}

// Owner change (Cheng 9 Dec: "Use Hermes's tag, I working with Hermes in every device"): with no [nous]
// client_id the default is Hermes's own client id, so sign-in works out of the box; core.toml can still override it.
func TestClientIDFromConfig(t *testing.T) {
	if DefaultClientID != "hermes-cli" || !Configured(DefaultClientID) {
		t.Fatalf("default client id = %q", DefaultClientID)
	}
	dir := t.TempDir()
	if id := ClientIDFromConfig(filepath.Join(dir, "missing.toml")); id != "hermes-cli" || !Configured(id) {
		t.Fatalf("missing file -> %q", id)
	}
	path := filepath.Join(dir, "core.toml")
	write := func(s string) {
		if err := os.WriteFile(path, []byte(s), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("[fleet]\nowner_login = \"a@b\"\nclient_id = \"wrong\"\n")
	if id := ClientIDFromConfig(path); id != "hermes-cli" {
		t.Fatalf("other section -> %q", id)
	}
	write("[nous]\nclient_id = \"\"\n")
	if id := ClientIDFromConfig(path); id != "hermes-cli" {
		t.Fatalf("empty client_id -> %q", id)
	}
	// The override wins: a Kheira id can replace Hermes's later.
	write("[fleet]\nowner_login = \"a@b\"\n\n[nous] # Nous sign-in\nclient_id = \"kheira-abc#1\" # ours\n[other]\nclient_id = \"x\"\n")
	if id := ClientIDFromConfig(path); id != "kheira-abc#1" || !Configured(id) {
		t.Fatalf("nous section -> %q", id)
	}
	// The old placeholder, written in by hand, still means "not set up" (no network call).
	write("[nous]\nclient_id = '" + PlaceholderClientID + "'\n")
	if id := ClientIDFromConfig(path); Configured(id) {
		t.Fatalf("placeholder counts as configured: %q", id)
	}
}

func openVault(t *testing.T) (*vault.Vault, string) {
	dir := t.TempDir()
	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return v, dir
}

// noClearText fails when any file under dir holds needle.
func noClearText(t *testing.T, dir string, needles ...string) {
	t.Helper()
	_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		b, _ := os.ReadFile(path)
		for _, n := range needles {
			if bytes.Contains(b, []byte(n)) {
				t.Errorf("%s holds a token in clear", path)
			}
		}
		return nil
	})
}

func TestSaveTokensToVault(t *testing.T) {
	v, dir := openVault(t)
	exp := time.Date(2026, 12, 9, 11, 0, 0, 0, time.UTC)
	if SignedIn(v) {
		t.Fatal("signed in before any token")
	}
	if err := SaveTokens(v, "human:cheng", Token{AccessToken: accessTok, RefreshToken: refreshTok, ExpiresAt: exp}); err != nil {
		t.Fatal(err)
	}
	// A second sign-in rotates instead of failing with "exists".
	if err := SaveTokens(v, "human:cheng", Token{AccessToken: accessTok + "2", RefreshToken: refreshTok + "2", ExpiresAt: exp}); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{SecretAccess: accessTok + "2", SecretRefresh: refreshTok + "2", SecretExpiresAt: exp.Format(time.RFC3339)} {
		got, err := v.Use(vault.ScopeNode, name, "core", "test", "")
		if err != nil || string(got) != want {
			t.Fatalf("%s = %q, %v", name, got, err)
		}
	}
	if !SignedIn(v) {
		t.Fatal("not signed in after save")
	}
	noClearText(t, dir, accessTok, refreshTok)
	if err := ClearTokens(v, "human:cheng"); err != nil {
		t.Fatal(err)
	}
	if SignedIn(v) {
		t.Fatal("signed in after sign-out")
	}
	if _, err := v.Use(vault.ScopeNode, SecretAccess, "core", "test", ""); err == nil {
		t.Fatal("access token still usable after sign-out")
	}
	if err := ClearTokens(v, "human:cheng"); err != nil {
		t.Fatalf("second sign-out: %v", err)
	}
}

func TestManagerPlaceholderMakesNoNetworkCall(t *testing.T) {
	p := newPortal(t)
	v, _ := openVault(t)
	m := &Manager{PortalURL: p.srv.URL, HTTP: p.srv.Client()}
	_, err := m.Start(context.Background(), PlaceholderClientID, v, "human:cheng")
	var e *errs.Error
	if !errors.Is(err, ErrNotConfigured) || !errors.As(err, &e) || e.Message != NotConfiguredMessage {
		t.Fatalf("err = %v", err)
	}
	if NotConfiguredMessage != "Nous sign-in is not set up yet (Kheira has no Nous client id); use an API key" {
		t.Fatalf("message = %q", NotConfiguredMessage)
	}
	if st := m.Status(PlaceholderClientID, v); st.State != StateNotConfigured {
		t.Fatalf("state = %+v", st)
	}
	if n := p.hits.Load(); n != 0 {
		t.Fatalf("portal hit %d times with the placeholder id", n)
	}
}

func waitState(t *testing.T, m *Manager, id string, v *vault.Vault, want string) Status {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		st := m.Status(id, v)
		if st.State == want {
			return st
		}
		if time.Now().After(deadline) {
			t.Fatalf("state = %+v, want %s", st, want)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestManagerSignInAndOut(t *testing.T) {
	p := newPortal(t)
	release := make(chan struct{})
	p.tokenSteps = []func(http.ResponseWriter){
		func(w http.ResponseWriter) {
			<-release
			jsonReply(400, map[string]string{"error": "authorization_pending"})(w)
		},
		okToken,
	}
	v, dir := openVault(t)
	clk := newFakeClock()
	m := &Manager{PortalURL: p.srv.URL, HTTP: p.srv.Client(), Now: clk.Now, Sleep: clk.Sleep}
	if st := m.Status("kheira-test", v); st.State != StateSignedOut {
		t.Fatalf("fresh state = %+v", st)
	}
	pend, err := m.Start(context.Background(), "kheira-test", v, "human:cheng")
	if err != nil || pend.UserCode != "ABCD-EFGH" || pend.VerificationURL == "" {
		t.Fatalf("start = %+v, %v", pend, err)
	}
	st := m.Status("kheira-test", v)
	if st.State != StatePending || st.UserCode != "ABCD-EFGH" {
		t.Fatalf("pending state = %+v", st)
	}
	// A second start while pending returns the same code (no second device code).
	if again, err := m.Start(context.Background(), "kheira-test", v, "human:cheng"); err != nil || again.UserCode != pend.UserCode || p.codeCalls.Load() != 1 {
		t.Fatalf("second start = %+v, %v, calls %d", again, err, p.codeCalls.Load())
	}
	close(release)
	st = waitState(t, m, "kheira-test", v, StateSignedIn)
	raw, _ := json.Marshal(st)
	if bytes.Contains(raw, []byte(accessTok)) || bytes.Contains(raw, []byte(refreshTok)) {
		t.Fatalf("status leaks a token: %s", raw)
	}
	noClearText(t, dir, accessTok, refreshTok)
	if err := m.SignOut(v, "human:cheng"); err != nil {
		t.Fatal(err)
	}
	if st := m.Status("kheira-test", v); st.State != StateSignedOut {
		t.Fatalf("after sign-out = %+v", st)
	}
}

func TestManagerExpiredAndDenied(t *testing.T) {
	for _, code := range []string{"expired_token", "access_denied"} {
		t.Run(code, func(t *testing.T) {
			p := newPortal(t)
			p.tokenSteps = []func(http.ResponseWriter){jsonReply(400, map[string]string{"error": code})}
			v, _ := openVault(t)
			clk := newFakeClock()
			m := &Manager{PortalURL: p.srv.URL, HTTP: p.srv.Client(), Now: clk.Now, Sleep: clk.Sleep}
			if _, err := m.Start(context.Background(), "kheira-test", v, "human:cheng"); err != nil {
				t.Fatal(err)
			}
			st := waitState(t, m, "kheira-test", v, StateExpired)
			if st.Message == "" || st.UserCode != "" || SignedIn(v) {
				t.Fatalf("state = %+v", st)
			}
		})
	}
}

// v1.2.0 N2b: the first [nous] entry that counts wins, across repeated tables, and CRLF files read the same.
func TestNousConfigFirstEntryWins(t *testing.T) {
	p := filepath.Join(t.TempDir(), "core.toml")
	body := "[nous]\r\nclient_id = \"\"\r\nauth = \"subscription\"\r\n[other]\r\nk = 1\r\n[nous]\r\nclient_id = 'second'\r\nauth = \"api_key\"\r\n"
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if id, mode := ClientIDFromConfig(p), ModeFromConfig(p); id != "second" || mode != ModeSubscription {
		t.Fatalf("got %q %q", id, mode)
	}
}

// Old core.toml files wrote [nous] values without quotes; a junk line elsewhere in the file changes nothing.
func TestNousConfigBareValues(t *testing.T) {
	p := filepath.Join(t.TempDir(), "core.toml")
	const nous = "[nous]\nauth = api_key\nclient_id = kheira-abc\n"
	for _, body := range []string{nous, "not toml at all\n[other]\nk = bare\n" + nous + "[fleet]\ngarbage\n"} {
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if id, mode := ClientIDFromConfig(p), ModeFromConfig(p); id != "kheira-abc" || mode != ModeAPIKey {
			t.Errorf("%q: got %q %q", body, id, mode)
		}
	}
}
