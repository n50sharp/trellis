// Package nousauth signs the overlord in to a Nous subscription with the OAuth device-code flow
// (R190; docs/nous-subscription-assessment.md sections 1-3; v1.1.0 card N1b).
//
// Ported from Hermes Agent (MIT License, Copyright (c) Nous Research; https://github.com/NousResearch/hermes-agent):
//   - hermes_cli/auth_device_flow.py: _request_device_code (form POST, required fields), _poll_device_token_generic
//     (authorization_pending / slow_down / error codes, and the edge back-off for a non-JSON 408/429/5xx or a 403
//     carrying x-vercel-mitigated, honouring Retry-After, capped at 60s and at the device-code deadline).
//   - hermes_cli/auth_constants.py: the portal URL, the inference:invoke scope, the device-code grant type.
//   - hermes_cli/auth_nous.py: the Vercel Security Checkpoint detection (403/429 + x-vercel-mitigated).
//
// Kheira differences: the client id defaults to Hermes's own (hermes-cli; owner change, Cheng 9 Dec: "Use Hermes's
// tag, I working with Hermes in every device") and core.toml [nous] client_id can override it with a Kheira id. Kheira
// still runs its own device-code sign-in and keeps its own tokens in its vault, so Kheira and Hermes never share a
// refresh token (refresh tokens are single use: two users of one would end the session). The poll waits the interval the portal returns and slow_down adds 5s (RFC 8628 3.5) instead of Hermes's
// fixed 1s poll; tokens go only to the vault (node scope), never to a file in clear and never to an agent. Core
// calls the portal with its own HTTP client, never through the egress proxy (N1a: Cedar net.request governs only
// agent/plugin/human requests). Refresh and rotation (card N1d) are in refresh.go.
package nousauth

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/errs"
)

const (
	// DefaultPortalURL is the Nous portal that issues device codes and tokens.
	DefaultPortalURL = "https://portal.nousresearch.com"
	// Scope lets the token call the Nous inference API.
	Scope = "inference:invoke"
	// DeviceCodeGrantType is the RFC 8628 grant type of the token poll.
	DeviceCodeGrantType = "urn:ietf:params:oauth:grant-type:device_code"
	// DefaultClientID is the client id used when core.toml has no [nous] client_id: Hermes's own (owner change,
	// Cheng 9 Dec). A [nous] client_id in core.toml overrides it (a Kheira id later).
	DefaultClientID = "hermes-cli"
	// PlaceholderClientID is the old "not set up" value; written into core.toml by hand it still turns sign-in off.
	PlaceholderClientID = "KHEIRA_NOUS_CLIENT_ID_PLACEHOLDER"
	// NotConfiguredMessage is what the owner sees while the client id is the placeholder.
	NotConfiguredMessage = "Nous sign-in is not set up yet (Kheira has no Nous client id); use an API key"

	maxBackoff      = 60 * time.Second
	codeAttempts    = 5
	maxResponseBody = 64 << 10
)

var (
	// ErrNotConfigured: the client id is still the placeholder; no network call is made.
	ErrNotConfigured = errs.New(errs.EConflict, NotConfiguredMessage)
	// ErrExpired: the sign-in code ran out before the owner approved it.
	ErrExpired = errs.New(errs.EExpired, "The Nous sign-in code expired before it was approved; start the sign-in again")
	// ErrDenied: the owner (or Nous) refused the sign-in.
	ErrDenied = errs.New(errs.EForbidden, "The Nous sign-in was refused; start the sign-in again or use an API key")
)

// Configured reports whether id is a real client id (not empty, not the placeholder).
func Configured(id string) bool {
	id = strings.TrimSpace(id)
	return id != "" && id != PlaceholderClientID
}

// ClientIDFromConfig reads [nous] client_id from the core config at path (TOML subset: a quoted string,
// # comments). A missing file, section, key or an empty value gives DefaultClientID (hermes-cli).
func ClientIDFromConfig(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return DefaultClientID
	}
	section := ""
	sc := bufio.NewScanner(bytes.NewReader(data))
	for sc.Scan() {
		line := strings.TrimSpace(stripComment(sc.Text()))
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = strings.TrimSpace(line[1 : len(line)-1])
			continue
		}
		k, val, ok := strings.Cut(line, "=")
		if section != "nous" || !ok || strings.TrimSpace(k) != "client_id" {
			continue
		}
		val = strings.TrimSpace(val)
		if len(val) >= 2 && val[0] == '\'' && val[len(val)-1] == '\'' {
			val = val[1 : len(val)-1]
		} else if s, err := strconv.Unquote(val); err == nil {
			val = s
		}
		if val = strings.TrimSpace(val); val != "" {
			return val
		}
	}
	return DefaultClientID
}

