// Package natsx runs the overlord's in-process NATS JetStream server (component K14).
//
// Implements: specs/006-m2-the-fleet/spec.md design decisions 3 and 4, scenarios 7 and 8;
// docs/spec/03-architecture.md K14, ADR-002 (and its T060 addendum under ADR-009), 8.2 subject
// layout and per-minion permissions; story E12-S05.
//
// nats-server v2.15.3 has no option that accepts a net.Listener (its only listener comes from
// net.Listen on Host:Port; DontListen leaves only in-process pipes, whose addresses all read
// "pipe"). So the server binds 127.0.0.1:0 and Start runs an accept loop on the injected listener
// (the tsnet listener in production) that splices each connection to that loopback port. The
// splice records the loopback source address it dialed from, so the authenticator can map the
// address the server sees back to the original tailnet address. A direct loopback connection that
// did not come through the splice has no mapping and is refused.
package natsx

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

// Config configures Start.
type Config struct {
	// StateDir is the core state dir; JetStream stores under <StateDir>/nats.
	StateDir string
	// Listener is the only listener clients may connect through (tsnet :4222 in production,
	// 127.0.0.1:0 in tests). Start takes ownership and closes it on Shutdown.
	Listener net.Listener
	// WhoIs maps a client's original remote address (host:port) to its tailnet identity.
	WhoIs WhoIsFunc
	// Lookup maps a tailnet node key to the registered node id and whether it is active.
	Lookup LookupFunc
	// OnReject, if set, is called for every refused connection (for peer_rejected events).
	OnReject func(remoteAddr, reason string)
	// Log receives the server's log lines, bounded (see boundedLogger). Nil discards.
	Log *slog.Logger
	// ServerName defaults to "trellis-overlord".
	ServerName string
	// RequireCred makes a tailnet client present a channel credential signed by RealmPub (spec 007
	// decision 7); the in-process overlord token path is unchanged.
	RequireCred bool
	RealmPub    ed25519.PublicKey
}

// Server is a running in-process NATS JetStream server.
type Server struct {
	ns     *server.Server
	opts   *server.Options
	ln     net.Listener
	inner  string // 127.0.0.1:port the nats server listens on
	auth   *authenticator
	splice *spliceTable

	imu sync.Mutex
	ic  *nats.Conn
	ijs jetstream.JetStream

	wg       sync.WaitGroup
	mu       sync.Mutex
	conns    map[net.Conn]struct{}
	closed   bool
	shutOnce sync.Once
}

// Start runs the server and the accept loop on cfg.Listener.
func Start(cfg Config) (*Server, error) {
	if cfg.StateDir == "" || cfg.Listener == nil || cfg.WhoIs == nil || cfg.Lookup == nil {
		return nil, errors.New("natsx: StateDir, Listener, WhoIs and Lookup are required")
	}
	if cfg.RequireCred && len(cfg.RealmPub) != ed25519.PublicKeySize {
		return nil, errors.New("natsx: RequireCred needs RealmPub")
	}
	tok := make([]byte, 32)
	if _, err := rand.Read(tok); err != nil {
		return nil, fmt.Errorf("natsx: token: %w", err)
	}
	st := &spliceTable{m: map[string]string{}, exp: map[string]time.Time{}}
	auth := &authenticator{
		token:    hex.EncodeToString(tok),
		whois:    cfg.WhoIs,
		lookup:   cfg.Lookup,
		splice:   st,
		onReject: cfg.OnReject,
		reqCred:  cfg.RequireCred,
		realmPub: cfg.RealmPub,
	}
	name := cfg.ServerName
	if name == "" {
		name = "trellis-overlord"
	}
	opts := &server.Options{
		ServerName: name,
		Host:       "127.0.0.1",
		Port:       server.RANDOM_PORT,
		HTTPPort:   0, // no monitor
		NoSigs:     true,
		NoLog:      false,
		JetStream:  true,
		StoreDir:   filepath.Join(cfg.StateDir, "nats"),
		// SyncAlways is the server option behind `sync_interval: always`: the file store fsyncs
		// every message before the PubAck (ADR-002, spike N S8).
		SyncAlways:                 true,
		CustomClientAuthentication: auth,
		MaxControlLine:             4096,
		DisableShortFirstPing:      true,
		MaxPending:                 8 << 20,         // R206 M4: cap per-client pending buffer (default 64 MiB)
		WriteDeadline:              2 * time.Second, // R206 M4: cut stalled writers promptly
		JetStreamMaxMemory:         64 << 20,        // R206 M4: cap JetStream memory storage (default 75% of RAM)
	}
	ns, err := server.NewServer(opts)
	if err != nil {
		return nil, fmt.Errorf("natsx: new server: %w", err)
	}
	ns.SetLoggerV2(newBoundedLogger(cfg.Log), false, false, false)
	ns.Start()
	if !ns.ReadyForConnections(10 * time.Second) {
		ns.Shutdown()
		return nil, errors.New("natsx: server not ready")
	}
	s := &Server{
		ns: ns, opts: opts, ln: cfg.Listener, inner: ns.Addr().String(), auth: auth, splice: st,
		conns: map[net.Conn]struct{}{},
	}
	s.wg.Add(1)
	go s.acceptLoop()
	return s, nil
}

// Addr is the injected listener's address (what clients dial).
func (s *Server) Addr() net.Addr { return s.ln.Addr() }

// NATS returns the underlying server (for tests and diagnostics only).
func (s *Server) NATS() *server.Server { return s.ns }

