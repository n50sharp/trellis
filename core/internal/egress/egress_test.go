package egress_test

// Tests for the egress proxy (E19-S02, E19-S04). The upstream is a local httptest TLS server whose
// certificate is in the client pool; profile hosts are test names (*.trellis.internal is permitted by
// the default policy) that the test client dials to the local listener. No test touches the network.

import (
	"bufio"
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
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/claudebridge"
	"trellis.dev/core/internal/egress"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/telemetry"
	"trellis.dev/core/internal/testkit"
	"trellis.dev/core/internal/version"
)

const (
	testSecret = "sk-ant-test-0123456789abcdefXYZ"
	webSecret  = "pa$$:w/rd+key=&?#%"
)

type useCall struct{ scope, name, principal, purpose, profile string }

// fakeVault holds secrets by "scope/name"; it is the process edge where the real vault plugs in.
type fakeVault struct {
	mu     sync.Mutex
	values map[string]string
	calls  []useCall
}

func (v *fakeVault) Use(scope, name, principal, purpose, profile string) ([]byte, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.calls = append(v.calls, useCall{scope, name, principal, purpose, profile})
	if s, ok := v.values[scope+"/"+name]; ok {
		return []byte(s), nil
	}
	return nil, errs.New(errs.E_NOT_FOUND, "no secret "+name+" in scope "+scope)
}

func (v *fakeVault) Values() [][]byte {
	v.mu.Lock()
	defer v.mu.Unlock()
	var out [][]byte
	for _, s := range v.values {
		out = append(out, []byte(s))
	}
	return out
}

func (v *fakeVault) NamedValues() map[string][]byte {
	v.mu.Lock()
	defer v.mu.Unlock()
	out := map[string][]byte{}
	for k, s := range v.values {
		out[k[strings.IndexByte(k, '/')+1:]] = []byte(s)
	}
	return out
}

func testEngine(t *testing.T) *policy.Engine {
	t.Helper()
	return testkit.PolicyEngine(t)
}

type env struct {
	t        *testing.T
	upstream *httptest.Server
	hits     atomic.Int64
	h        *egress.Handler
	vault    *fakeVault
	ledger   *ledger.Writer
	proxy    *httptest.Server
	rec      *telemetry.Recorder
}

// newEnv starts an upstream TLS server running upHandler and a proxy for principal over profiles.
func newEnv(t *testing.T, principal, toml string, upHandler http.HandlerFunc) *env {
	t.Helper()
	e := &env{t: t}
	e.upstream = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.hits.Add(1)
		upHandler(w, r)
	}))
	e.upstream.StartTLS()
	t.Cleanup(e.upstream.Close)

	pool := x509.NewCertPool()
	pool.AddCert(e.upstream.Certificate())
	addr := e.upstream.Listener.Addr().String()
	client := &http.Client{Transport: &http.Transport{
		TLSClientConfig: &tls.Config{RootCAs: pool, ServerName: "example.com"},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, addr)
		},
	}}

	profiles, err := egress.Parse([]byte(toml))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	w, err := ledger.Open(filepath.Join(t.TempDir(), "ledger.db"), "n-test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = w.Close() })
	e.ledger = w
	e.vault = &fakeVault{values: map[string]string{"node/anthropic": testSecret, "node/webkey": webSecret}}
	e.rec = telemetry.NewRecorder(telemetry.Config{})
	e.h = &egress.Handler{Profiles: profiles, Vault: e.vault, Policy: testkit.PolicyEngine(t), Ledger: w, Recorder: e.rec, Client: client}
	e.h.Refresh()
	e.proxy = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		e.h.ServeHTTP(rw, r.WithContext(api.WithPrincipal(r.Context(), principal, api.Peer{PID: 4242})))
	}))
	t.Cleanup(e.proxy.Close)
	return e
}

func (e *env) do(method, path string, hdr map[string]string, body string) *http.Response {
	e.t.Helper()
	req, err := http.NewRequest(method, e.proxy.URL+path, strings.NewReader(body))
	if err != nil {
		e.t.Fatal(err)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatalf("%s %s: %v", method, path, err)
	}
	return resp
}

func (e *env) decisions() []map[string]any {
	e.t.Helper()
	evs, err := e.ledger.Read(0, 500)
	if err != nil {
		e.t.Fatal(err)
	}
	var out []map[string]any
	for _, ev := range evs {
		if ev.Kind != "policy_decision" {
			continue
		}
		var p map[string]any
		if err := json.Unmarshal(ev.Payload, &p); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, p)
	}
	return out
}

func errorCode(t *testing.T, resp *http.Response) string {
	t.Helper()
	defer resp.Body.Close()
	var body struct {
		Error errs.Error `json:"error"`
	}
	raw, _ := io.ReadAll(resp.Body)
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("error body %q: %v", raw, err)
	}
	return body.Error.Code
}

