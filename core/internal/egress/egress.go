package egress

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"trellis.dev/core/internal/api"
	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/telemetry"
	"trellis.dev/core/internal/version"
)

// Secrets is the vault as the proxy sees it (core/internal/vault plugs in here). Use returns the value of
// secret name in scope for principal and audits the use (secret.used); a secret missing from the scope
// is an *errs.Error with code E_NOT_FOUND. Values lists every current value, for redaction.
type Secrets interface {
	Use(scope, name, principal, purpose, profile string) ([]byte, error)
	Values() [][]byte
}

// NamedSecrets is optionally implemented by a Secrets so redaction can say which secret it removed.
type NamedSecrets interface {
	NamedValues() map[string][]byte
}

// Decider is the policy engine (*policy.Engine).
type Decider interface {
	Decide(policy.Request) policy.Decision
}

// NodeScope is the vault scope shared by every agent on the node; an agent's own scope is its principal.
const NodeScope = "node"

// Handler serves net.request at /egress/<profile>/<rest> (design 2.3). The api server has already
// checked that the principal (api.PrincipalFrom) may call net.request.
type Handler struct {
	Profiles map[string]*Profile
	Vault    Secrets
	Policy   Decider
	Ledger   *ledger.Writer      // policy_decision events
	Recorder *telemetry.Recorder // flight recorder lines (redacted)
	Client   *http.Client        // nil = DefaultClient(); redirects are never followed
	Bridge   Bridge              // answers claude-bridge profiles in place of a dial
	Budget   BudgetGate          // stop gate for model profiles (nil = not gated)
	Pool     *budget.Pool        // credential pool (nil = one is made on first use)
	Proto    Prototype           // open mode and upstream proxy (zero value = normal rules, direct dials)

	profMu    sync.RWMutex // guards Profiles after start (SetProfiles)
	auditOnce sync.Once
	poolOnce  sync.Once
	protoOnce sync.Once
	protoCl   *http.Client
	audit     *audit.Recorder
	redact    Redactor
}

// Refresh reloads the redaction set from the vault; the vault calls it when a secret changes. It also
// updates the process-wide set used by Redact.
func (h *Handler) Refresh() {
	named := map[string][]byte{}
	if h.Vault != nil {
		if n, ok := h.Vault.(NamedSecrets); ok {
			named = n.NamedValues()
		} else {
			for i, v := range h.Vault.Values() {
				named[fmt.Sprintf("secret-%d", i+1)] = v
			}
		}
	}
	h.redact.Set(named)
	std.Set(named)
}

// SetProfiles swaps the profile set without a restart and refreshes the redaction set.
func (h *Handler) SetProfiles(p map[string]*Profile) {
	h.profMu.Lock()
	h.Profiles = p
	h.profMu.Unlock()
	h.Refresh()
}

// Redact redacts b with this handler's current secret set.
func (h *Handler) Redact(b []byte) []byte { return h.redact.Redact(b) }

var hopHeaders = []string{"Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Proxy-Connection",
	"Te", "Trailer", "Transfer-Encoding", "Upgrade"}

// droppedHeaders are never forwarded: the core is the only source of credentials, and the upstream
// body must reach the redactor uncompressed (the transport negotiates and decodes gzip itself).
var droppedHeaders = []string{"Authorization", "X-Api-Key", "Api-Key", "Cookie", "Accept-Encoding"}