// Connect opens the overlord's own in-process client: a net.Pipe into the server (never a
// socket), authenticated by the per-start random token. It has no subject restrictions.
func (s *Server) Connect(opts ...nats.Option) (*nats.Conn, error) {
	all := append([]nats.Option{
		nats.InProcessServer(s.ns),
		nats.Token(s.auth.token),
		nats.Name("trellis-overlord-internal"),
	}, opts...)
	return nats.Connect("", all...)
}

// JetStream returns a JetStream handle on a shared internal client, opened on first use.
func (s *Server) JetStream() (jetstream.JetStream, error) {
	s.imu.Lock()
	defer s.imu.Unlock()
	if s.ijs != nil {
		return s.ijs, nil
	}
	nc, err := s.Connect()
	if err != nil {
		return nil, fmt.Errorf("natsx: internal client: %w", err)
	}
	js, err := jetstream.New(nc)
	if err != nil {
		nc.Close()
		return nil, err
	}
	s.ic, s.ijs = nc, js
	return js, nil
}

// Shutdown stops the accept loop, closes every spliced connection and stops the server.
func (s *Server) Shutdown() {
	s.shutOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		_ = s.ln.Close()
		for c := range s.conns {
			_ = c.Close()
		}
		s.mu.Unlock()
		s.imu.Lock()
		if s.ic != nil {
			s.ic.Close()
		}
		s.imu.Unlock()
		s.ns.Shutdown()
		s.ns.WaitForShutdown()
		s.wg.Wait()
	})
}

func (s *Server) acceptLoop() {
	defer s.wg.Done()
	for {
		c, err := s.ln.Accept()
		if err != nil {
			s.mu.Lock()
			closed := s.closed
			s.mu.Unlock()
			var ne net.Error
			if !closed && errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return
		}
		s.wg.Add(1)
		go s.spliceConn(c)
	}
}

func (s *Server) track(c net.Conn, add bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if add {
		if s.closed {
			return false
		}
		s.conns[c] = struct{}{}
	} else {
		delete(s.conns, c)
	}
	return true
}

// spliceConn copies bytes between the outer connection and a fresh loopback connection to the
// server. The mapping inner-local-address -> outer-remote-address is recorded before any byte
// is copied, so it exists when the server authenticates the CONNECT.
func (s *Server) spliceConn(outer net.Conn) {
	defer s.wg.Done()
	inner, err := net.DialTimeout("tcp", s.inner, 5*time.Second)
	if err != nil {
		_ = outer.Close()
		return
	}
	key := inner.LocalAddr().String()
	s.splice.put(key, outer.RemoteAddr().String())
	defer s.splice.del(key)
	if !s.track(outer, true) {
		_ = outer.Close()
		_ = inner.Close()
		return
	}
	s.track(inner, true)
	defer s.track(outer, false)
	defer s.track(inner, false)

	done := make(chan struct{}, 2)
	cp := func(dst, src net.Conn) {
		_, _ = io.Copy(dst, src)
		_ = dst.Close()
		_ = src.Close()
		done <- struct{}{}
	}
	go cp(inner, outer)
	go cp(outer, inner)
	<-done
	<-done
}

// Client is one admitted tailnet client: its node id and, with RequireCred, its credential expiry.
type Client struct {
	CID     uint64
	NodeID  string
	Expires time.Time
}

// Disconnect closes every tailnet client for which match is true (revoke, credential sweep) and
// returns how many it closed. The overlord's own clients are never matched.
func (s *Server) Disconnect(match func(Client) bool) int {
	cz, err := s.ns.Connz(&server.ConnzOptions{Username: true, Limit: 1 << 20})
	if err != nil {
		return 0
	}
	n := 0
	for _, ci := range cz.Conns {
		if ci.AuthorizedUser == "" || ci.AuthorizedUser == "overlord" {
			continue
		}
		c := Client{CID: ci.Cid, NodeID: ci.AuthorizedUser, Expires: s.splice.getExp(net.JoinHostPort(ci.IP, strconv.Itoa(ci.Port)))}
		if match(c) && s.ns.DisconnectClientByID(ci.Cid) == nil {
			n++
		}
	}
	return n
}

// ExtendCred updates the recorded credential expiry for every live client of nodeID (after cred.renew).
func (s *Server) ExtendCred(nodeID string, expires time.Time) {
	if !s.auth.reqCred {
		return
	}
	if cz, err := s.ns.Connz(&server.ConnzOptions{Username: true, Limit: 1 << 20}); err == nil {
		for _, ci := range cz.Conns {
			if ci.AuthorizedUser == nodeID {
				s.splice.setExp(net.JoinHostPort(ci.IP, strconv.Itoa(ci.Port)), expires)
			}
		}
	}
}

// spliceTable maps the loopback source address of a spliced connection to the original remote
// and to the expiry of the credential it was admitted with.
type spliceTable struct {
	mu  sync.Mutex
	m   map[string]string
	exp map[string]time.Time
}

func (t *spliceTable) put(k, v string) { t.mu.Lock(); t.m[k] = v; t.mu.Unlock() }
func (t *spliceTable) del(k string)    { t.mu.Lock(); delete(t.m, k); delete(t.exp, k); t.mu.Unlock() }
func (t *spliceTable) setExp(k string, e time.Time) {
	t.mu.Lock()
	if _, ok := t.m[k]; ok {
		t.exp[k] = e
	}
	t.mu.Unlock()
}
func (t *spliceTable) getExp(k string) time.Time { t.mu.Lock(); defer t.mu.Unlock(); return t.exp[k] }
func (t *spliceTable) get(k string) (string, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	v, ok := t.m[k]
	return v, ok
}