const anthropicProfile = `
# model provider through the core
[profile.anthropic]
base_url = "https://api.trellis.internal/base"
secret = "anthropic"
header = "x-api-key"
timeout_s = 30
agents = ["coder", "other"]

[profile.bearer]
base_url = "https://oai.trellis.internal"
secret = "anthropic"
header = "authorization"
scheme = "Bearer"
agents = ["coder"]
`

func TestKeyInjectedAndCallerAuthDropped(t *testing.T) {
	var got http.Header
	var gotURL string
	var gotBody string
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {
		got, gotURL = r.Header.Clone(), r.URL.String()
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true}`)
	})
	resp := e.do("POST", "/egress/anthropic/v1/messages?beta=1", map[string]string{
		"Authorization":     "Bearer agent-forged",
		"X-Api-Key":         "agent-forged",
		"Api-Key":           "agent-forged",
		"Cookie":            "a=b",
		"X-Trellis-Purpose": "chat",
		"X-Trellis-Secret":  "other",
		"Anthropic-Version": "2023-06-01",
	}, `{"model":"m"}`)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != `{"ok":true}` {
		t.Fatalf("status %d body %q", resp.StatusCode, body)
	}
	if got.Get("X-Api-Key") != testSecret {
		t.Fatalf("upstream x-api-key = %q, want the injected secret", got.Get("X-Api-Key"))
	}
	for _, k := range []string{"Authorization", "Api-Key", "Cookie", "X-Trellis-Purpose", "X-Trellis-Secret"} {
		if v := got.Values(k); len(v) != 0 {
			t.Errorf("upstream got caller header %s = %q", k, v)
		}
	}
	if got.Get("Anthropic-Version") != "2023-06-01" || gotBody != `{"model":"m"}` || gotURL != "/base/v1/messages?beta=1" {
		t.Fatalf("forwarded request wrong: version=%q body=%q url=%q", got.Get("Anthropic-Version"), gotBody, gotURL)
	}
	want := []useCall{
		{"agent:coder", "anthropic", "agent:coder", "chat", "anthropic"},
		{"node", "anthropic", "agent:coder", "chat", "anthropic"},
	}
	if fmt.Sprint(e.vault.calls) != fmt.Sprint(want) {
		t.Fatalf("vault calls %v, want %v (own scope first, then node)", e.vault.calls, want)
	}

	// Bearer scheme, default purpose.
	resp = e.do("GET", "/egress/bearer/v1/models", nil, "")
	resp.Body.Close()
	if resp.StatusCode != 200 || got.Get("Authorization") != "Bearer "+testSecret {
		t.Fatalf("bearer: status %d authorization %q", resp.StatusCode, got.Get("Authorization"))
	}
	if last := e.vault.calls[len(e.vault.calls)-1]; last.purpose != "unspecified" {
		t.Fatalf("default purpose = %q", last.purpose)
	}
}

func TestPolicyAndAccessCodes(t *testing.T) {
	toml := anthropicProfile + `
[profile.unknownhost]
base_url = "https://unknown.example.org"
agents = ["coder"]
[profile.metadata]
base_url = "http://169.254.169.254/latest"
agents = ["coder"]
[profile.lo1]
base_url = "https://LOCALHOST./v1"
agents = ["coder"]
[profile.lo2]
base_url = "https://127.0.0.2:8443"
agents = ["coder"]
[profile.lo3]
base_url = "https://[::1]:443"
agents = ["coder"]
`
	e := newEnv(t, "agent:coder", toml, func(w http.ResponseWriter, r *http.Request) {})
	cases := []struct {
		path   string
		status int
		code   string
	}{
		{"/egress/nope/v1", 404, errs.E_NOT_FOUND},
		{"/egress/unknownhost/x", 403, errs.E_POLICY_ASK},
		{"/egress/metadata/x", 403, errs.E_POLICY_FORBID},
		{"/egress/lo1/x", 403, errs.E_POLICY_FORBID},
		{"/egress/lo2/x", 403, errs.E_POLICY_FORBID},
		{"/egress/lo3/x", 403, errs.E_POLICY_FORBID},
		{"/egress/anthropic/a/../../b", 400, errs.E_BAD_REQUEST},
	}
	for _, c := range cases {
		resp := e.do("GET", c.path, nil, "")
		if resp.StatusCode != c.status {
			t.Errorf("%s: status %d, want %d", c.path, resp.StatusCode, c.status)
		}
		if code := errorCode(t, resp); code != c.code {
			t.Errorf("%s: code %s, want %s", c.path, code, c.code)
		}
	}
	if n := e.hits.Load(); n != 0 {
		t.Fatalf("upstream saw %d requests; refused requests must not connect", n)
	}
	decs := e.decisions()
	if len(decs) != 5 {
		t.Fatalf("policy_decision events = %d, want 5 (1 ask + 4 forbid): %v", len(decs), decs)
	}
	if decs[0]["decision"] != "ask" || decs[0]["action"] != "net.request" {
		t.Fatalf("first decision %v", decs[0])
	}
	res := decs[2]["resource"].(map[string]any)
	if decs[2]["decision"] != "forbid" || res["host"] != "LOCALHOST." || res["attrs"].(map[string]any)["profile"] != "lo1" {
		t.Fatalf("loopback decision %v", decs[2])
	}
	if ids := fmt.Sprint(decs[3]["policy_ids"]); ids != "[forbid-net-metadata-and-loopback]" {
		t.Fatalf("loopback policy ids %s", ids)
	}

	// An agent the profile does not list.
	e2 := newEnv(t, "agent:stranger", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {})
	resp := e2.do("GET", "/egress/anthropic/v1/models", nil, "")
	if resp.StatusCode != 403 || errorCode(t, resp) != errs.E_FORBIDDEN {
		t.Fatalf("agent not in profile: status %d", resp.StatusCode)
	}
	if e2.hits.Load() != 0 || len(e2.vault.calls) != 0 {
		t.Fatal("refused agent reached the upstream or the vault")
	}
}

func TestPermitIsAudited(t *testing.T) {
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {})
	resp := e.do("GET", "/egress/anthropic/v1/models", nil, "")
	resp.Body.Close()
	decs := e.decisions()
	if resp.StatusCode != 200 || len(decs) != 1 || decs[0]["decision"] != "permit" {
		t.Fatalf("status %d decisions %v (first permit is sampled)", resp.StatusCode, decs)
	}
}

func TestSSEStreamsBeforeUpstreamFinishes(t *testing.T) {
	release := make(chan struct{})
	finished := make(chan struct{})
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {
		defer close(finished)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: one\ndata: {\"n\":1}\n\n")
		w.(http.Flusher).Flush()
		<-release
		_, _ = io.WriteString(w, "event: two\ndata: {\"n\":2}\n\n")
	})
	resp := e.do("POST", "/egress/anthropic/v1/messages", nil, "{}")
	defer resp.Body.Close()
	if resp.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("content-type %q", resp.Header.Get("Content-Type"))
	}
	br := bufio.NewReader(resp.Body)
	first := readEvent(t, br)
	select {
	case <-finished:
		t.Fatal("upstream finished before the first event reached the agent")
	default:
	}
	if !strings.Contains(first, `{"n":1}`) {
		t.Fatalf("first event %q", first)
	}
	close(release)
	if second := readEvent(t, br); !strings.Contains(second, `{"n":2}`) {
		t.Fatalf("second event %q", second)
	}
}

func readEvent(t *testing.T, br *bufio.Reader) string {
	t.Helper()
	var b strings.Builder
	done := make(chan error, 1)
	go func() {
		for {
			line, err := br.ReadString('\n')
			b.WriteString(line)
			if err != nil || line == "\n" {
				done <- err
				return
			}
		}
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("read event: %v (got %q)", err, b.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("event did not arrive within 2s")
	}
	return b.String()
}

func TestClientDisconnectCancelsUpstream(t *testing.T) {
	canceled := make(chan struct{})
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "data: start\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			close(canceled)
		case <-time.After(5 * time.Second):
		}
	})
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, "GET", e.proxy.URL+"/egress/anthropic/v1/stream", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	readEvent(t, bufio.NewReader(resp.Body))
	cancel()
	resp.Body.Close()
	select {
	case <-canceled:
	case <-time.After(2 * time.Second):
		t.Fatal("upstream request was not canceled after the agent went away")
	}
}

func TestResponseRedactedAcrossChunks(t *testing.T) {
	half := len(testSecret) / 2
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "echo: "+testSecret[:half])
		w.(http.Flusher).Flush()
		time.Sleep(30 * time.Millisecond)
		_, _ = io.WriteString(w, testSecret[half:]+" b64="+base64.StdEncoding.EncodeToString([]byte(testSecret))+
			" q="+url.QueryEscape(webSecret)+" p="+url.PathEscape(webSecret)+" end")
	})
	resp := e.do("GET", "/egress/anthropic/v1/echo/"+testSecret, nil, "")
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	s := string(body)
	if strings.Contains(s, testSecret) || strings.Contains(s, base64.RawStdEncoding.EncodeToString([]byte(testSecret))) {
		t.Fatalf("secret leaked in body %q", s)
	}
	if strings.Count(s, "[redacted:anthropic]") != 2 || strings.Count(s, "[redacted:webkey]") != 2 || !strings.HasSuffix(s, " end") {
		t.Fatalf("body %q: want 2+2 redactions and the tail intact", s)
	}
	for _, en := range e.rec.Snapshot() {
		if strings.Contains(en.Text, testSecret) {
			t.Fatalf("flight recorder holds the secret: %q", en.Text)
		}
	}
}

type failingTransport struct{}

func (failingTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("dial upstream: bad key " + testSecret)
}

func TestUpstreamErrorTextRedacted(t *testing.T) {
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {})
	e.h.Client = &http.Client{Transport: failingTransport{}}
	resp := e.do("GET", "/egress/anthropic/v1/models", nil, "")
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 502 || !strings.Contains(string(raw), errs.E_PROVIDER) {
		t.Fatalf("status %d body %q", resp.StatusCode, raw)
	}
	if strings.Contains(string(raw), testSecret) || !strings.Contains(string(raw), "[redacted:anthropic]") {
		t.Fatalf("upstream error not redacted: %q", raw)
	}
}

func TestNoVaultIsUnavailable(t *testing.T) {
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {})
	e.h.Vault = nil
	resp := e.do("GET", "/egress/anthropic/v1/models", nil, "")
	if resp.StatusCode != 503 || errorCode(t, resp) != errs.E_UNAVAILABLE || e.hits.Load() != 0 {
		t.Fatalf("status %d hits %d", resp.StatusCode, e.hits.Load())
	}
}

func TestDefaultClientRefusesLoopback(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	_, err = egress.DefaultClient().Get("http://" + ln.Addr().String() + "/")
	if err == nil || !strings.Contains(err.Error(), "refusing") {
		t.Fatalf("DefaultClient dialed loopback: %v", err)
	}
}

type trailingReadGateBody struct {
	io.ReadCloser
	reads     atomic.Int32
	allowTail <-chan struct{}
	tailDone  chan struct{}
	tailOnce  sync.Once
}

func (b *trailingReadGateBody) Read(p []byte) (int, error) {
	if b.reads.Add(1) > 1 {
		<-b.allowTail
		n, err := b.ReadCloser.Read(p)
		b.tailOnce.Do(func() { close(b.tailDone) })
		return n, err
	}
	return b.ReadCloser.Read(p)
}

// TestStreamingResponseKeepsRequestBodyOpenForUpstream pins this race: when upstream sends
// response headers before net/http's transport finishes its trailing body Read/Close, WriteHeader
// on the proxy must not close r.Body under it (requires ResponseController.EnableFullDuplex).
func TestStreamingResponseKeepsRequestBodyOpenForUpstream(t *testing.T) {
	release := make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		<-release
		_, _ = io.WriteString(w, "ok")
	})

	allowTail := make(chan struct{})
	tailDone := make(chan struct{})
	orig := e.proxy.Config.Handler
	e.proxy.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = &trailingReadGateBody{ReadCloser: r.Body, allowTail: allowTail, tailDone: tailDone}
		orig.ServeHTTP(w, r)
	})

	resp := e.do("POST", "/egress/anthropic/v1/messages", nil, "{}")
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("status %d", resp.StatusCode)
	}
	// Let the upstream transport perform its trailing EOF check on r.Body after response headers arrived.
	close(allowTail)
	select {
	case <-tailDone:
	case <-time.After(2 * time.Second):
		t.Fatal("upstream transport did not perform trailing body read")
	}
	close(release)
	body, err := io.ReadAll(resp.Body)
	if err != nil || string(body) != "ok" {
		t.Fatalf("body %q err=%v rec=%v", body, err, e.rec.Snapshot())
	}
}

func TestDefaultUserAgentAndCallerOverride(t *testing.T) {
	var seenUA []string
	e := newEnv(t, "agent:coder", anthropicProfile, func(w http.ResponseWriter, r *http.Request) {
		seenUA = append(seenUA, r.Header.Get("User-Agent"))
		w.WriteHeader(200)
	})

	// 1. Caller omits User-Agent (like Node's http.request): core sets Trellis/<version>.
	req := httptest.NewRequest("GET", "/egress/anthropic/v1/models", nil).WithContext(api.WithPrincipal(context.Background(), "agent:coder", api.Peer{PID: 4242}))
	rw := httptest.NewRecorder()
	e.h.ServeHTTP(rw, req)
	if rw.Code != 200 {
		t.Fatalf("no-UA status = %d body=%s", rw.Code, rw.Body.String())
	}

	// 2. Caller sets an empty User-Agent: core still sets Trellis/<version>.
	reqEmpty := httptest.NewRequest("GET", "/egress/anthropic/v1/models", nil).WithContext(api.WithPrincipal(context.Background(), "agent:coder", api.Peer{PID: 4242}))
	reqEmpty.Header.Set("User-Agent", "")
	rwEmpty := httptest.NewRecorder()
	e.h.ServeHTTP(rwEmpty, reqEmpty)
	if rwEmpty.Code != 200 {
		t.Fatalf("empty-UA status = %d", rwEmpty.Code)
	}

	// 3. Caller sets a custom User-Agent: core preserves it.
	resp := e.do("GET", "/egress/anthropic/v1/models", map[string]string{"User-Agent": "CustomClient/2.0"}, "")
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("custom-UA status = %d", resp.StatusCode)
	}

	wantDefault := "Trellis/" + version.Version + " (+https://trellis)"
	if len(seenUA) != 3 || seenUA[0] != wantDefault || seenUA[1] != wantDefault || seenUA[2] != "CustomClient/2.0" {
		t.Fatalf("upstream User-Agent headers = %q, want [%q, %q, %q]", seenUA, wantDefault, wantDefault, "CustomClient/2.0")
	}
	if strings.Contains(seenUA[0], "Go-http-client") {
		t.Fatalf("default User-Agent must not be Go-http-client: %q", seenUA[0])
	}
}

func TestAuxPrincipalModelListOnMissionerProfile(t *testing.T) {
	const missionerOnly = `
[profile.nous]
base_url = "https://api.trellis.internal"
secret = "anthropic"
header = "authorization"
scheme = "Bearer"
agents = ["missioner"]
`
	var gotAuth string
	e := newEnv(t, "aux", missionerOnly, func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"hermes-4-70b"}]}`)
	})

	// aux gets through for GET .../v1/models with X-Trellis-Purpose: model even though agents = ["missioner"].
	resp := e.do("GET", "/egress/nous/v1/models", map[string]string{"X-Trellis-Purpose": "model"}, "")
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(body), "hermes-4-70b") {
		t.Fatalf("aux model list: status %d body %q", resp.StatusCode, body)
	}
	if gotAuth != "Bearer "+testSecret {
		t.Fatalf("upstream authorization = %q, want Bearer secret", gotAuth)
	}
	if decs := e.decisions(); len(decs) != 1 || decs[0]["decision"] != "permit" {
		t.Fatalf("expected audited permit decision, got %v", decs)
	}

	// Missing purpose, wrong method, or non-models route remain forbidden for aux.
	for _, tc := range []struct {
		method string
		path   string
		hdr    map[string]string
	}{
		{"GET", "/egress/nous/v1/models", nil},
		{"POST", "/egress/nous/v1/models", map[string]string{"X-Trellis-Purpose": "model"}},
		{"GET", "/egress/nous/v1/chat/completions", map[string]string{"X-Trellis-Purpose": "model"}},
	} {
		r := e.do(tc.method, tc.path, tc.hdr, "")
		if r.StatusCode != 403 || errorCode(t, r) != errs.E_FORBIDDEN {
			t.Errorf("%s %s %v: status %d, want 403 E_FORBIDDEN", tc.method, tc.path, tc.hdr, r.StatusCode)
		}
	}

	// Other non-listed agents are still forbidden even on GET .../v1/models with purpose=model.
	eOther := newEnv(t, "agent:stranger", missionerOnly, func(w http.ResponseWriter, r *http.Request) {})
	rOther := eOther.do("GET", "/egress/nous/v1/models", map[string]string{"X-Trellis-Purpose": "model"}, "")
	if rOther.StatusCode != 403 || errorCode(t, rOther) != errs.E_FORBIDDEN {
		t.Fatalf("stranger model list: status %d, want 403 E_FORBIDDEN", rOther.StatusCode)
	}
}