func stripHop(h http.Header) {
	for _, f := range h.Values("Connection") {
		for _, k := range strings.Split(f, ",") {
			h.Del(strings.TrimSpace(k))
		}
	}
	for _, k := range hopHeaders {
		h.Del(k)
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	principal, _ := api.PrincipalFrom(r.Context())
	status, e := h.serve(w, r, principal)
	if e != nil {
		e.Message = h.redact.RedactString(e.Message)
		api.WriteHTTPError(w, status, e)
	}
	h.record(fmt.Sprintf("egress %s %s principal=%s status=%d", r.Method, r.URL.Path, principal, status))
}

func (h *Handler) record(line string) {
	if h.Recorder != nil {
		h.Recorder.Record("egress", h.redact.RedactString(line))
	}
}

// serve returns the HTTP status and, if the request failed before the response started, the error.
func (h *Handler) serve(w http.ResponseWriter, r *http.Request, principal string) (int, *errs.Error) {
	rest, ok := strings.CutPrefix(r.URL.EscapedPath(), "/egress/")
	if !ok {
		return http.StatusNotFound, errs.New(errs.E_NOT_FOUND, "not an egress path")
	}
	name, rest, _ := strings.Cut(rest, "/")
	for _, seg := range strings.Split(rest, "/") {
		if u, err := url.PathUnescape(seg); err != nil || u == "." || u == ".." || strings.ContainsAny(u, "/\\") {
			return http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "egress path must not contain dot segments or encoded slashes")
		}
	}

	var toolTarget *url.URL
	if name == "web" && toolFetchAllowed(r) {
		if raw := strings.TrimSpace(r.Header.Get("X-Trellis-Target")); raw != "" {
			u, err := url.Parse(raw)
			if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil {
				return http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "invalid X-Trellis-Target URL")
			}
			for _, seg := range strings.Split(strings.TrimPrefix(u.EscapedPath(), "/"), "/") {
				if pSeg, perr := url.PathUnescape(seg); perr != nil || pSeg == "." || pSeg == ".." || strings.ContainsAny(pSeg, "/\\") {
					return http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, "egress path must not contain dot segments or encoded slashes")
				}
			}
			toolTarget = u
		}
	}

	h.profMu.RLock()
	p := h.Profiles[name]
	h.profMu.RUnlock()
	if p == nil && name == "claude" && auxModelListAllowed(principal, r, rest) {
		// Welcome needs the list to choose the first model, and only saving that choice writes [profile.claude].
		p = &Profile{Name: name, Bridge: true, Model: true, BaseURL: &url.URL{Scheme: "https", Host: "claude-cli"}, TimeoutS: DefaultTimeoutS}
	}
	if p == nil {
		if toolTarget == nil {
			return http.StatusNotFound, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("unknown egress profile %q", name))
		}
		p = &Profile{Name: name, BaseURL: toolTarget, TimeoutS: DefaultTimeoutS, Agents: []string{"*"}}
	}
	agentID, isAgent := strings.CutPrefix(principal, "agent:")
	if !isAgent {
		agentID = principal
	}
	if !slices.Contains(p.Agents, agentID) && !slices.Contains(p.Agents, "*") && !auxModelListAllowed(principal, r, rest) {
		return http.StatusForbidden, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("principal %q may not use egress profile %q", principal, name))
	}

	var target url.URL
	if toolTarget != nil {
		target = *toolTarget
	} else {
		target = *p.BaseURL
		target.RawPath = strings.TrimRight(p.BaseURL.EscapedPath(), "/") + "/" + rest
		target.Path, _ = url.PathUnescape(target.RawPath)
		target.RawQuery = r.URL.RawQuery
	}

	// Policy on the target host (golden cases 15, 41-43): forbid and ask stop before any connection.
	preq := hostPolicyRequest(principal, name, &target)
	host := preq.Resource.Host
	dec := h.decide(preq)
	if dec.Effect != policy.Forbid && dec.Effect != policy.Permit && (auxModelListAllowed(principal, r, rest) || toolFetchAllowed(r)) {
		dec = openDecision() // prototype rule: aux model-list and tool fetches are permitted by default, still audited
	}
	h.recordDecision(r.Context(), principal, agentID, isAgent, preq, dec)
	switch dec.Effect {
	case policy.Permit:
	case policy.Forbid:
		return http.StatusForbidden, errs.New(errs.E_POLICY_FORBID, fmt.Sprintf("net.request to %s forbidden by policy %v", host, dec.PolicyIDs))
	default:
		return http.StatusForbidden, errs.New(errs.E_POLICY_ASK, fmt.Sprintf("net.request to %s needs approval", host))
	}
	if p.Model && h.Budget != nil && h.budgetRefused(w, r, agentID, isAgent) {
		return http.StatusPaymentRequired, nil // the single budget gate call site
	}

	out := r.Header.Clone()
	stripHop(out)
	for _, k := range droppedHeaders {
		out.Del(k)
	}
	for k := range out {
		if strings.HasPrefix(k, "X-Trellis-") {
			delete(out, k)
		}
	}
	if strings.TrimSpace(out.Get("User-Agent")) == "" {
		out.Set("User-Agent", defaultUserAgent())
	}
	lane := strings.TrimSpace(r.Header.Get("X-Trellis-Lane"))
	credential := ""
	if p.Secret != "" {
		var wait time.Duration
		if credential, wait = h.pickCredential(p); credential == "" {
			writeDetailed(w, http.StatusTooManyRequests, errs.New(errs.E_RATE_LIMITED,
				fmt.Sprintf("every credential of %s is cooling down", p.ProviderKey())), wait, h.coolingDetails(p))
			return http.StatusTooManyRequests, nil
		}
		purpose := strings.TrimSpace(r.Header.Get("X-Trellis-Purpose"))
		if purpose == "" {
			purpose = "unspecified"
		}
		val, e := h.useSecret(principal, isAgent, p, credential, purpose)
		if e != nil {
			return statusFor(e.Code), e
		}
		if !h.redact.knows(val) {
			h.Refresh() // the vault changed since the last refresh: never stream an unknown value back
		}
		if p.Scheme != "" {
			val = p.Scheme + " " + val
		}
		out.Set(p.Header, val)
	}

	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(p.TimeoutS)*time.Second)
	defer cancel()
	up, err := http.NewRequestWithContext(ctx, r.Method, target.String(), r.Body)
	if err != nil {
		return http.StatusBadRequest, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	up.Header, up.ContentLength = out, r.ContentLength
	if r.ContentLength == 0 {
		up.Body = nil
	}
	client := *h.client()
	if p.Bridge {
		client.Transport = bridgeTransport{h.Bridge}
	}
	if toolFetchAllowed(r) && p.Secret == "" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
				return fmt.Errorf("egress: refusing redirect to scheme %q", req.URL.Scheme)
			}
			rPreq := hostPolicyRequest(principal, name, req.URL)
			if rDec := h.decide(rPreq); rDec.Effect == policy.Forbid {
				return errs.New(errs.E_POLICY_FORBID, fmt.Sprintf("net.request redirect to %s forbidden by policy %v", rPreq.Resource.Host, rDec.PolicyIDs))
			}
			return nil
		}
	} else {
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}
	resp, err := client.Do(up)
	if err != nil {
		var pe *errs.Error
		if errors.As(err, &pe) && pe.Code == errs.E_POLICY_FORBID {
			return http.StatusForbidden, pe
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return http.StatusGatewayTimeout, errs.New(errs.E_TIMEOUT, "upstream timed out: "+err.Error())
		}
		return http.StatusBadGateway, errs.New(errs.E_PROVIDER, "upstream request failed: "+err.Error())
	}
	defer resp.Body.Close()
	var body io.Reader = resp.Body
	if credential != "" && (resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusPaymentRequired) {
		// K3: the pool sizes the key's rest from the status, the headers and the start of the body; the
		// client still gets every byte (the peek is put back in front of the rest).
		peek, _ := io.ReadAll(io.LimitReader(resp.Body, limitPeekBytes))
		body = io.MultiReader(bytes.NewReader(peek), resp.Body)
		h.credentialLimited(r.Context(), agentID, isAgent, lane, p, credential,
			budget.Failure{Status: resp.StatusCode, Header: resp.Header, Body: peek})
	}

	stripHop(resp.Header)
	resp.Header.Del("Content-Length") // redaction may change the length
	for k, vs := range resp.Header {
		for i, v := range vs {
			vs[i] = h.redact.RedactString(v)
		}
		w.Header()[k] = vs
	}
	rc := http.NewResponseController(w)
	// Keep r.Body open while streaming the response: the upstream transport may still be
	// finishing its trailing body Read/Close after response headers arrive, and closing
	// r.Body inside WriteHeader would abort the upstream connection mid-stream.
	_ = rc.EnableFullDuplex()
	w.WriteHeader(resp.StatusCode)
	_ = rc.Flush()
	s := stream{rules: h.redact.snapshot()}
	buf := make([]byte, 32*1024)
	for {
		n, rerr := body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(s.push(buf[:n])); werr != nil {
				return resp.StatusCode, nil // client went away; the deferred cancel stops the upstream
			}
			if err := rc.Flush(); err != nil {
				return resp.StatusCode, nil
			}
		}
		if rerr == io.EOF {
			_, _ = w.Write(s.end())
			return resp.StatusCode, nil
		}
		if rerr != nil {
			h.record("egress upstream body error: " + rerr.Error())
			panic(http.ErrAbortHandler) // truncate: the client must not take a cut stream for a whole one
		}
	}
}

