package tailnet

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"

	"trellis.dev/core/internal/errs"
)

const defaultLogRingCap = 256

var _ Node = (*TSNetNode)(nil)

// LogRing is a bounded circular log buffer that redacts secret substrings.
type LogRing struct {
	mu      sync.Mutex
	cap     int
	lines   []string
	next    int
	count   int
	secrets []string
}

// NewLogRing returns a LogRing keeping at most capacity lines with secrets redacted.
func NewLogRing(capacity int, secrets ...string) *LogRing {
	if capacity <= 0 {
		capacity = defaultLogRingCap
	}
	var filtered []string
	for _, s := range secrets {
		if s != "" {
			filtered = append(filtered, s)
		}
	}
	return &LogRing{cap: capacity, lines: make([]string, capacity), secrets: filtered}
}

// Logf formats, scrubs secrets from, and appends one line to the ring.
func (r *LogRing) Logf(format string, args ...any) {
	msg := strings.TrimRight(fmt.Sprintf(format, args...), "\r\n")
	for _, s := range r.secrets {
		msg = strings.ReplaceAll(msg, s, "[REDACTED]")
	}
	r.mu.Lock()
	r.lines[r.next] = msg
	r.next = (r.next + 1) % r.cap
	if r.count < r.cap {
		r.count++
	}
	r.mu.Unlock()
}

// Lines returns buffered log lines in chronological order.
func (r *LogRing) Lines() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.count == 0 {
		return nil
	}
	out := make([]string, r.count)
	start := 0
	if r.count == r.cap {
		start = r.next
	}
	for i := range r.count {
		out[i] = r.lines[(start+i)%r.cap]
	}
	return out
}

type tsnetBackend interface {
	Up(context.Context) (*ipnstate.Status, error)
	LocalClient() (*local.Client, error)
	Dial(context.Context, string, string) (net.Conn, error)
	Listen(string, string) (net.Listener, error)
	ListenTLS(string, string) (net.Listener, error)
	Close() error
}

// TSNetNode implements Node using an embedded tailscale.com/tsnet Server.
type TSNetNode struct {
	cfg         Config
	dir         string
	log         *LogRing
	startMu     sync.Mutex
	mu          sync.RWMutex
	srv         *tsnet.Server
	backend     tsnetBackend
	lc          *local.Client
	self        Peer
	upAttempted bool
	keepKey     bool // a fresh key came from the pending file: keep it sealed next to the state after login
	started     bool
	closed      bool
}

// NewTSNet validates cfg, loads the optional AuthKey file, prepares
// <StateDir>/tailnet, and constructs an unstarted TSNetNode.
func NewTSNet(cfg Config) (*TSNetNode, error) {
	dir, err := cfg.TailnetDir()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("tailnet: create state dir %q: %w", dir, err)
	}
	var authKey string
	fromPending := false
	if keyPath := strings.TrimSpace(cfg.AuthKey); keyPath != "" {
		raw, err := os.ReadFile(keyPath)
		if err != nil {
			// The installed core deletes the auth key once tsnet has logged in (spec 007 decision 5). A node that
			// already holds its tailnet state must therefore start without the key instead of failing.
			if errors.Is(err, os.ErrNotExist) && loggedIn(dir) {
				raw, err = nil, nil
			} else if errors.Is(err, os.ErrNotExist) && keptKey(dir) != "" {
				raw, err = nil, nil // D87: the node was dropped before the first login finished; the kept key logs it in again
			} else {
				return nil, fmt.Errorf("tailnet: read auth key file %q: %w", keyPath, err)
			}
		}
		if len(raw) > 0 {
			authKey = strings.TrimSpace(string(raw))
			if authKey == "" {
				return nil, errs.New(errs.EBadRequest, "tailnet: auth key file is empty")
			}
			fromPending = true
		}
	}
	if authKey == "" {
		// D87: the pending key file is gone (the core deletes it after the first login) but the tailnet may have
		// dropped this node while the machine was off the network. tsnet only uses the key when it must log in
		// again, so offering the kept one costs nothing when the saved login is still good.
		authKey = keptKey(dir)
	}
	ring := NewLogRing(defaultLogRingCap, authKey)
	srv := &tsnet.Server{
		Dir:        dir,
		Hostname:   strings.TrimSpace(cfg.Hostname),
		Ephemeral:  cfg.Ephemeral,
		AuthKey:    authKey,
		ControlURL: strings.TrimSpace(cfg.ControlURL),
		Logf:       ring.Logf,
		UserLogf:   ring.Logf,
	}
	return &TSNetNode{cfg: cfg, dir: dir, log: ring, srv: srv, backend: srv, keepKey: authKey != "" && fromPending}, nil
}