// Tool fetches (makeCoreFetch, profile "web", X-Trellis-Purpose: tool) work even when
// [profile.web] is not in egress.toml, using X-Trellis-Target, forwarding Host/UA, and following
// safe GET/HEAD redirects while still enforcing host policy on both initial and redirect targets.
func TestD25ToolFetchImageAndRedirect(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\nfake-png-bytes")
	var seen []string
	e := newEnv(t, "agent:overlord-assist", "", func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.Host+" "+r.URL.RequestURI()+" ua="+r.Header.Get("User-Agent"))
		switch r.URL.Path {
		case "/images/cat.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png)
		case "/redirect":
			http.Redirect(w, r, "https://upload.wikimedia.org/final.png", http.StatusFound)
		case "/final.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png)
		case "/redir-metadata":
			http.Redirect(w, r, "http://169.254.169.254/latest", http.StatusFound)
		default:
			http.NotFound(w, r)
		}
	})

	// 1. Direct GET for an image path with X-Trellis-Target -> 200 with image bytes.
	resp := e.do("GET", "/egress/web/images/cat.png?w=200", map[string]string{
		"User-Agent":        "",
		"X-Trellis-Purpose": "tool",
		"X-Trellis-Target":  "https://upload.wikimedia.org/images/cat.png?w=200",
	}, "")
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(body) != string(png) {
		t.Fatalf("image fetch: status %d body %q, want 200 %q", resp.StatusCode, body, png)
	}

	// 2. Redirect to another public host -> followed, 200 with image bytes.
	resp2 := e.do("GET", "/egress/web/redirect", map[string]string{
		"User-Agent":        "",
		"X-Trellis-Purpose": "tool",
		"X-Trellis-Target":  "https://www.gstatic.com/redirect",
	}, "")
	body2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != 200 || string(body2) != string(png) {
		t.Fatalf("redirect fetch: status %d body %q, want 200 %q", resp2.StatusCode, body2, png)
	}

	// Verify Host and non-Go User-Agent reached upstream.
	if len(seen) != 3 {
		t.Fatalf("upstream requests = %v, want 3", seen)
	}
	if !strings.HasPrefix(seen[0], "GET upload.wikimedia.org /images/cat.png?w=200 ua=Trellis/") {
		t.Fatalf("unexpected first upstream request: %q", seen[0])
	}
	if !strings.HasPrefix(seen[1], "GET www.gstatic.com /redirect ua=Trellis/") ||
		!strings.HasPrefix(seen[2], "GET upload.wikimedia.org /final.png ua=Trellis/") {
		t.Fatalf("unexpected redirect upstream requests: %v", seen[1:])
	}

	// 3. Policy still forbids metadata/loopback targets and redirects to them.
	forb := e.do("GET", "/egress/web/latest", map[string]string{
		"X-Trellis-Purpose": "tool",
		"X-Trellis-Target":  "http://169.254.169.254/latest",
	}, "")
	if forb.StatusCode != 403 || errorCode(t, forb) != errs.E_POLICY_FORBID {
		t.Fatalf("metadata target: status %d, want 403 E_POLICY_FORBID", forb.StatusCode)
	}
	redirForb := e.do("GET", "/egress/web/redir-metadata", map[string]string{
		"X-Trellis-Purpose": "tool",
		"X-Trellis-Target":  "https://www.gstatic.com/redir-metadata",
	}, "")
	if redirForb.StatusCode != 403 || errorCode(t, redirForb) != errs.E_POLICY_FORBID {
		t.Fatalf("redirect to metadata: status %d, want 403 E_POLICY_FORBID", redirForb.StatusCode)
	}
}

