// Package api implements the core.v1 JSON-RPC 2.0 server over local Unix domain
// sockets (Linux) and named pipes (Windows) with OS peer credential verification,
// principal-based method authorization, and request_id idempotency.
//
// Specification references:
//   - docs/spec/05-design.md section 2.1 (Transport and identity)
//   - docs/spec/05-design.md section 2.2 (Methods and permission table)
//   - docs/spec/05-design.md section 5.1, 5.2 (Shared error enum and idempotency rules)
//   - docs/spec/05-design.md section 6.3 (internal/api core.v1 server)
//   - docs/spec/03-architecture.md section 5.1 K7 (Core API server)
//   - docs/spec/01-prd.md stories E15-S05, E07-S01, E07-S02, E08-S01, E08-S04, E22-S03, E10-S01, E10-S03
package api

import (
	"bufio"
	"bytes"
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/budget"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/stop"
	"trellis.dev/core/internal/telemetry"
	"trellis.dev/core/internal/term"
	"trellis.dev/core/internal/version"
)

const (
	// APIVersionV1 is the core API contract identifier (docs/spec/05-design.md section 2).
	APIVersionV1 = "core.v1"

	// MaxLineBytes is the maximum permitted JSON-RPC frame length (4 MiB, excluding LF).
	MaxLineBytes = 4 * 1024 * 1024

	// MaxReadLimit is the maximum number of events returned by a single ledger.read call (docs/spec/05-design.md section 1).
	MaxReadLimit = 500

	// CodeInvalid is the errs code returned for invalid frames: a line over
	// MaxLineBytes, malformed JSON, a wrong jsonrpc version or a missing method.
	// The T008 card calls this "E_INVALID", but the shared error enum in
	// docs/spec/05-design.md section 5.1 (mirrored by core/internal/errs) has no
	// E_INVALID; its code for malformed input is E_BAD_REQUEST. We emit that
	// canonical code instead of inventing one outside the enum. If the spec later
	// adds E_INVALID to errs, change this one constant.
	CodeInvalid = errs.E_BAD_REQUEST

	// defaultIdempotencyCap is the most entries the in-memory request_id cache holds.
	defaultIdempotencyCap = 1024

	// defaultIdempotencyMaxBytes is the most result bytes the request_id cache holds (v1.2.0 M1, R206).
	defaultIdempotencyMaxBytes = 32 << 20

	// idempotencyTTL is how long a cached result can be replayed (v1.2.0 M1, R206).
	idempotencyTTL = 10 * time.Minute
)

// idempotentMethods is the allow-list of methods whose successful result is kept for replay: the ones that
// change something (write the ledger, a store, a node, a process or the outside world). A repeated request_id
// on these returns the first result instead of acting twice. Everything else (ledger.read, blob.get, *.status,
// *.list, health.ping, audit.export, fleet.status ...) only reads, so a repeat is simply run again and its
// result is never kept: ledger.read pages and blob.get bodies are big and the aux client sends a fresh
// request_id on every call, so keeping them only used memory (v1.2.0 M1, R206). A new method that changes
// something must be added here to keep its replay guarantee.
var idempotentMethods = map[string]bool{
	"ledger.append": true, "ledger.redact": true, "blob.put": true,
	"policy.decide": true, "escalate": true, "escalation.consume": true, "approvals.decide": true,
	"net.request": true, "secret.put": true, "secret.rotate": true, "secret.revoke": true,
	"proc.launch": true, "proc.signal": true, "profile.create": true, "profile.delete": true,
	"pane.open": true, "pane.act": true, "pane.lease": true, "pane.canvas_show": true,
	"fleet.send": true, "fleet.request": true, "fleet.send_object": true,
	"release.apply": true, "release.stage": true, "release.activate": true,
	"release.rollback": true, "release.quarantine": true,
	"term.run": true, "provider.setup": true, "backup.run": true, "realm.promote": true,
	"node.approve": true, "node.revoke": true, "node.scope_set": true, "node.restart": true,
	"gate.run": true, "gate.report": true, "stop.set": true, "stop.clear": true,
	"budget.set": true, "live.publish": true, "live.reply": true,
}

// Standard JSON-RPC 2.0 integer error codes paired with errs.Error in data.
const (
	rpcCodeParseError     = -32700
	rpcCodeInvalidRequest = -32600
	rpcCodeMethodNotFound = -32601
	rpcCodeInvalidParams  = -32602
	rpcCodeInternalError  = -32603
	rpcCodeServerError    = -32000
)

// Peer holds the OS-verified caller credentials extracted from the local transport
// (SO_PEERCRED uid/gid/pid on Linux; client token SID and GetNamedPipeClientProcessId on Windows).
type Peer struct {
	UID int    `json:"uid,omitempty"`
	GID int    `json:"gid,omitempty"`
	PID int    `json:"pid"`
	SID string `json:"sid,omitempty"`
}

// Conn is an accepted client connection coupled with its verified OS Peer credentials.
type Conn interface {
	io.ReadWriteCloser
	Peer() Peer
}

// Listener accepts incoming local connections over a Unix domain socket (Linux)
// or named pipe (Windows).
type Listener interface {
	Accept() (Conn, error)
	Close() error
	Addr() string
}

// PrincipalType represents a permission column category from docs/spec/05-design.md section 2.2:
// X = aux, G = agent, P = plugin or MCP, A = admin.
type PrincipalType string

const (
	PermAux    PrincipalType = "X"
	PermAgent  PrincipalType = "G"
	PermPlugin PrincipalType = "P"
	PermAdmin  PrincipalType = "A"
)

// MethodPermissions maps each core.v1 method from docs/spec/05-design.md section 2.2
// to its allowed principal types (X, G, P, A).
var MethodPermissions = map[string][]PrincipalType{
	"core.hello":                {PermAux, PermAgent, PermPlugin, PermAdmin},
	"health.ping":               {PermAux, PermAgent},
	"ledger.append":             {PermAux, PermAgent},
	"ledger.read":               {PermAux, PermAgent, PermAdmin},
	"ledger.query":              {PermAux, PermAgent, PermAdmin},
	"ledger.subscribe":          {PermAux},
	"ledger.head":               {PermAux, PermAgent, PermAdmin},
	"ledger.verify":             {PermAux, PermAdmin},
	"ledger.redact":             {PermAdmin},
	"audit.export":              {PermAdmin},
	"blob.put":                  {PermAux, PermAgent, PermPlugin},
	"blob.get":                  {PermAux, PermAgent, PermPlugin, PermAdmin},
	"policy.decide":             {PermAux, PermAgent},
	"policy.status":             {PermAux, PermAgent, PermAdmin},
	"escalate":                  {PermAgent},
	"escalation.status":         {PermAgent, PermAux, PermAdmin},
	"escalation.consume":        {PermAux}, // spec 008 O8c: single use, bound to the action digest (T089)
	"approvals.list":            {PermAdmin},
	"approvals.show":            {PermAdmin},
	"approvals.decide":          {PermAdmin},
	"net.request":               {PermAgent, PermPlugin, PermAux},
	"secret.list":               {PermAux, PermAgent, PermAdmin},
	"secret.put":                {PermAdmin},
	"secret.rotate":             {PermAdmin},
	"secret.revoke":             {PermAdmin},
	"proc.launch":               {PermAux},
	"pane.cdp":                  {PermAux},            // spec 008 O8c: HTTP upgrade, CDP relay of one pane (T086)
	"pane.open":                 {PermAgent, PermAux}, // A10 agent pane tools, proxied to aux (pane_tools.go)
	"pane.snapshot":             {PermAgent, PermAux},
	"pane.act":                  {PermAgent, PermAux},
	"pane.lease":                {PermAgent, PermAux},
	"pane.list":                 {PermAgent, PermAux},
	"pane.canvas_show":          {PermAgent, PermAux},
	"proc.signal":               {PermAux, PermAdmin},
	"proc.list":                 {PermAux, PermAdmin},
	"bus.attach":                {PermAux},
	"bus.connect":               {PermAgent},
	"profile.create":            {PermAux},
	"profile.delete":            {PermAux},
	"fleet.send":                {PermAux, PermAdmin},
	"fleet.request":             {PermAux, PermAdmin},
	"fleet.subscribe":           {PermAux, PermAdmin},
	"fleet.status":              {PermAux, PermAgent, PermAdmin},
	"policy.check":              {PermAux, PermAdmin}, // spec 013 tail.go
	"policy.versions":           {PermAux, PermAdmin},
	"release.apply":             {PermAux},
	"term.run":                  {PermAux}, // spec 015: one owner-approved terminal command (ui.go, term package)
	"fleet.invites":             {PermAux}, // spec 015: invites with their node state (ui.go)
	"provider.setup":            {PermAux}, // R30: store/rotate provider key in vault & upsert egress profile (serve_egress.go)
	"backup.run":                {PermAux, PermAdmin},
	"backup.status":             {PermAux, PermAdmin},
	"realm.status":              {PermAux, PermAdmin},
	"realm.promote":             {PermAdmin},
	"fleet.doctor":              {PermAdmin},
	"node.list":                 {PermAdmin}, // spec 007 O7c: node.* run on the overlord only
	"node.approve":              {PermAdmin},
	"node.revoke":               {PermAdmin},
	"node.scope_set":            {PermAdmin},
	"fleet.send_object":         {PermAux, PermAdmin},
	"release.status":            {PermAux, PermAdmin},
	"release.stage":             {PermAdmin},
	"release.activate":          {PermAdmin},
	"release.rollback":          {PermAdmin},
	"release.quarantine":        {PermAdmin},
	"gate.run":                  {PermAux},
	"gate.report":               {PermAux},
	"stop.status":               {PermAux, PermAgent, PermAdmin},
	"stop.set":                  {PermAdmin},
	"stop.clear":                {PermAdmin},
	"node.restart":              {PermAux, PermAdmin},
	"telemetry.flight_recorder": {PermAux, PermAdmin},
	"identity.verify_assertion": {PermAux},
	"sign.verify":               {PermAux},
	"live.publish":              {PermAux},
	"live.subscribe":            {PermAux},
	"live.reply":                {PermAux},
	"budget.status":             {PermAgent, PermAdmin},
	"budget.set":                {PermAdmin},
}