// limitPeekBytes is how much of a refused model call's body the credential pool reads for its words.
const limitPeekBytes = 16 << 10

// credentialLimited puts the credential in the cooldown its kind of limit earns (K3, budget.ClassifyLimit)
// after the provider answered 402 or 429. It replaces credentialRateLimited (budget.go, Retry-After only).
func (h *Handler) credentialLimited(ctx context.Context, agentID string, isAgent bool, lane string, p *Profile, credential string, f budget.Failure) {
	if len(p.Pool) == 0 && h.Pool == nil {
		return
	}
	agent := ""
	if isAgent {
		agent = agentID
	}
	if _, _, err := h.pool().Limited(ctx, agent, lane, p.ProviderKey(), credential, p.Credentials(), f); err != nil {
		h.record("egress: " + err.Error())
	}
}

// coolingDetails names the kind and end of the cooldown that lifts first, for the refusal when every
// credential is cooling down (the plan-limit message, reads them).
func (h *Handler) coolingDetails(p *Profile) map[string]any {
	c, ok := h.pool().Cooling(p.ProviderKey(), p.Credentials())
	if !ok {
		return nil
	}
	return map[string]any{"cooldown_kind": c.Kind, "cooldown_until": c.Until.UTC().Format(time.RFC3339)}
}