// Tests for the claude-bridge profile kind: model calls answered by the local Claude Code CLI.

const claudeProfile = `
[profile.claude]
kind = "claude-bridge"
agents = ["coder"]
`

type fakeDecider struct {
	effect policy.Effect
	mu     sync.Mutex
	reqs   []policy.Request
}

func (d *fakeDecider) Decide(r policy.Request) policy.Decision {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.reqs = append(d.reqs, r)
	return policy.Decision{Effect: d.effect}
}

type refusingBudget struct{}

func (refusingBudget) Check(context.Context, string) (*budget.Refusal, error) {
	return &budget.Refusal{Period: "day", SpentUSD: 2, LimitUSD: 1}, nil
}

func newBridgeEnv(t *testing.T, toml string, answer func(context.Context, []byte, io.Writer) error) (*env, *fakeDecider) {
	t.Helper()
	e := newEnv(t, "agent:coder", toml, func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "the upstream must not be called", http.StatusTeapot)
	})
	d := &fakeDecider{effect: policy.Permit}
	e.h.Policy = d
	e.h.Bridge = egress.Bridge{Messages: answer}
	return e, d
}

func sseEvent(name, data string) string { return "event: " + name + "\ndata: " + data + "\n\n" }

func TestClaudeBridgeStreamsThroughRedactor(t *testing.T) {
	const reqBody = `{"model":"m","messages":[{"role":"user","content":"hi"}],"stream":true}`
	var gotBody atomic.Value
	e, d := newBridgeEnv(t, claudeProfile, func(_ context.Context, body []byte, w io.Writer) error {
		gotBody.Store(string(body))
		delta := sseEvent("content_block_delta", `{"type":"content_block_delta","delta":{"text":"`+testSecret+`"}}`)
		cut := strings.Index(delta, testSecret) + len(testSecret)/2
		for _, part := range []string{sseEvent("message_start", `{"type":"message_start"}`), delta[:cut], delta[cut:], sseEvent("message_stop", `{"type":"message_stop"}`)} {
			if _, err := io.WriteString(w, part); err != nil {
				return err
			}
		}
		return nil
	})
	resp := e.do(http.MethodPost, "/egress/claude/v1/messages", map[string]string{"Content-Type": "application/json"}, reqBody)
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("status %d content-type %q body %s", resp.StatusCode, resp.Header.Get("Content-Type"), raw)
	}
	if got, _ := gotBody.Load().(string); got != reqBody {
		t.Fatalf("bridge got body %q, want %q", got, reqBody)
	}
	out := string(raw)
	if !strings.Contains(out, "message_start") || !strings.Contains(out, "message_stop") || strings.Contains(out, testSecret) {
		t.Fatalf("stream = %q", out)
	}
	if e.hits.Load() != 0 {
		t.Fatalf("upstream hits = %d, want 0", e.hits.Load())
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.reqs) == 0 || d.reqs[0].Resource.Host != "claude-cli" {
		t.Fatalf("policy saw %+v, want Resource.Host claude-cli", d.reqs)
	}
}