// OpPermissions allow one op of a method beyond its row (spec 008 O8c; enforced by broker card T089).
var OpPermissions = map[string]map[string][]PrincipalType{
	"escalate": {"app.act": {PermAux}},
}

// ClassifyPrincipal maps a resolved principal identifier (e.g. "aux", "agent:coder",
// "plugin:telegram@node", "mcp:git@coder", "admin", or shorthand "X", "G", "P", "A")
// to its section 2.2 PrincipalType.
func ClassifyPrincipal(principal string) (PrincipalType, bool) {
	p := strings.TrimSpace(principal)
	switch {
	case p == "aux" || p == string(PermAux):
		return PermAux, true
	case p == "agent" || strings.HasPrefix(p, "agent:") || p == string(PermAgent):
		return PermAgent, true
	case p == "plugin" || strings.HasPrefix(p, "plugin:") ||
		p == "mcp" || strings.HasPrefix(p, "mcp:") || p == string(PermPlugin):
		return PermPlugin, true
	case p == "admin" || p == string(PermAdmin):
		return PermAdmin, true
	default:
		return "", false
	}
}

// IsMethodAllowed reports whether principal is permitted to invoke method according to section 2.2.
func IsMethodAllowed(method, principal string) bool {
	allowed, ok := MethodPermissions[method]
	if !ok {
		return false
	}
	pt, ok := ClassifyPrincipal(principal)
	if !ok {
		return false
	}
	return slices.Contains(allowed, pt)
}

// isOpAllowed checks per-op permission overrides (OpPermissions, e.g. aux calling escalate for app.act).
func isOpAllowed(method, principal string, rawParams json.RawMessage) bool {
	ops, ok := OpPermissions[method]
	if !ok || len(rawParams) == 0 {
		return false
	}
	var p struct {
		Op string `json:"op"`
	}
	if err := json.Unmarshal(rawParams, &p); err != nil || p.Op == "" {
		return false
	}
	pt, ok := ClassifyPrincipal(principal)
	return ok && slices.Contains(ops[p.Op], pt)
}

// Server serves core.v1 JSON-RPC 2.0 requests over a local socket or named pipe.
type Server struct {
	Ledger    *ledger.Writer
	Policy    *policy.Engine
	Stop      *stop.Store
	Recorder  *telemetry.Recorder
	Blobs     *blob.Store
	OnStop    func(stop.Status)
	Principal func(Peer) (string, error)
	Budget    *budget.Budget // T041 budget.status, budget.set (budget.go); nil = E_UNAVAILABLE
	Gate      GateService    // spec 011 gate.run / gate.report (gate.go); nil = E_UNAVAILABLE
	// CheckChange vets change_proposed / change_decided appends and change.propose sends; nil = allow.
	CheckChange func(kind string, payload []byte) error
	tailMu      sync.Mutex   // guards Tail.Release (built on the first release.apply)
	Tail        TailConfig   // spec 013 policy.check, policy.versions, release.apply, backup.* (tail.go)
	Term        *term.Runner // spec 015 term.run (ui.go); nil = E_UNAVAILABLE
	Invites     InviteLister // spec 015 fleet.invites (ui.go); nil = E_UNAVAILABLE
	Fleet       Fleet        // T067 fleet.*, realm.status, realm.promote (fleet.go); nil = fleet disabled

	// FleetStop runs stop.set / stop.clear with scope "fleet" (spec 010 T121/T122): set=false resumes;
	// nil keeps the fleet scope E_UNAVAILABLE.
	FleetStop func(ctx context.Context, principal string, set, killInflight bool) error

	// Restart handles node.restart (R34). When nil, dispatchOps falls back to s.Handle("node.restart", ...).
	Restart RestartFunc

	// RemoteRestart forwards node.restart for a non-local node (overlord -> minion via fleetd);
	// nil keeps remote node restarts E_UNAVAILABLE.
	RemoteRestart func(ctx context.Context, node, target, principal, reason string) (RestartResult, error)

	// PaneSocket is the aux-node pane controller socket for pane.open/snapshot/act/lease/list (pane_tools.go);
	// "" means $TRELLIS_PANE_SOCKET, else DefaultPaneSocket. PaneDial, if set, replaces the socket dial.
	PaneSocket string
	PaneDial   func(ctx context.Context) (net.Conn, error)

	// Optional metadata returned by core.hello and policy.status.
	NodeID       string
	Role         string
	CoreVersion  string
	BundleHash   string
	PolicySource string
	Overrides    int
	Isolation    string

	// Logf receives non-fatal transport events (a rejected client, an accept
	// error Serve recovered from). Nil means log.Printf.
	Logf func(format string, args ...any)

	// HTTP serves connections that start with an HTTP/1.1 request line (design 2.1: net.request at
	// /egress/); nil keeps every connection JSON-RPC. See http.go.
	HTTP http.Handler

	// Redact, if set, filters secret values out of log lines and flight recorder snapshots (E19-S04).
	Redact func([]byte) []byte

	// IdempotencyMaxBytes caps the result bytes the request_id cache holds; 0 means 32 MiB (v1.2.0 M1, R206).
	IdempotencyMaxBytes int64
	// IdempotencyNow is the clock the request_id cache expiry reads; nil means time.Now (tests set it).
	IdempotencyNow func() time.Time

	mu             sync.Mutex
	methods        map[string]MethodFunc // see Handle (hooks.go)
	cache          *idempotencyCache
	inflight       map[string]*inflightCall
	auxMu          sync.Mutex
	auxActiveConns int
	auxSeen        bool
	auxRestarts    int
}

type auxConnKey struct{}