func (h *Handler) decide(req policy.Request) policy.Decision {
	if h.Proto.Open {
		return openDecision() // prototype open mode: every host permitted, still recorded
	}
	if h.Policy == nil {
		return policy.Decision{Effect: policy.Ask}
	}
	return h.Policy.Decide(req)
}

func (h *Handler) recordDecision(ctx context.Context, principal, agentID string, isAgent bool, req policy.Request, d policy.Decision) {
	h.auditOnce.Do(func() {
		if h.Ledger != nil {
			h.audit, _ = audit.NewRecorder(h.Ledger)
		}
	})
	if h.audit == nil {
		return
	}
	m := audit.Meta{Actor: principal}
	if peer, ok := api.PeerFrom(ctx); ok {
		m.PID = peer.PID
	}
	if isAgent {
		m.AgentID = agentID
	}
	if _, err := recordDecision(context.WithoutCancel(ctx), h.audit, m, req, d); err != nil {
		h.record("egress: policy_decision not recorded: " + err.Error())
	}
}

// useSecret injects the profile secret: the agent's own scope first, then the node scope.
func (h *Handler) useSecret(principal string, isAgent bool, p *Profile, secret, purpose string) (string, *errs.Error) {
	if h.Vault == nil {
		return "", errs.New(errs.E_UNAVAILABLE, "vault is not available")
	}
	scopes := []string{NodeScope}
	if isAgent {
		scopes = []string{principal, NodeScope}
	}
	var err error
	for _, sc := range scopes {
		var v []byte
		if v, err = h.Vault.Use(sc, secret, principal, purpose, p.Name); err == nil {
			return string(v), nil
		}
		var e *errs.Error
		if !errors.As(err, &e) || e.Code != errs.E_NOT_FOUND {
			break
		}
	}
	var e *errs.Error
	if errors.As(err, &e) {
		return "", errs.New(e.Code, fmt.Sprintf("secret %q for profile %q: %s", secret, p.Name, e.Message))
	}
	return "", errs.New(errs.E_INTERNAL, fmt.Sprintf("secret %q for profile %q: %v", secret, p.Name, err))
}