func TestClaudeBridgeKeepsPolicyAndBudget(t *testing.T) {
	var calls atomic.Int64
	bridge := func(context.Context, []byte, io.Writer) error {
		calls.Add(1)
		return nil
	}
	t.Run("forbid", func(t *testing.T) {
		e, d := newBridgeEnv(t, claudeProfile, bridge)
		d.effect = policy.Forbid
		resp := e.do(http.MethodPost, "/egress/claude/v1/messages", nil, `{}`)
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("status %d, want 403", resp.StatusCode)
		}
		if calls.Load() != 0 || e.hits.Load() != 0 {
			t.Fatalf("bridge calls %d, upstream hits %d, want 0", calls.Load(), e.hits.Load())
		}
	})
	t.Run("budget", func(t *testing.T) {
		e, _ := newBridgeEnv(t, claudeProfile, bridge)
		e.h.Budget = refusingBudget{}
		resp := e.do(http.MethodPost, "/egress/claude/v1/messages", nil, `{}`)
		resp.Body.Close()
		if resp.StatusCode != http.StatusPaymentRequired {
			t.Fatalf("status %d, want 402", resp.StatusCode)
		}
		if calls.Load() != 0 || e.hits.Load() != 0 {
			t.Fatalf("bridge calls %d, upstream hits %d, want 0", calls.Load(), e.hits.Load())
		}
	})
}