// AuxStatus reports whether an aux heartbeat session is currently active on this server and
// how many times aux has reconnected after a previous session ended.
func (s *Server) AuxStatus() (running bool, restarts int) {
	s.auxMu.Lock()
	defer s.auxMu.Unlock()
	return s.auxActiveConns > 0, s.auxRestarts
}

func (s *Server) auxConnOpened() {
	s.auxMu.Lock()
	if s.auxSeen && s.auxActiveConns == 0 {
		s.auxRestarts++
	}
	s.auxSeen = true
	s.auxActiveConns++
	s.auxMu.Unlock()
}

func (s *Server) auxConnClosed() {
	s.auxMu.Lock()
	if s.auxActiveConns > 0 {
		s.auxActiveConns--
	}
	s.auxMu.Unlock()
}

// inflightCall lets concurrent requests that share a request_id wait for the first
// one instead of executing twice (docs/spec/05-design.md section 5.2).
type inflightCall struct {
	fingerprint string
	done        chan struct{}
	resp        rpcResponse
}

// idempotencyEntry stores the fingerprinted request and serialized result in the in-memory request_id cache.
// The cache is keyed by principal and request_id and satisfies the first-slice single-process idempotency
// of docs/spec/05-design.md section 5.2; results do not survive a restart. Entries leave in the order they
// were added: when they are 10 minutes old, when the result bytes pass the budget (32 MiB), or when the
// entry count passes defaultIdempotencyCap. A durable store is a later card. Errors are never cached, so a
// failed call can be retried with the same request_id.
type idempotencyEntry struct {
	key         string
	fingerprint string
	result      json.RawMessage
	added       time.Time
}

type idempotencyCache struct {
	cap      int
	maxBytes int64
	ttl      time.Duration
	bytes    int64      // sum of len(result) over all entries
	ll       *list.List // front = newest
	items    map[string]*list.Element
}

func newIdempotencyCache(capacity int, maxBytes int64, ttl time.Duration) *idempotencyCache {
	if capacity <= 0 {
		capacity = defaultIdempotencyCap
	}
	if maxBytes <= 0 {
		maxBytes = defaultIdempotencyMaxBytes
	}
	return &idempotencyCache{cap: capacity, maxBytes: maxBytes, ttl: ttl, ll: list.New(), items: map[string]*list.Element{}}
}

func (c *idempotencyCache) remove(el *list.Element) {
	c.ll.Remove(el)
	e := el.Value.(idempotencyEntry)
	c.bytes -= int64(len(e.result))
	delete(c.items, e.key)
}

// expire drops every entry added at or before now-ttl. The list is in add order, so it stops at the first young one.
func (c *idempotencyCache) expire(now time.Time) {
	for el := c.ll.Back(); el != nil; el = c.ll.Back() {
		if now.Sub(el.Value.(idempotencyEntry).added) <= c.ttl {
			return
		}
		c.remove(el)
	}
}

func (c *idempotencyCache) get(key string, now time.Time) (idempotencyEntry, bool) {
	c.expire(now)
	el, ok := c.items[key]
	if !ok {
		return idempotencyEntry{}, false
	}
	return el.Value.(idempotencyEntry), true
}

func (c *idempotencyCache) put(entry idempotencyEntry, now time.Time) {
	c.expire(now)
	if el, ok := c.items[entry.key]; ok {
		c.remove(el)
	}
	if int64(len(entry.result)) > c.maxBytes {
		return // one result bigger than the whole budget is not kept
	}
	entry.added = now
	for c.ll.Len() > 0 && (c.ll.Len() >= c.cap || c.bytes+int64(len(entry.result)) > c.maxBytes) {
		c.remove(c.ll.Back())
	}
	c.items[entry.key] = c.ll.PushFront(entry)
	c.bytes += int64(len(entry.result))
}

// idemNow reads the cache clock.
func (s *Server) idemNow() time.Time {
	if s.IdempotencyNow != nil {
		return s.IdempotencyNow()
	}
	return time.Now()
}

// idemCache returns the cache, making it on first use. The caller holds s.mu.
func (s *Server) idemCache() *idempotencyCache {
	if s.cache == nil {
		s.cache = newIdempotencyCache(defaultIdempotencyCap, s.IdempotencyMaxBytes, idempotencyTTL)
	}
	return s.cache
}

// CacheStats reports the idempotency cache size: entries held and the total bytes of their cached results.
// It is read by trellisd's periodic 'mem' line (v1.2.0 M0a, R206) and takes the same lock the cache uses.
// Entries older than 10 minutes are dropped first, so the 'mem' line shows what is really held.
func (s *Server) CacheStats() (entries int, bytes int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cache == nil {
		return 0, 0
	}
	s.cache.expire(s.idemNow())
	return s.cache.ll.Len(), s.cache.bytes
}

// ListenAndServe opens a platform transport listener on endpoint and serves connections until ctx is canceled.
func (s *Server) ListenAndServe(ctx context.Context, endpoint string) error {
	ln, err := Listen(endpoint)
	if err != nil {
		return err
	}
	return s.Serve(ctx, ln)
}

// ErrClientFailed marks an Accept error that concerns one client only (it left
// before its peer credentials could be read, its connect failed, ...). The
// transport has already closed that connection; Serve logs it and keeps accepting.
var ErrClientFailed = errors.New("api: client connection failed")

// ErrAcceptTemporary marks an Accept error the listener can recover from (EMFILE,
// ENFILE, ENOBUFS, a failed pipe-instance creation). Serve backs off and retries.
var ErrAcceptTemporary = errors.New("api: temporary accept failure")

// acceptError tags a transport error with its kind (ErrClientFailed or
// ErrAcceptTemporary) while keeping the cause reachable through errors.Is/As.
type acceptError struct {
	kind  error
	cause error
}

func (e *acceptError) Error() string   { return e.kind.Error() + ": " + e.cause.Error() }
func (e *acceptError) Unwrap() []error { return []error{e.kind, e.cause} }

func clientFailed(cause error) error    { return &acceptError{kind: ErrClientFailed, cause: cause} }
func acceptTemporary(cause error) error { return &acceptError{kind: ErrAcceptTemporary, cause: cause} }

// Accept-retry backoff after a temporary or unclassified Accept error: 5ms
// doubling to 1s, reset by the next successful Accept (as net/http does).
const (
	acceptBackoffMin = 5 * time.Millisecond
	acceptBackoffMax = time.Second
)

func (s *Server) logf(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	if s.Redact != nil {
		msg = string(s.Redact([]byte(msg)))
	}
	if s.Logf != nil {
		s.Logf("%s", msg)
		return
	}
	log.Print(msg)
}

// peerResolver is implemented by a Conn whose peer identity is completed only
// after the first request bytes arrive (Windows: ImpersonateNamedPipeClient
// needs data read from the pipe). ServeConn calls it before handling any request
// and closes the connection if it fails.
type peerResolver interface {
	ResolvePeer() (Peer, error)
}

// Serve accepts connections from ln and handles each in a goroutine until ctx is
// canceled or ln is closed; those are the only two ways it ends, and both return
// nil. One client can never stop it: a per-client Accept failure (ErrClientFailed)
// is logged and skipped, and any other Accept error is logged and retried with
// backoff (5ms doubling to 1s, reset on success).
func (s *Server) Serve(ctx context.Context, ln Listener) error {
	if ln == nil {
		return errors.New("api: listener must not be nil")
	}

	var (
		wg        sync.WaitGroup
		connsMu   sync.Mutex
		openConns = make(map[Conn]struct{})
	)

	stopDone := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = ln.Close()
			connsMu.Lock()
			for c := range openConns {
				_ = c.Close()
			}
			connsMu.Unlock()
		case <-stopDone:
		}
	}()
	defer close(stopDone)

	var backoff time.Duration
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				break
			}
			if errors.Is(err, ErrClientFailed) {
				s.logf("api: %s: rejected one client, still accepting: %v", ln.Addr(), err)
				continue
			}
			if isClosedConnErr(err) {
				break
			}
			if backoff == 0 {
				backoff = acceptBackoffMin
			} else if backoff *= 2; backoff > acceptBackoffMax {
				backoff = acceptBackoffMax
			}
			s.logf("api: %s: accept error, retrying in %v: %v", ln.Addr(), backoff, err)
			t := time.NewTimer(backoff)
			select {
			case <-ctx.Done():
				t.Stop()
			case <-t.C:
			}
			continue
		}
		backoff = 0

		connsMu.Lock()
		openConns[conn] = struct{}{}
		connsMu.Unlock()

		wg.Add(1)
		go func(c Conn) {
			defer wg.Done()
			defer func() {
				connsMu.Lock()
				delete(openConns, c)
				connsMu.Unlock()
				_ = c.Close()
			}()
			s.ServeConn(ctx, c)
		}(conn)
	}

	wg.Wait()
	return nil
}