// stripComment drops a # comment that is not inside a quoted string.
func stripComment(s string) string {
	var q byte
	for i := 0; i < len(s); i++ {
		switch c := s[i]; {
		case q != 0 && c == q:
			q = 0
		case q == 0 && (c == '"' || c == '\''):
			q = c
		case q == 0 && c == '#':
			return s[:i]
		}
	}
	return s
}

// Client talks to the Nous portal. Zero fields get defaults: DefaultPortalURL, a direct (no proxy) HTTP client,
// time.Now and a context-aware sleep.
type Client struct {
	PortalURL string
	ClientID  string
	HTTP      *http.Client
	Now       func() time.Time
	Sleep     func(ctx context.Context, d time.Duration) error
}

// DeviceCode is the portal's answer to the device-code request.
type DeviceCode struct {
	DeviceCode              string `json:"device_code"`
	UserCode                string `json:"user_code"`
	VerificationURI         string `json:"verification_uri"`
	VerificationURIComplete string `json:"verification_uri_complete"`
	ExpiresIn               int    `json:"expires_in"`
	Interval                int    `json:"interval"`
}

// VerificationURL is the page the owner opens (the one with the code filled in, when the portal gives it).
func (d DeviceCode) VerificationURL() string {
	if d.VerificationURIComplete != "" {
		return d.VerificationURIComplete
	}
	return d.VerificationURI
}

// Token is the portal's token answer. It never leaves core except into the vault.
type Token struct {
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token"`
	TokenType    string    `json:"token_type"`
	Scope        string    `json:"scope"`
	ExpiresIn    int       `json:"expires_in"`
	ExpiresAt    time.Time `json:"-"`
}

// directHTTP has no proxy: core's own calls never go through the egress proxy (N1a).
var directHTTP = func() *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = nil
	return &http.Client{Transport: tr, Timeout: 30 * time.Second}
}()

func (c *Client) http() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return directHTTP
}

func (c *Client) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}