func TestClaudeBridgeTimeout(t *testing.T) {
	t.Run("default", func(t *testing.T) {
		var left atomic.Int64
		e, _ := newBridgeEnv(t, claudeProfile, func(ctx context.Context, _ []byte, w io.Writer) error {
			if dl, ok := ctx.Deadline(); ok {
				left.Store(int64(time.Until(dl)))
			}
			_, err := io.WriteString(w, sseEvent("message_stop", `{"type":"message_stop"}`))
			return err
		})
		resp := e.do(http.MethodPost, "/egress/claude/v1/messages", nil, `{}`)
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if d := time.Duration(left.Load()); d < 890*time.Second || d > 900*time.Second {
			t.Fatalf("bridge deadline in %v, want 890s..900s (status %d)", d, resp.StatusCode)
		}
	})
	t.Run("expires", func(t *testing.T) {
		e, _ := newBridgeEnv(t, claudeProfile+"timeout_s = 1\n", func(ctx context.Context, _ []byte, _ io.Writer) error {
			<-ctx.Done()
			return ctx.Err()
		})
		resp := e.do(http.MethodPost, "/egress/claude/v1/messages", nil, `{}`)
		if resp.StatusCode != http.StatusGatewayTimeout {
			resp.Body.Close()
			t.Fatalf("status %d, want 504", resp.StatusCode)
		}
		if code := errorCode(t, resp); code != errs.E_TIMEOUT {
			t.Fatalf("code %q, want %q", code, errs.E_TIMEOUT)
		}
	})
}