// isClosedConnErr reports whether an Accept error means the listener itself is
// closed. Per-client errors are tagged ErrClientFailed and checked before this.
func isClosedConnErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, net.ErrClosed) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrClosedPipe) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "use of closed") ||
		strings.Contains(msg, "closed network connection") ||
		strings.Contains(msg, "listener closed")
}

// rpcRequest is the wire format of an incoming JSON-RPC 2.0 request line.
type rpcRequest struct {
	JSONRPC   string          `json:"jsonrpc"`
	ID        json.RawMessage `json:"id"`
	RequestID string          `json:"request_id,omitempty"`
	Method    string          `json:"method"`
	Params    json.RawMessage `json:"params,omitempty"`
}

// rpcErrorObject is the JSON-RPC 2.0 error object whose data carries *errs.Error.
type rpcErrorObject struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    *errs.Error `json:"data"`
}

// rpcResponse is the wire format of an outgoing JSON-RPC 2.0 response line.
type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcErrorObject `json:"error,omitempty"`

	takeover func(context.Context, io.ReadWriteCloser) // see Takeover (takeover.go)
}

// ServeConn reads LF-delimited JSON-RPC 2.0 requests from conn and writes one LF-delimited response per request.
func (s *Server) ServeConn(ctx context.Context, conn Conn) {
	var auxConn bool
	ctx = context.WithValue(ctx, auxConnKey{}, &auxConn)
	defer func() {
		if auxConn {
			s.auxConnClosed()
		}
	}()

	peer := conn.Peer()
	resolver, pending := conn.(peerResolver)
	br := bufio.NewReaderSize(conn, 64*1024)

	if pending {
		// Wait for the first request bytes, then finish the identity before any
		// request is handled; fail closed by dropping only this connection.
		if _, err := br.Peek(1); err != nil {
			return
		}
		p, err := resolver.ResolvePeer()
		if err != nil {
			s.logf("api: rejected one client, peer credentials unavailable: %v", err)
			return
		}
		peer = p
	}
	if (s.HTTP != nil || s.Blobs != nil) && isHTTPStart(br) {
		s.serveHTTP(ctx, conn, br, peer)
		return
	}

	for {
		if ctx.Err() != nil {
			return
		}

		line, oversize, err := readLFLine(br, MaxLineBytes)
		if oversize {
			resp := newErrorResponse(
				json.RawMessage("null"),
				rpcCodeInvalidRequest,
				CodeInvalid,
				fmt.Sprintf("request line exceeds maximum length of %d bytes", MaxLineBytes),
			)
			if writeErr := writeJSONLine(conn, resp); writeErr != nil {
				return
			}
			if err != nil {
				return
			}
			continue
		}
		if len(line) == 0 && err != nil {
			return
		}

		line = bytes.TrimSuffix(line, []byte{'\r'})
		if len(bytes.TrimSpace(line)) == 0 {
			if err != nil {
				return
			}
			continue
		}

		resp := s.handleLine(ctx, peer, line)
		writeErr := writeJSONLine(conn, resp)
		if resp.takeover != nil {
			runTakeover(ctx, conn, br, resp.takeover)
			return
		}
		if writeErr != nil {
			return
		}
		if err != nil {
			return
		}
	}
}

// readLFLine reads a single line delimited ONLY by LF ('\n', 0x0A) up to maxBytes.
// Unlike scanners that split on Unicode line separators, bytes such as U+2028 or U+2029
// are preserved verbatim inside the returned slice. If the line before '\n' exceeds maxBytes,
// readLFLine drains the remainder of the line up to '\n' or EOF and returns oversize=true.
func readLFLine(r *bufio.Reader, maxBytes int) (line []byte, oversize bool, err error) {
	var buf []byte
	for {
		frag, readErr := r.ReadSlice('\n')
		if readErr == nil {
			// Found '\n' at the end of frag.
			content := frag[:len(frag)-1]
			if oversize || len(buf)+len(content) > maxBytes {
				return nil, true, nil
			}
			if len(buf) == 0 {
				out := make([]byte, len(content))
				copy(out, content)
				return out, false, nil
			}
			buf = append(buf, content...)
			return buf, false, nil
		}

		if errors.Is(readErr, bufio.ErrBufferFull) {
			if !oversize {
				if len(buf)+len(frag) > maxBytes {
					oversize = true
					buf = nil
				} else {
					buf = append(buf, frag...)
				}
			}
			continue
		}

		// EOF or underlying I/O error before '\n'.
		if len(frag) > 0 {
			if oversize || len(buf)+len(frag) > maxBytes {
				return nil, true, readErr
			}
			buf = append(buf, frag...)
		}
		return buf, oversize, readErr
	}
}

func writeJSONLine(w io.Writer, resp rpcResponse) error {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(resp); err != nil {
		return err
	}
	_, err := w.Write(buf.Bytes())
	return err
}

func newErrorResponse(id json.RawMessage, rpcCode int, errCode, message string) rpcResponse {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	e := errs.New(errCode, message)
	return rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error: &rpcErrorObject{
			Code:    rpcCode,
			Message: e.Error(),
			Data:    e,
		},
	}
}

// ErrPeerForbidden is returned (wrapped) by a Principal resolver for a caller whose identity
// is known but who may not use this endpoint (a non-root peer on the admin socket). The server
// answers E_FORBIDDEN before any method runs, instead of E_UNAUTHENTICATED.
var ErrPeerForbidden = errors.New("peer not allowed on this endpoint")

func (s *Server) resolvePrincipal(peer Peer) (string, error) {
	if s.Principal != nil {
		p, err := s.Principal(peer)
		if err != nil {
			return "", err
		}
		p = strings.TrimSpace(p)
		if p == "" {
			return "", errors.New("empty principal")
		}
		return p, nil
	}
	// Fail closed: without a resolver no caller identity can be established.
	return "", errors.New("server has no principal resolver")
}