func statusFor(code string) int {
	switch code {
	case errs.E_NOT_FOUND:
		return http.StatusNotFound
	case errs.E_FORBIDDEN, errs.E_POLICY_FORBID, errs.E_POLICY_ASK:
		return http.StatusForbidden
	case errs.E_UNAVAILABLE:
		return http.StatusServiceUnavailable
	}
	return http.StatusInternalServerError
}

func (h *Handler) client() *http.Client {
	if h.Client != nil {
		return h.Client
	}
	if h.Proto.Open || h.Proto.UpstreamProxy != nil {
		h.protoOnce.Do(func() { h.protoCl = DefaultClientWith(h.Proto) })
		return h.protoCl
	}
	return defaultClient
}

var defaultClient = DefaultClient()

// DefaultClient is the core's upstream client. Its dialer refuses loopback, link-local, metadata and
// unspecified addresses, so a name that resolves there cannot bypass the host policy. No environment
// proxy is used and the client has no overall timeout (streams run up to the profile timeout_s).
func DefaultClient() *http.Client { return DefaultClientWith(Prototype{}) }

// DefaultClientWith is DefaultClient under p: open mode lifts the loopback/private guard (cloud
// metadata, link-local and unspecified stay refused) and UpstreamProxy routes every request and CONNECT
// through that HTTP proxy.
func DefaultClientWith(p Prototype) *http.Client {
	d := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil {
				return err
			}
			a := ap.Addr().Unmap()
			if a.IsUnspecified() || a.IsLinkLocalUnicast() || a.IsLinkLocalMulticast() || (!p.Open && a.IsLoopback()) ||
				a == netip.MustParseAddr("169.254.169.254") || a == netip.MustParseAddr("fd00:ec2::254") {
				return fmt.Errorf("egress: refusing to connect to %s", a)
			}
			return nil
		}}
	tr := &http.Transport{DialContext: d.DialContext, ForceAttemptHTTP2: true,
		TLSHandshakeTimeout: 30 * time.Second, IdleConnTimeout: 90 * time.Second, MaxIdleConnsPerHost: 8}
	if p.UpstreamProxy != nil {
		tr.Proxy = http.ProxyURL(p.UpstreamProxy)
	}
	return &http.Client{Transport: tr}
}

func defaultUserAgent() string {
	v := strings.TrimSpace(version.Version)
	if v == "" {
		v = "dev"
	}
	return "Trellis/" + v + " (+https://trellis)"
}

// auxModelListAllowed lets the aux principal list models (GET .../v1/models with purpose "model")
// on any provider egress profile, even when older configs list only specific agents like "missioner".
func auxModelListAllowed(principal string, r *http.Request, rest string) bool {
	return principal == "aux" &&
		r.Method == http.MethodGet &&
		(rest == "v1/models" || rest == "models") &&
		strings.TrimSpace(r.Header.Get("X-Trellis-Purpose")) == "model"
}

// toolFetchAllowed lets agent tool fetches (web_fetch, vision_analyze: X-Trellis-Purpose: tool)
// through the egress proxy by default when no forbid rule matched, still recorded as prototype_open.
func toolFetchAllowed(r *http.Request) bool {
	return strings.TrimSpace(r.Header.Get("X-Trellis-Purpose")) == "tool"
}

func hostPolicyRequest(principal, profile string, u *url.URL) policy.Request {
	port := u.Port()
	if port == "" {
		port = map[string]string{"https": "443", "http": "80"}[u.Scheme]
	}
	host := u.Hostname()
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return policy.Request{
		Principal: principal,
		Action:    "net.request",
		Resource: policy.Resource{Type: "host", ID: host, Host: host,
			Attrs: map[string]string{"profile": profile, "port": port, "scheme": u.Scheme}},
		Context: policy.Context{Risk: 2},
	}
}