func TestClaudeBridgeErrors(t *testing.T) {
	cases := []struct {
		name      string
		err       error
		status    int
		errType   string // Anthropic-shaped error.type; empty = not checked
		errCode   string // core error code; empty = not checked
		wantReset string
	}{
		{"rate limit", &claudebridge.Error{Status: 429, Code: "rate_limit", Message: "limit " + testSecret, ResetsAt: 1234}, 429, "rate_limit", "", "1234"},
		{"auth", &claudebridge.Error{Status: 401, Code: "authentication_failed", Message: "x"}, 401, "authentication_failed", "", ""},
		{"not installed", fmt.Errorf("%w: x", claudebridge.ErrNotInstalled), 503, "api_error", "", ""},
		{"bad request", fmt.Errorf("%w: x", claudebridge.ErrBadRequest), 400, "invalid_request_error", "", ""},
		{"other", errors.New("boom"), 502, "", errs.E_PROVIDER, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e, _ := newBridgeEnv(t, claudeProfile, func(context.Context, []byte, io.Writer) error { return tc.err })
			resp := e.do(http.MethodPost, "/egress/claude/v1/messages", nil, `{}`)
			if resp.StatusCode != tc.status {
				resp.Body.Close()
				t.Fatalf("status %d, want %d", resp.StatusCode, tc.status)
			}
			if got := resp.Header.Get("Anthropic-Ratelimit-Unified-Reset"); got != tc.wantReset {
				t.Errorf("reset header %q, want %q", got, tc.wantReset)
			}
			if tc.errCode != "" {
				if code := errorCode(t, resp); code != tc.errCode {
					t.Fatalf("code %q, want %q", code, tc.errCode)
				}
				return
			}
			defer resp.Body.Close()
			raw, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(raw), testSecret) {
				t.Fatalf("secret leaked: %s", raw)
			}
			var body struct {
				Type  string `json:"type"`
				Error struct {
					Type    string `json:"type"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatalf("body %q: %v", raw, err)
			}
			if body.Type != "error" || body.Error.Type != tc.errType || body.Error.Message == "" {
				t.Fatalf("body %s, want type error / error.type %q with a message", raw, tc.errType)
			}
		})
	}
}

func TestClaudeBridgeAfterStart(t *testing.T) {
	for _, tc := range []struct {
		name      string
		err       error
		truncated bool
	}{
		{"provider error event", &claudebridge.Error{Status: 502, Message: "late"}, false},
		{"cut", errors.New("cut"), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e, _ := newBridgeEnv(t, claudeProfile, func(_ context.Context, _ []byte, w io.Writer) error {
				if _, err := io.WriteString(w, sseEvent("message_start", `{"type":"message_start"}`)); err != nil {
					return err
				}
				return tc.err
			})
			resp := e.do(http.MethodPost, "/egress/claude/v1/messages", nil, `{}`)
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status %d, want 200", resp.StatusCode)
			}
			_, err := io.ReadAll(resp.Body)
			if tc.truncated && err == nil {
				t.Fatal("body ended cleanly, want a truncated stream")
			}
			if !tc.truncated && err != nil {
				t.Fatalf("ReadAll: %v", err)
			}
		})
	}
}

func TestClaudeBridgeAnswersNothingElse(t *testing.T) {
	var calls atomic.Int64
	e, _ := newBridgeEnv(t, claudeProfile, func(context.Context, []byte, io.Writer) error {
		calls.Add(1)
		return nil
	})
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/egress/claude/v1/messages"},
		{http.MethodGet, "/egress/claude/v1/models/m"}, // GET /v1/models itself: bridge_models_test.go
		{http.MethodPost, "/egress/claude/v1/models"},
		{http.MethodPost, "/egress/claude/v1/messages/count_tokens"},
	} {
		resp := e.do(c.method, c.path, nil, `{}`)
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("%s %s = %d, want 404", c.method, c.path, resp.StatusCode)
		}
	}
	if calls.Load() != 0 || e.hits.Load() != 0 {
		t.Fatalf("bridge calls %d, upstream hits %d, want 0", calls.Load(), e.hits.Load())
	}
}

func TestParseClaudeBridgeProfile(t *testing.T) {
	ps, err := egress.Parse([]byte(claudeProfile))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	p := ps["claude"]
	if p == nil || !p.Bridge || !p.Model || p.TimeoutS != 900 || p.BaseURL == nil || p.BaseURL.String() != "https://claude-cli" {
		t.Fatalf("profile = %+v", p)
	}
	ps, err = egress.Parse([]byte(claudeProfile + "timeout_s = 42\n"))
	if err != nil {
		t.Fatalf("Parse with timeout_s: %v", err)
	}
	if got := ps["claude"].TimeoutS; got != 42 {
		t.Fatalf("explicit timeout_s = %d, want 42", got)
	}
	for name, toml := range map[string]string{
		"unknown kind":       "[profile.x]\nkind = \"other\"\nbase_url = \"https://example.test\"\nagents = [\"coder\"]\n",
		"with base_url":      claudeProfile + "base_url = \"https://example.test\"\n",
		"with secret+header": claudeProfile + "secret = \"anthropic\"\nheader = \"x-api-key\"\n",
	} {
		if _, err := egress.Parse([]byte(toml)); err == nil {
			t.Errorf("%s: Parse accepted %q", name, toml)
		}
	}
}

func TestUpsertClaudeBridgeProfile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "egress.toml")
	if err := os.WriteFile(path, []byte("[profile.nous]\nbase_url = \"https://example.test\"\nsecret = \"provider.nous\"\nheader = \"Authorization\"\nscheme = \"Bearer\"\nmodel = true\ntimeout_s = 120\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := egress.UpsertProfile(path, &egress.Profile{Name: "claude", Bridge: true, Model: true, Provider: "claude"}); err != nil {
		t.Fatalf("UpsertProfile(claude-bridge): %v", err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "base_url = \"\"") || !strings.Contains(string(raw), `kind = "claude-bridge"`) {
		t.Fatalf("unexpected egress.toml:\n%s", raw)
	}
	ps, err := egress.Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if p := ps["claude"]; p == nil || !p.Bridge || !p.Model || p.TimeoutS != 900 || p.Secret != "" {
		t.Fatalf("claude profile = %+v", p)
	}
	if ps["nous"] == nil {
		t.Fatal("nous profile was lost")
	}
}