func (s *Server) handleLine(ctx context.Context, peer Peer, line []byte) rpcResponse {
	var req rpcRequest
	if err := json.Unmarshal(line, &req); err != nil {
		return newErrorResponse(
			json.RawMessage("null"),
			rpcCodeParseError,
			CodeInvalid,
			fmt.Sprintf("malformed JSON-RPC request: %v", err),
		)
	}

	id := req.ID
	if len(id) == 0 {
		id = json.RawMessage("null")
	}

	if req.JSONRPC != "" && req.JSONRPC != "2.0" {
		return newErrorResponse(
			id,
			rpcCodeInvalidRequest,
			CodeInvalid,
			fmt.Sprintf("unsupported jsonrpc version %q", req.JSONRPC),
		)
	}
	if req.Method == "" {
		return newErrorResponse(
			id,
			rpcCodeInvalidRequest,
			CodeInvalid,
			"method is required",
		)
	}

	principal, err := s.resolvePrincipal(peer)
	if errors.Is(err, ErrPeerForbidden) {
		return newErrorResponse(id, rpcCodeServerError, errs.E_FORBIDDEN, err.Error())
	}
	if err != nil {
		return newErrorResponse(
			id,
			rpcCodeServerError,
			errs.E_UNAUTHENTICATED,
			fmt.Sprintf("caller identity not established: %v", err),
		)
	}

	if _, known := MethodPermissions[req.Method]; !known {
		return newErrorResponse(
			id,
			rpcCodeMethodNotFound,
			errs.E_NOT_FOUND,
			fmt.Sprintf("unknown method %q", req.Method),
		)
	}

	if !IsMethodAllowed(req.Method, principal) && !isOpAllowed(req.Method, principal, req.Params) {
		return newErrorResponse(
			id,
			rpcCodeServerError,
			errs.E_FORBIDDEN,
			fmt.Sprintf("principal %q is not allowed to call %q", principal, req.Method),
		)
	}

	reqID, cleanParams := extractRequestIDAndCleanParams(req.RequestID, req.Params)
	if pid := paramRequestID(req.Params); pid != "" {
		// handlers that record the call (term.run) keep the id the caller named in params, which the aux client sends
		// next to its own top-level idempotency key
		ctx = context.WithValue(ctx, requestIDKey{}, pid)
	}
	if reqID == "" {
		return withID(s.execute(ctx, principal, req.Method, cleanParams), id)
	}

	cacheKey := principal + "\x00" + reqID
	fingerprint := computeRequestFingerprint(req.Method, cleanParams)
	conflict := func() rpcResponse {
		return newErrorResponse(id, rpcCodeServerError, errs.E_CONFLICT,
			fmt.Sprintf("request_id %q already used with different method or params", reqID))
	}

	s.mu.Lock()
	cache := s.idemCache()
	if s.inflight == nil {
		s.inflight = make(map[string]*inflightCall)
	}
	if cached, ok := cache.get(cacheKey, s.idemNow()); ok {
		s.mu.Unlock()
		if cached.fingerprint != fingerprint {
			return conflict()
		}
		return rpcResponse{JSONRPC: "2.0", ID: id, Result: cached.result}
	}
	if call, ok := s.inflight[cacheKey]; ok {
		s.mu.Unlock()
		if call.fingerprint != fingerprint {
			return conflict()
		}
		select {
		case <-call.done:
			return withID(call.resp, id)
		case <-ctx.Done():
			return newErrorResponse(id, rpcCodeServerError, errs.E_UNAVAILABLE, "server shutting down")
		}
	}
	call := &inflightCall{fingerprint: fingerprint, done: make(chan struct{})}
	s.inflight[cacheKey] = call
	s.mu.Unlock()

	resp := s.execute(ctx, principal, req.Method, cleanParams)

	s.mu.Lock()
	call.resp = resp
	if resp.takeover != nil {
		// A connection takeover cannot be replayed onto another connection.
		call.resp = newErrorResponse(nil, rpcCodeServerError, errs.E_CONFLICT,
			fmt.Sprintf("request_id %q started a connection takeover; it cannot be replayed", reqID))
	} else if resp.Error == nil && idempotentMethods[req.Method] {
		cache.put(idempotencyEntry{key: cacheKey, fingerprint: fingerprint, result: resp.Result}, s.idemNow())
	}
	delete(s.inflight, cacheKey)
	s.mu.Unlock()
	close(call.done)

	return withID(resp, id)
}

// execute dispatches one method call and encodes its outcome as a response without an id.
func (s *Server) execute(ctx context.Context, principal, method string, params json.RawMessage) rpcResponse {
	result, rpcCode, errObj := s.dispatch(ctx, principal, method, params)
	if errObj != nil {
		return rpcResponse{
			JSONRPC: "2.0",
			Error:   &rpcErrorObject{Code: rpcCode, Message: errObj.Error(), Data: errObj},
		}
	}
	var run func(context.Context, io.ReadWriteCloser)
	if t, ok := result.(Takeover); ok && t.Run != nil {
		result, run = t.Result, t.Run
	}
	rawResult, err := marshalNoEscape(result)
	if err != nil {
		return newErrorResponse(nil, rpcCodeInternalError, errs.E_INTERNAL, err.Error())
	}
	return rpcResponse{JSONRPC: "2.0", Result: rawResult, takeover: run}
}

func withID(resp rpcResponse, id json.RawMessage) rpcResponse {
	resp.ID = id
	return resp
}

func marshalNoEscape(v any) (json.RawMessage, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return json.RawMessage(bytes.TrimRight(buf.Bytes(), "\n")), nil
}

// requestIDKey carries the request_id named in the call's params (stripped before dispatch) to its handler.
type requestIDKey struct{}