// Dir returns <StateDir>/tailnet.
func (n *TSNetNode) Dir() string { return n.dir }

// Logs returns the bounded ring of redacted tsnet log lines.
func (n *TSNetNode) Logs() []string { return n.log.Lines() }

// Start brings the embedded tsnet node up and waits until it is running.
func (n *TSNetNode) Start(ctx context.Context) error {
	n.startMu.Lock()
	defer n.startMu.Unlock()

	n.mu.Lock()
	if n.closed {
		n.mu.Unlock()
		return errs.New(errs.EStopped, "tailnet: node is closed")
	}
	if n.started {
		n.mu.Unlock()
		return nil
	}
	firstAttempt := !n.upAttempted
	n.upAttempted = true
	backend := n.backend
	n.mu.Unlock()

	if firstAttempt && peerAPICompiled() {
		warnPeerAPI(n.log)
	}

	st, err := backend.Up(ctx)
	if err != nil {
		return fmt.Errorf("tailnet: tsnet up: %w", err)
	}
	lc, err := backend.LocalClient()
	if err != nil {
		return fmt.Errorf("tailnet: local client: %w", err)
	}
	self := peerFromSelf(st, n.cfg.Hostname)
	n.mu.Lock()
	if n.closed {
		n.mu.Unlock()
		return errs.New(errs.EStopped, "tailnet: node is closed")
	}
	n.lc, n.self, n.started = lc, self, true
	keep := n.keepKey
	n.mu.Unlock()
	if keep {
		if err := keepAuthKey(n.dir, n.srv.AuthKey); err != nil {
			n.log.Logf("tailnet: could not keep the rejoin key: %v", err) // never includes the key
		}
	}
	return nil
}

// Self returns this node's own Peer snapshot.
func (n *TSNetNode) Self() Peer {
	n.mu.RLock()
	defer n.mu.RUnlock()
	return n.self.Clone()
}

// Peers returns all known peers from LocalClient.Status.
func (n *TSNetNode) Peers(ctx context.Context) ([]Peer, error) {
	lc, err := n.localClient()
	if err != nil {
		return nil, err
	}
	st, err := lc.Status(ctx)
	if err != nil {
		return nil, fmt.Errorf("tailnet: status: %w", err)
	}
	peers := make([]Peer, 0, len(st.Peer))
	for _, ps := range st.Peer {
		if ps != nil {
			peers = append(peers, peerFromStatus(ps))
		}
	}
	sort.Slice(peers, func(i, j int) bool { return peers[i].NodeKey < peers[j].NodeKey })
	return peers, nil
}

// WhoIs resolves remoteAddr (IP or IP:port) to its tailnet Peer identity.
func (n *TSNetNode) WhoIs(ctx context.Context, remoteAddr string) (Peer, error) {
	p, _, err := n.WhoIsLogin(ctx, remoteAddr)
	return p, err
}

// WhoIsLogin resolves remoteAddr (IP or IP:port) to its tailnet Peer identity and UserProfile LoginName.
func (n *TSNetNode) WhoIsLogin(ctx context.Context, remoteAddr string) (Peer, string, error) {
	lc, err := n.localClient()
	if err != nil {
		return Peer{}, "", err
	}
	resp, err := lc.WhoIs(ctx, remoteAddr)
	if err != nil {
		return Peer{}, "", fmt.Errorf("tailnet: whois %q: %w", remoteAddr, err)
	}
	if resp == nil || resp.Node == nil {
		return Peer{}, "", errs.New(errs.ENotFound, "tailnet: whois returned empty node")
	}
	var login string
	if resp.UserProfile != nil {
		login = resp.UserProfile.LoginName
	}
	return peerFromNode(resp.Node), login, nil
}

// Dial connects to addr over the tailnet.
func (n *TSNetNode) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if _, err := n.localClient(); err != nil {
		return nil, err
	}
	return n.backend.Dial(ctx, network, addr)
}

// Listen opens a listener on the tailnet interface only.
func (n *TSNetNode) Listen(network, addr string) (net.Listener, error) {
	if _, err := n.localClient(); err != nil {
		return nil, err
	}
	return n.backend.Listen(network, addr)
}