func (c *Client) sleep(ctx context.Context, d time.Duration) error {
	if c.Sleep != nil {
		return c.Sleep(ctx, d)
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func (c *Client) base() string {
	if c.PortalURL != "" {
		return strings.TrimRight(c.PortalURL, "/")
	}
	return DefaultPortalURL
}

type reply struct {
	status int
	header http.Header
	body   []byte
	oauth  struct {
		Error       string `json:"error"`
		Description string `json:"error_description"`
	}
	isJSON bool
}

func (c *Client) post(ctx context.Context, path string, form url.Values, hdr http.Header) (*reply, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base()+path, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	for k, vs := range hdr {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := c.http().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBody))
	if err != nil {
		return nil, err
	}
	r := &reply{status: resp.StatusCode, header: resp.Header, body: body}
	r.isJSON = json.Unmarshal(body, &r.oauth) == nil
	return r, nil
}

// edgeBlocked: the Vercel Security Checkpoint or a passing outage, never a real OAuth answer (Hermes
// _poll_device_token_generic + auth_nous.py): a non-JSON 408/429/5xx, or a 403/429 carrying x-vercel-mitigated.
func (r *reply) edgeBlocked() bool {
	if (r.status == http.StatusForbidden || r.status == http.StatusTooManyRequests) && r.header.Get("X-Vercel-Mitigated") != "" {
		return true
	}
	return !r.isJSON && (r.status == http.StatusRequestTimeout || r.status == http.StatusTooManyRequests || r.status >= 500)
}

func retryAfter(h http.Header) (time.Duration, bool) {
	s := strings.TrimSpace(h.Get("Retry-After"))
	if n, err := strconv.Atoi(s); err == nil && n >= 0 {
		return time.Duration(n) * time.Second, true
	}
	if t, err := http.ParseTime(s); err == nil {
		return max(0, time.Until(t)), true
	}
	return 0, false
}

func temporary(err error) bool {
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

// RequestDeviceCode asks the portal for a user code. A checkpoint page, 5xx or network timeout is retried with
// back-off (up to codeAttempts tries).
func (c *Client) RequestDeviceCode(ctx context.Context) (DeviceCode, error) {
	if !Configured(c.ClientID) {
		return DeviceCode{}, ErrNotConfigured
	}
	form := url.Values{"client_id": {c.ClientID}, "scope": {Scope}}
	backoff := time.Duration(0)
	for attempt := 1; ; attempt++ {
		r, err := c.post(ctx, "/api/oauth/device/code", form, nil)
		blocked := err == nil && r.edgeBlocked()
		if err == nil && !blocked {
			return parseDeviceCode(r)
		}
		if ctx.Err() != nil || (err != nil && !temporary(err)) {
			return DeviceCode{}, errs.New(errs.EUnavailable, fmt.Sprintf("Kheira could not reach the Nous portal (%v); try again in a minute", cmpErr(ctx.Err(), err)))
		}
		if attempt >= codeAttempts {
			return DeviceCode{}, errs.New(errs.EUnavailable, "The Nous portal is busy or asked for a browser check; try again in a minute")
		}
		backoff = nextBackoff(backoff, 5*time.Second, r)
		if err := c.sleep(ctx, backoff); err != nil {
			return DeviceCode{}, err
		}
	}
}

func cmpErr(a, b error) error {
	if a != nil {
		return a
	}
	return b
}

// nextBackoff: Retry-After when given (at least floor), else doubling from 5s; capped at 60s.
func nextBackoff(prev, floor time.Duration, r *reply) time.Duration {
	if r != nil {
		if ra, ok := retryAfter(r.header); ok {
			return min(max(floor, ra), maxBackoff)
		}
	}
	return min(max(prev*2, floor*2, 5*time.Second), maxBackoff)
}

func parseDeviceCode(r *reply) (DeviceCode, error) {
	if r.status != http.StatusOK {
		code := r.oauth.Error
		if code == "" {
			code = "HTTP " + strconv.Itoa(r.status)
		}
		return DeviceCode{}, errs.New(errs.EUnavailable, "The Nous portal refused the sign-in request ("+code+")")
	}
	var dc DeviceCode
	if err := json.Unmarshal(r.body, &dc); err != nil || dc.DeviceCode == "" || dc.UserCode == "" || dc.VerificationURL() == "" || dc.ExpiresIn <= 0 {
		return DeviceCode{}, errs.New(errs.EUnavailable, "The Nous portal sent an incomplete sign-in code")
	}
	if u, err := url.Parse(dc.VerificationURL()); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return DeviceCode{}, errs.New(errs.EUnavailable, "The Nous portal sent an unusable sign-in page address")
	}
	dc.Interval = max(1, dc.Interval)
	return dc, nil
}

// PollToken polls the token endpoint at the interval the portal returned until the owner approves (token),
// refuses (ErrDenied), or the code runs out (ErrExpired). A checkpoint page or outage backs off and keeps the
// device code: a sign-in the owner may still be approving is never dropped.
func (c *Client) PollToken(ctx context.Context, dc DeviceCode) (Token, error) {
	if !Configured(c.ClientID) {
		return Token{}, ErrNotConfigured
	}
	form := url.Values{"grant_type": {DeviceCodeGrantType}, "client_id": {c.ClientID}, "device_code": {dc.DeviceCode}}
	deadline := c.now().Add(time.Duration(max(1, dc.ExpiresIn)) * time.Second)
	interval := time.Duration(max(1, dc.Interval)) * time.Second
	var edge time.Duration
	wait := func(d time.Duration) error { return c.sleep(ctx, max(0, min(d, deadline.Sub(c.now())))) }
	for c.now().Before(deadline) {
		if err := ctx.Err(); err != nil {
			return Token{}, err
		}
		r, err := c.post(ctx, "/api/oauth/token", form, nil)
		switch {
		case err != nil && ctx.Err() != nil:
			return Token{}, ctx.Err()
		case err != nil: // network trouble: keep the code, back off
			edge = nextBackoff(edge, interval, nil)
			if err := wait(edge); err != nil {
				return Token{}, err
			}
			continue
		case r.status == http.StatusOK:
			return c.parseToken(r)
		case r.edgeBlocked():
			edge = nextBackoff(edge, interval, r)
			if err := wait(edge); err != nil {
				return Token{}, err
			}
			continue
		case !r.isJSON:
			return Token{}, errs.New(errs.EUnavailable, fmt.Sprintf("The Nous portal answered the sign-in with HTTP %d", r.status))
		}
		edge = 0
		switch r.oauth.Error {
		case "authorization_pending":
		case "slow_down":
			interval = min(interval+5*time.Second, maxBackoff)
		case "expired_token":
			return Token{}, ErrExpired
		case "access_denied":
			return Token{}, ErrDenied
		default:
			msg := r.oauth.Error
			if r.oauth.Description != "" {
				msg += ": " + r.oauth.Description
			}
			return Token{}, errs.New(errs.EUnavailable, "The Nous sign-in failed ("+msg+")")
		}
		if err := wait(interval); err != nil {
			return Token{}, err
		}
	}
	return Token{}, ErrExpired
}

func (c *Client) parseToken(r *reply) (Token, error) {
	var t Token
	if err := json.Unmarshal(r.body, &t); err != nil || t.AccessToken == "" {
		return Token{}, errs.New(errs.EUnavailable, "The Nous portal sent no access token")
	}
	if t.ExpiresIn > 0 {
		t.ExpiresAt = c.now().Add(time.Duration(t.ExpiresIn) * time.Second).UTC()
	}
	return t, nil
}