// paramRequestID is the request_id named inside params ("" when there is none).
func paramRequestID(raw json.RawMessage) string {
	var p struct {
		RequestID string `json:"request_id"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &p) != nil {
		return ""
	}
	return strings.TrimSpace(p.RequestID)
}

func requestIDFrom(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

func extractRequestIDAndCleanParams(topReqID string, rawParams json.RawMessage) (string, json.RawMessage) {
	reqID := strings.TrimSpace(topReqID)
	if len(rawParams) == 0 || string(rawParams) == "null" {
		return reqID, nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(rawParams, &obj); err != nil {
		return reqID, rawParams
	}
	if rawID, ok := obj["request_id"]; ok {
		var paramReqID string
		if err := json.Unmarshal(rawID, &paramReqID); err == nil && reqID == "" {
			reqID = strings.TrimSpace(paramReqID)
		}
		delete(obj, "request_id")
		cleaned, err := json.Marshal(obj)
		if err == nil {
			return reqID, cleaned
		}
	}
	return reqID, rawParams
}

func computeRequestFingerprint(method string, params json.RawMessage) string {
	var canonParams []byte
	if len(params) == 0 || string(params) == "null" {
		canonParams = []byte("{}")
	} else if c, err := envelope.Canonical(params); err == nil {
		canonParams = c
	} else {
		canonParams = bytes.TrimSpace(params)
	}
	h := sha256.New()
	h.Write([]byte(method))
	h.Write([]byte{0})
	h.Write(canonParams)
	return hex.EncodeToString(h.Sum(nil))
}

func (s *Server) dispatch(ctx context.Context, principal, method string, params json.RawMessage) (any, int, *errs.Error) {
	switch method {
	case "core.hello":
		return s.handleHello(principal, params)
	case "health.ping":
		return s.handleHealthPing(ctx, principal, params)
	case "ledger.append":
		return s.handleLedgerAppend(ctx, principal, params)
	case "ledger.read":
		return s.handleLedgerRead(principal, params)
	case "ledger.query":
		return s.handleLedgerQuery(ctx, principal, params)
	case "audit.export":
		return s.handleAuditExport(ctx, params)
	case "blob.get":
		return s.handleBlobGet(ctx, principal, params)
	case "blob.put":
		return s.handleBlobPut(params) // blob.go: JSON-RPC base64 put (pane frames, e2e008 S03)
	case "ledger.head":
		return s.handleLedgerHead()
	case "ledger.verify":
		return s.handleLedgerVerify(params)
	case "policy.decide":
		return s.handlePolicyDecide(principal, params)
	case "policy.status":
		return s.handlePolicyStatus()
	case "escalate", "escalation.status", "approvals.list", "approvals.show", "approvals.decide":
		return s.dispatchBroker(ctx, principal, method, params) // broker.go (T038)
	case "budget.status":
		return s.handleBudgetStatus(ctx, principal, params)
	case "budget.set":
		return s.handleBudgetSet(ctx, params)
	case "fleet.send":
		if e := s.checkFleetSend(params); e != nil {
			return nil, rpcCodeServerError, e
		}
		return s.dispatchFleet(ctx, principal, method, params)
	case "fleet.status", "fleet.request", "fleet.subscribe", "realm.status", "realm.promote", "fleet.doctor",
		"node.list", "node.approve", "node.revoke", "node.scope_set", "fleet.send_object":
		return s.dispatchFleet(ctx, principal, method, params) // fleet.go (T067)
	case "node.restart":
		return s.handleNodeRestart(ctx, principal, params) // restart.go (R34)
	case "term.run", "fleet.invites":
		return s.dispatchUI(ctx, method, params) // ui.go (spec 015)
	case "provider.setup":
		if fn := s.registered(method); fn != nil {
			res, e := fn(ctx, principal, params)
			if e != nil {
				return nil, rpcCodeApplication(e), e
			}
			return res, 0, nil
		}
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "provider setup is not configured on this node")
	case "pane.open", "pane.snapshot", "pane.act", "pane.lease", "pane.list", "pane.canvas_show":
		return s.dispatchPane(ctx, principal, method, params) // pane_tools.go (agent pane tools via aux)
	default:
		if out, code, e, ok := s.dispatchTail(method, params); ok {
			return out, code, e
		}
		if method == "gate.run" || method == "gate.report" {
			return s.dispatchGate(ctx, method, params) // gate.go; stays "planned" in gen until T137
		}
		if method == "telemetry.flight_recorder" && s.Redact != nil && s.Recorder != nil && s.Blobs != nil {
			return s.redactedFlightRecorder(params) // E19-S04; the plain path is in ops.go
		}
		if method == "escalation.consume" { // T089; stays "planned" in gen until T096 flips the flag and moves it to a case
			return s.dispatchBroker(ctx, principal, method, params)
		}
		return s.dispatchOps(ctx, principal, method, params)
	}
}

// HelloParams are the parameters for core.hello (docs/spec/05-design.md section 2.2).
type HelloParams struct {
	ClientVersion string   `json:"client_version,omitempty"`
	API           []string `json:"api,omitempty"`
}

// HelloResult is the result of core.hello (docs/spec/05-design.md section 2.2).
type HelloResult struct {
	CoreVersion string   `json:"core_version"`
	APIVersions []string `json:"api_versions"`
	NodeID      string   `json:"node_id"`
	Role        string   `json:"role"`
	Principal   string   `json:"principal"`
	// AuxVersion is the version of the active aux slot ("" when no aux was staged); the overlord's rollout reads
	// its own aux version from here, as minions report theirs in the heartbeat.
	AuxVersion string `json:"aux_version,omitempty"`
	Isolation  string `json:"isolation,omitempty"`
}

func (s *Server) handleHello(principal string, rawParams json.RawMessage) (any, int, *errs.Error) {
	var params HelloParams
	if len(rawParams) > 0 {
		if err := json.Unmarshal(rawParams, &params); err != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid core.hello params: %v", err))
		}
	}
	if len(params.API) > 0 && !slices.Contains(params.API, APIVersionV1) {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("unsupported api versions %v (server supports %s)", params.API, APIVersionV1))
	}

	coreVer := s.CoreVersion
	if coreVer == "" {
		coreVer = version.Version
	}
	nodeID := s.NodeID
	if nodeID == "" {
		nodeID = "n-local"
	}
	role := s.Role
	if role == "" {
		role = "minion"
	}

	return HelloResult{
		CoreVersion: coreVer,
		APIVersions: []string{APIVersionV1},
		NodeID:      nodeID,
		Role:        role,
		Principal:   principal,
		AuxVersion:  s.activeAuxVersion(),
		Isolation:   s.Isolation,
	}, 0, nil
}

// PingParams are the parameters for health.ping (docs/spec/05-design.md section 2.2).
type PingParams struct {
	LoopSeq int64  `json:"loop_seq,omitempty"`
	Status  string `json:"status,omitempty"`
}

// PingResult is the result of health.ping (docs/spec/05-design.md section 2.2).
type PingResult struct {
	OK bool `json:"ok"`
}

func (s *Server) handleHealthPing(ctx context.Context, principal string, rawParams json.RawMessage) (any, int, *errs.Error) {
	var params PingParams
	if len(rawParams) > 0 {
		if err := json.Unmarshal(rawParams, &params); err != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid health.ping params: %v", err))
		}
	}
	if principal == "aux" {
		if flag, ok := ctx.Value(auxConnKey{}).(*bool); ok {
			if params.Status == "stopping" {
				if *flag {
					*flag = false
					s.auxConnClosed()
				}
			} else if !*flag {
				*flag = true
				s.auxConnOpened()
			}
		}
	}
	return PingResult{OK: true}, 0, nil
}

// AppendEventInput represents a single event in ledger.append params (docs/spec/05-design.md section 2.2).
//
// NodeID and Imported are not part of the 2.2 caller contract
// ({kind, session_id?, turn_id?, payload|blob_ref, sensitivity}). They are decoded
// only so that handleLedgerAppend can refuse them: the core always stamps its own
// node and imported=0, and imported events come from sync import, never a socket caller.
type AppendEventInput struct {
	NodeID      string          `json:"node_id,omitempty"`
	AgentID     string          `json:"agent_id,omitempty"`
	SessionID   string          `json:"session_id,omitempty"`
	TurnID      string          `json:"turn_id,omitempty"`
	Kind        string          `json:"kind"`
	Sensitivity string          `json:"sensitivity"`
	KeyID       string          `json:"key_id,omitempty"`
	Payload     json.RawMessage `json:"payload,omitempty"`
	PayloadCT   []byte          `json:"payload_ct,omitempty"`
	BlobRef     string          `json:"blob_ref,omitempty"`
	PayloadHash string          `json:"payload_hash,omitempty"`
	Imported    int             `json:"imported,omitempty"`
}

// LedgerAppendParams are the parameters for ledger.append (docs/spec/05-design.md section 2.2).
type LedgerAppendParams struct {
	Events []AppendEventInput `json:"events"`
}

func (s *Server) handleLedgerAppend(ctx context.Context, principal string, rawParams json.RawMessage) (any, int, *errs.Error) {
	if s.Ledger == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "ledger writer is not configured")
	}
	if len(rawParams) == 0 {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, "ledger.append params required")
	}

	var params LedgerAppendParams
	if err := json.Unmarshal(rawParams, &params); err != nil {
		// Also accept a top-level array of events directly.
		var directEvents []AppendEventInput
		if arrErr := json.Unmarshal(rawParams, &directEvents); arrErr != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid ledger.append params: %v", err))
		}
		params.Events = directEvents
	}
	if len(params.Events) == 0 {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, "ledger.append requires at least one event")
	}

	callerClass, _ := ClassifyPrincipal(principal)
	callerAgentID := strings.TrimPrefix(principal, "agent:")

	events := make([]ledger.Event, len(params.Events))
	for i, in := range params.Events {
		if in.NodeID != "" || in.Imported != 0 {
			return nil, rpcCodeServerError, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("event[%d]: node_id and imported are set by the core and may not be supplied by %q", i, principal))
		}
		agentID := in.AgentID
		if callerClass == PermAgent {
			if agentID != "" && agentID != callerAgentID && agentID != principal {
				return nil, rpcCodeServerError, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("agent principal %q cannot append events for agent %q", principal, agentID))
			}
			if agentID == "" {
				agentID = callerAgentID
			}
		}

		if in.Kind == "change_proposed" || in.Kind == "change_decided" {
			if e := s.checkChange(in.Kind, in.Payload); e != nil {
				return nil, rpcCodeServerError, e
			}
		}

		sensitivity := in.Sensitivity
		if sensitivity == "" {
			sensitivity = ledger.SensitivityPublic
		}

		var payloadBytes []byte
		if len(in.Payload) > 0 && string(in.Payload) != "null" {
			payloadBytes = []byte(in.Payload)
		} else if len(in.PayloadCT) > 0 {
			payloadBytes = in.PayloadCT
		}

		if strings.HasPrefix(in.Kind, "terminal_") && s.Redact != nil && len(in.Payload) > 0 {
			payloadBytes = s.Redact(payloadBytes) // spec 015: a typed command may carry a vault value
		}

		events[i] = ledger.Event{
			// NodeID empty: the writer stamps its own node. Imported stays 0.
			AgentID:     agentID,
			SessionID:   in.SessionID,
			TurnID:      in.TurnID,
			Kind:        in.Kind,
			Principal:   principal,
			Sensitivity: sensitivity,
			KeyID:       in.KeyID,
			Payload:     payloadBytes,
			BlobRef:     in.BlobRef,
			PayloadHash: in.PayloadHash,
		}
	}

	receipts, err := s.Ledger.Append(ctx, events)
	if err != nil {
		// The ledger reports per-event validation failures as "ledger: event[i]: ...";
		// anything else (closed writer, SQLite failure) is an internal error.
		if strings.HasPrefix(err.Error(), "ledger: event[") {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, err.Error())
		}
		return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
	}
	return receipts, 0, nil
}

// LedgerReadFilter filters events in ledger.read (docs/spec/05-design.md section 2.2).
type LedgerReadFilter struct {
	Kinds     []string `json:"kinds,omitempty"`
	SessionID string   `json:"session_id,omitempty"`
	AgentID   string   `json:"agent_id,omitempty"`
	NodeID    string   `json:"node_id,omitempty"` // events imported from that node (a minion's replicated ledger)
	// Imported reads every imported event (of node_id when set) in arrival order: from_seq applies to
	// import_seq. Without it and without node_id, ledger.read returns this node's own events only.
	Imported bool `json:"imported,omitempty"`
}

// LedgerReadParams are the parameters for ledger.read (docs/spec/05-design.md section 2.2).
type LedgerReadParams struct {
	FromSeq int64            `json:"from_seq,omitempty"`
	Limit   int              `json:"limit,omitempty"`
	Filter  LedgerReadFilter `json:"filter,omitempty"`
}

// EventRecord is the JSON representation of a ledger event returned by ledger.read.
type EventRecord struct {
	Seq         int64           `json:"seq"`
	EventID     string          `json:"event_id"`
	NodeID      string          `json:"node_id"`
	TS          string          `json:"ts"`
	AgentID     string          `json:"agent_id,omitempty"`
	SessionID   string          `json:"session_id,omitempty"`
	TurnID      string          `json:"turn_id,omitempty"`
	Kind        string          `json:"kind"`
	Principal   string          `json:"principal"`
	Sensitivity string          `json:"sensitivity"`
	KeyID       string          `json:"key_id,omitempty"`
	Payload     json.RawMessage `json:"payload,omitempty"`
	PayloadCT   []byte          `json:"payload_ct,omitempty"`
	BlobRef     string          `json:"blob_ref,omitempty"`
	PayloadHash string          `json:"payload_hash"`
	PrevHash    string          `json:"prev_hash"`
	Hash        string          `json:"hash"`
	Imported    int             `json:"imported"`
	ImportSeq   int64           `json:"import_seq,omitempty"` // arrival order of an imported event (filter.imported)
}

// LedgerReadResult is the result of ledger.read (docs/spec/05-design.md section 2.2).
type LedgerReadResult struct {
	Events []EventRecord `json:"events"`
}

// ledgerReadObserver, when set, is told about each ledger fetch made by ledger.read ("index" or
// "scan" and the row count). It is a test seam for the R82-C2 page counts; nil in production.
var ledgerReadObserver atomic.Pointer[func(source string, rows int)]

// SetLedgerReadObserver installs the ledger.read fetch observer and returns a function that removes it.
func SetLedgerReadObserver(fn func(source string, rows int)) (restore func()) {
	ledgerReadObserver.Store(&fn)
	return func() { ledgerReadObserver.Store(nil) }
}

func observeLedgerRead(source string, rows int) {
	if fn := ledgerReadObserver.Load(); fn != nil {
		(*fn)(source, rows)
	}
}

func (s *Server) handleLedgerRead(principal string, rawParams json.RawMessage) (any, int, *errs.Error) {
	if s.Ledger == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "ledger writer is not configured")
	}

	var params LedgerReadParams
	if len(rawParams) > 0 {
		if err := json.Unmarshal(rawParams, &params); err != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid ledger.read params: %v", err))
		}
	}
	if params.Limit < 0 {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, "limit must not be negative")
	}
	limit := params.Limit
	if limit == 0 || limit > MaxReadLimit {
		limit = MaxReadLimit
	}
	fromSeq := params.FromSeq
	if fromSeq < 1 {
		fromSeq = 1
	}

	callerClass, _ := ClassifyPrincipal(principal)
	callerAgentID := strings.TrimPrefix(principal, "agent:")
	if callerClass == PermAgent && params.Filter.AgentID != "" {
		filterAgent := strings.TrimPrefix(params.Filter.AgentID, "agent:")
		if filterAgent != callerAgentID {
			return nil, rpcCodeServerError, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("agent principal %q cannot read events for agent %q", principal, params.Filter.AgentID))
		}
	}

	matches := func(ev ledger.Event) bool {
		if callerClass == PermAgent {
			evAgent := strings.TrimPrefix(ev.AgentID, "agent:")
			evPrinc := strings.TrimPrefix(ev.Principal, "agent:")
			if evAgent != callerAgentID && evPrinc != callerAgentID {
				return false
			}
		}
		if len(params.Filter.Kinds) > 0 && !slices.Contains(params.Filter.Kinds, ev.Kind) {
			return false
		}
		if params.Filter.SessionID != "" && ev.SessionID != params.Filter.SessionID {
			return false
		}
		if params.Filter.AgentID != "" {
			wantAgent := strings.TrimPrefix(params.Filter.AgentID, "agent:")
			gotAgent := strings.TrimPrefix(ev.AgentID, "agent:")
			if gotAgent != wantAgent {
				return false
			}
		}
		return true
	}

	// Read in bounded pages of MaxReadLimit events and filter each page, so at most
	// one page is held in memory however large the ledger is (docs/spec/05-design.md
	// section 1, "limit at most 500"). Never call s.Ledger.Read with limit 0 here:
	// that loads every event from fromSeq to head.
	out := make([]EventRecord, 0, limit)
	cursor := fromSeq
	// This node's own events by default. Events replicated from minions are only read on request, so a
	// reader's from_seq cursor never mixes another node's seq space into the local one: filter.node_id reads
	// one origin by its own seq, filter.imported reads every origin in arrival order (from_seq = import_seq).
	local := !params.Filter.Imported && (params.Filter.NodeID == "" || params.Filter.NodeID == s.Ledger.NodeID())
	// R82-C2: when kinds, agent_id or session_id is set, look the matching rows up in the event index
	// (ledger.ReadIndexed) instead of paging through every event. The index is used only while its head
	// is the ledger head; otherwise, or with no indexed field, this is the page scan below. matches()
	// still runs on every row, so the agent-principal rule and the results are the same either way.
	qf := ledger.QueryFilter{Types: params.Filter.Kinds, SessionID: params.Filter.SessionID}
	if a := strings.TrimPrefix(params.Filter.AgentID, "agent:"); a != "" {
		qf.AgentIDs = []string{a, "agent:" + a}
	}
	useIndex := local
	for local && len(out) < limit {
		if useIndex {
			chunk := limit - len(out)
			if callerClass == PermAgent {
				chunk = MaxReadLimit // the agent rule may drop rows, so fetch a full chunk
			}
			res, ok, err := s.Ledger.ReadIndexed(context.Background(), qf, cursor, chunk)
			if err != nil {
				return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
			}
			if ok {
				observeLedgerRead("index", len(res.Events))
				for _, ev := range res.Events {
					if len(out) < limit && matches(ev) {
						out = append(out, toEventRecord(ev))
					}
				}
				if !res.HasMore || len(res.Events) == 0 {
					break
				}
				cursor = res.Events[len(res.Events)-1].Seq + 1
				continue
			}
			useIndex = false // index missing, behind, or no indexed field: scan from the cursor
		}
		page, err := s.Ledger.Read(cursor, MaxReadLimit)
		if err != nil {
			return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
		}
		observeLedgerRead("scan", len(page))
		for _, ev := range page {
			if len(out) >= limit {
				break
			}
			if matches(ev) {
				out = append(out, toEventRecord(ev))
			}
		}
		if len(page) < MaxReadLimit {
			break
		}
		cursor = page[len(page)-1].Seq + 1
	}
	switch {
	case params.Filter.Imported:
		for ic := fromSeq; len(out) < limit; {
			page, err := s.Ledger.ImportedSince(params.Filter.NodeID, ic, MaxReadLimit)
			if err != nil {
				return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
			}
			for _, ie := range page {
				if len(out) < limit && matches(ie.Event) {
					rec := toEventRecord(ie.Event)
					rec.ImportSeq = ie.ImportSeq
					out = append(out, rec)
				}
			}
			if len(page) < MaxReadLimit {
				break
			}
			ic = page[len(page)-1].ImportSeq + 1
		}
	case params.Filter.NodeID != "" && params.Filter.NodeID != s.Ledger.NodeID():
		for ic := fromSeq; len(out) < limit; {
			page, err := s.Ledger.ImportedEvents(params.Filter.NodeID, ic, MaxReadLimit)
			if err != nil {
				return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
			}
			for _, ev := range page {
				if len(out) < limit && matches(ev) {
					out = append(out, toEventRecord(ev))
				}
			}
			if len(page) < MaxReadLimit {
				break
			}
			ic = page[len(page)-1].Seq + 1
		}
	}

	return LedgerReadResult{Events: out}, 0, nil
}

// toEventRecord converts a ledger event to its ledger.read JSON form.
func toEventRecord(ev ledger.Event) EventRecord {
	rec := EventRecord{
		Seq:         ev.Seq,
		EventID:     ev.EventID,
		NodeID:      ev.NodeID,
		TS:          ev.TS,
		AgentID:     ev.AgentID,
		SessionID:   ev.SessionID,
		TurnID:      ev.TurnID,
		Kind:        ev.Kind,
		Principal:   ev.Principal,
		Sensitivity: ev.Sensitivity,
		KeyID:       ev.KeyID,
		BlobRef:     ev.BlobRef,
		PayloadHash: ev.PayloadHash,
		PrevHash:    ev.PrevHash,
		Hash:        ev.Hash,
		Imported:    ev.Imported,
	}
	if len(ev.Payload) > 0 {
		rec.PayloadCT = ev.Payload
		if json.Valid(ev.Payload) {
			rec.Payload = json.RawMessage(ev.Payload)
		} else {
			quoted, _ := json.Marshal(string(ev.Payload))
			rec.Payload = json.RawMessage(quoted)
		}
	}
	return rec
}

// LedgerHeadResult is the result of ledger.head (docs/spec/05-design.md section 2.2).
type LedgerHeadResult struct {
	Seq  int64  `json:"seq"`
	Hash string `json:"hash"`
}

func (s *Server) handleLedgerHead() (any, int, *errs.Error) {
	if s.Ledger == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "ledger writer is not configured")
	}
	seq, hash := s.Ledger.Head()
	return LedgerHeadResult{
		Seq:  seq,
		Hash: hash,
	}, 0, nil
}

// LedgerVerifyParams are the parameters for ledger.verify (docs/spec/05-design.md section 2.2).
type LedgerVerifyParams struct {
	FromSeq int64 `json:"from_seq,omitempty"`
}

// LedgerVerifyResult is the result of ledger.verify (docs/spec/05-design.md section 2.2).
type LedgerVerifyResult struct {
	OK          bool   `json:"ok"`
	FirstBadSeq *int64 `json:"first_bad_seq,omitempty"`
}

func (s *Server) handleLedgerVerify(rawParams json.RawMessage) (any, int, *errs.Error) {
	if s.Ledger == nil {
		return nil, rpcCodeServerError, errs.New(errs.E_UNAVAILABLE, "ledger writer is not configured")
	}
	var params LedgerVerifyParams
	if len(rawParams) > 0 {
		if err := json.Unmarshal(rawParams, &params); err != nil {
			return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid ledger.verify params: %v", err))
		}
	}
	err := s.Ledger.Verify(params.FromSeq)
	if err == nil {
		return LedgerVerifyResult{OK: true}, 0, nil
	}
	var verr *ledger.VerifyError
	if errors.As(err, &verr) {
		badSeq := verr.Seq
		return LedgerVerifyResult{
			OK:          false,
			FirstBadSeq: &badSeq,
		}, 0, nil
	}
	return nil, rpcCodeInternalError, errs.New(errs.E_INTERNAL, err.Error())
}

// PolicyDecideResult is the result of policy.decide (docs/spec/05-design.md section 2.2).
type PolicyDecideResult struct {
	Decision      policy.Effect `json:"decision"`
	PolicyIDs     []string      `json:"policy_ids"`
	Reasons       []string      `json:"reasons,omitempty"`
	BundleVersion string        `json:"bundle_version"`
	Hardline      bool          `json:"hardline,omitempty"` // spec 007 design decision 13 (E_HARDLINE)
}

func (s *Server) handlePolicyDecide(callerPrincipal string, rawParams json.RawMessage) (any, int, *errs.Error) {
	if len(rawParams) == 0 {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, "policy.decide params required")
	}
	var req policy.Request
	if err := json.Unmarshal(rawParams, &req); err != nil {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("invalid policy.decide params: %v", err))
	}
	if req.Action == "" {
		return nil, rpcCodeInvalidParams, errs.New(errs.E_BAD_REQUEST, "policy.decide action is required")
	}
	if req.Principal == "" {
		req.Principal = callerPrincipal
	}
	// Agents may only ask about their own principal (section 2.2: G = own resources only).
	if pt, _ := ClassifyPrincipal(callerPrincipal); pt == PermAgent && req.Principal != callerPrincipal {
		return nil, rpcCodeServerError, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("agent principal %q cannot ask policy.decide for %q", callerPrincipal, req.Principal))
	}

	var dec policy.Decision
	if s.Policy != nil {
		dec = s.Policy.Decide(req)
	} else {
		dec = (&policy.Engine{}).Decide(req)
	}
	dec = policy.ExecAsk(req, dec) // D14: an agent terminal command always waits for the owner

	policyIDs := dec.PolicyIDs
	if policyIDs == nil {
		policyIDs = []string{}
	}
	bundleVer := dec.BundleVersion
	if bundleVer == "" {
		bundleVer = "none"
	}

	return PolicyDecideResult{
		Decision:      dec.Effect,
		PolicyIDs:     policyIDs,
		Reasons:       dec.Reasons,
		BundleVersion: bundleVer,
		Hardline:      dec.Hardline,
	}, 0, nil
}

// PolicyStatusResult is the result of policy.status (docs/spec/05-design.md section 2.2).
type PolicyStatusResult struct {
	BundleVersion string `json:"bundle_version"`
	BundleHash    string `json:"bundle_hash"`
	Source        string `json:"source"`
	Overrides     int    `json:"overrides"`
}

func (s *Server) handlePolicyStatus() (any, int, *errs.Error) {
	var bundleVer string
	if s.Policy != nil {
		bundleVer = s.Policy.Decide(policy.Request{}).BundleVersion
	}

	source := s.PolicySource
	bundleHash := s.BundleHash

	if bundleVer == "" || (s.Policy != nil && s.Policy.NoBundle()) {
		bundleVer = "none"
		if source == "" {
			source = "none"
		}
		if bundleHash == "" {
			sum := sha256.Sum256(nil)
			bundleHash = "sha256:" + hex.EncodeToString(sum[:])
		}
	} else {
		if source == "" {
			source = "fleet"
		}
		if bundleHash == "" {
			sum := sha256.Sum256([]byte(bundleVer))
			bundleHash = "sha256:" + hex.EncodeToString(sum[:])
		}
	}

	return PolicyStatusResult{
		BundleVersion: bundleVer,
		BundleHash:    bundleHash,
		Source:        source,
		Overrides:     s.Overrides,
	}, 0, nil
}