// ListenTLS opens a TLS listener on the tailnet interface using tailnet certs.
func (n *TSNetNode) ListenTLS(network, addr string) (net.Listener, error) {
	if _, err := n.localClient(); err != nil {
		return nil, err
	}
	return n.backend.ListenTLS(network, addr)
}

// Close shuts down the tsnet server if Start was attempted or completed.
func (n *TSNetNode) Close() error {
	n.mu.Lock()
	if n.closed {
		n.mu.Unlock()
		return nil
	}
	n.closed = true
	shouldClose, backend := (n.started || n.upAttempted) && n.backend != nil, n.backend
	n.mu.Unlock()
	if !shouldClose {
		return nil
	}
	return backend.Close()
}

func (n *TSNetNode) localClient() (*local.Client, error) {
	n.mu.RLock()
	defer n.mu.RUnlock()
	if n.closed {
		return nil, errs.New(errs.EStopped, "tailnet: node is closed")
	}
	if !n.started || n.lc == nil {
		return nil, errs.New(errs.EUnavailable, "tailnet: node is not started")
	}
	return n.lc, nil
}

func peerFromSelf(st *ipnstate.Status, fallbackHost string) Peer {
	if st == nil {
		return Peer{Host: fallbackHost}
	}
	if st.Self != nil {
		p := peerFromStatus(st.Self)
		if len(p.Addrs) == 0 && len(st.TailscaleIPs) > 0 {
			p.Addrs = append([]netip.Addr(nil), st.TailscaleIPs...)
		}
		if p.Host == "" {
			p.Host = fallbackHost
		}
		return p
	}
	return Peer{Host: fallbackHost, Addrs: append([]netip.Addr(nil), st.TailscaleIPs...), Online: true}
}

func peerFromStatus(ps *ipnstate.PeerStatus) Peer {
	var tags []string
	if ps.Tags != nil {
		tags = ps.Tags.AsSlice()
	}
	host := ps.HostName
	if host == "" {
		host = strings.TrimSuffix(ps.DNSName, ".")
	}
	return Peer{
		NodeKey: ps.PublicKey.String(),
		Host:    host,
		Addrs:   append([]netip.Addr(nil), ps.TailscaleIPs...),
		Tags:    tags,
		Online:  ps.Online,
		OS:      ps.OS,
	}
}

func peerFromNode(n *tailcfg.Node) Peer {
	var addrs []netip.Addr
	for _, pfx := range n.Addresses {
		if pfx.Addr().IsValid() {
			addrs = append(addrs, pfx.Addr())
		}
	}
	var host, osName string
	if n.Hostinfo.Valid() {
		host, osName = n.Hostinfo.Hostname(), n.Hostinfo.OS()
	}
	if host == "" {
		host = strings.TrimSuffix(n.Name, ".")
	}
	online := n.Online == nil || *n.Online
	return Peer{
		NodeKey: n.Key.String(),
		Host:    host,
		Addrs:   addrs,
		Tags:    append([]string(nil), n.Tags...),
		Online:  online,
		OS:      osName,
	}
}

// loggedIn reports whether the tsnet state dir already holds a logged-in node, so an auth key file that the
// installer removed after login is not required again (spec 007 decision 5).
func loggedIn(dir string) bool {
	info, err := os.Stat(filepath.Join(dir, "tailscaled.state"))
	return err == nil && info.Size() > 0
}

// rejoinKeyFile is the sealed copy of the auth key a node logged in with (mode 0600, inside the private tailnet
// state dir, like the other secrets there). It is never printed or logged (LogRing redacts it).
const rejoinKeyFile = "rejoin.key"

// keptKey returns the kept rejoin key, or "" when there is none.
func keptKey(dir string) string {
	b, err := os.ReadFile(filepath.Join(dir, rejoinKeyFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// keepAuthKey stores key as <dir>/rejoin.key (atomic, 0600) so a dropped node can log in again by itself.
func keepAuthKey(dir, key string) error {
	if strings.TrimSpace(key) == "" {
		return nil
	}
	tmp, err := os.CreateTemp(dir, ".rejoin-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o600); err != nil && runtime.GOOS != "windows" {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.WriteString(key + "\n"); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(name, filepath.Join(dir, rejoinKeyFile))
}
