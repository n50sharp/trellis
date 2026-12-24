// Package lannet links the machines of a group over a plain private network, without Tailscale: each machine is proven
// by its own key in a TLS 1.3 handshake. Node is a tailnet.Node, so its callers speak plain http and NATS inside the
// link as they do inside the Tailscale tunnel.
//
// Implements docs/v1.5.0/ax20-tailscale-optional.md section D2 (card ax22).
package lannet

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"math/big"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fsx"
	"trellis.dev/core/internal/tailnet"
)

const (
	// LinkProto is the name a machine offers in its TLS hello. The main machine reads it and never confirms it.
	LinkProto = "kheira-link/1"

	keyPrefix      = "lan:"
	handshakeLimit = 5 * time.Second
	findLimit      = 2 * time.Second // one round of name lookup, or one round of trying addresses
)

var privateRanges = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8"), netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.168.0.0/16"), netip.MustParsePrefix("fc00::/7")}

var _ tailnet.Node = (*Node)(nil)

// errImpostor is tailnet.ErrImpostor as a plain error: go vet refuses %w on its pointer type.
var errImpostor error = tailnet.ErrImpostor

// Pin is what a machine knows about its main machine.
type Pin struct {
	NodeKey string // "lan:" + the public key in hex
	Host    string
	Addrs   []netip.Addr
}

// Config describes this machine. A main machine has Networks; any other machine has Pin and Port.
type Config struct {
	StateDir string
	Main     bool
	Name     string         // the computer's own name; MachineName is applied to it
	Networks []netip.Prefix // main machine: the 1 to 4 private ranges callers may come from
	Pin      func() Pin     // machine: read on every Dial and Peers, so a new address counts at the next try
	Port     string         // machine: the main machine's port on which Peers tries the addresses
}

// Node is this machine on a plain local network.
type Node struct {
	name     string
	key      string
	cert     tls.Certificate
	networks []netip.Prefix
	pin      func() Pin // nil on the main machine
	port     string
	limit    time.Duration
	lookup   func(ctx context.Context, name string) ([]netip.Addr, error)

	mu        sync.Mutex
	closed    bool
	listeners []net.Listener
	open      map[netip.AddrPort][]*conn // by the other side's address
}

// New checks cfg and loads the link key, making it on the first start.
func New(cfg Config) (*Node, error) {
	bad := func(msg string) (*Node, error) { return nil, errs.New(errs.E_BAD_REQUEST, "lannet: "+msg) }
	n := &Node{name: MachineName(cfg.Name), pin: cfg.Pin, port: cfg.Port, limit: handshakeLimit, open: map[netip.AddrPort][]*conn{},
		lookup: func(ctx context.Context, name string) ([]netip.Addr, error) {
			return net.DefaultResolver.LookupNetIP(ctx, "ip", name)
		}}
	switch {
	case strings.TrimSpace(cfg.StateDir) == "":
		return bad("the state folder is missing")
	case n.name == "":
		return bad("this machine's name is missing")
	case cfg.Main && cfg.Pin != nil:
		return bad("a main machine has no main machine of its own")
	case cfg.Main && (len(cfg.Networks) < 1 || len(cfg.Networks) > 4):
		return bad("a main machine needs one to four private network ranges")
	case !cfg.Main && (cfg.Pin == nil || cfg.Port == ""):
		return bad("a machine needs its main machine's key and port")
	case !cfg.Main && len(cfg.Networks) > 0:
		return bad("only the main machine has network ranges")
	}
	for _, p := range cfg.Networks {
		if !slices.ContainsFunc(privateRanges, func(r netip.Prefix) bool { return p.Bits() >= r.Bits() && r.Contains(p.Addr()) }) {
			return bad(fmt.Sprintf("%v is not a private network range (10.x, 172.16 to 172.31, 192.168.x or fc00::/7)", p))
		}
		n.networks = append(n.networks, p.Masked())
	}
	priv, err := loadKey(cfg.StateDir)
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("lannet: link key: %v", err))
	}
	n.key = nodeKey(priv.Public().(ed25519.PublicKey))
	// The certificate only carries the key and the name; nobody checks its dates, so a wrong clock does not matter.
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: n.name},
		NotBefore: time.Unix(0, 0), NotAfter: time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC)}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, priv.Public(), priv)
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, fmt.Sprintf("lannet: link certificate: %v", err))
	}
	n.cert = tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}
	return n, nil
}

// MachineName is the computer's own name as the network knows it: the part before the first dot, lower case, with a
// hyphen for anything that is not a letter, a digit or a hyphen.
func MachineName(host string) string {
	host, _, _ = strings.Cut(host, ".")
	name := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			return r
		}
		return '-'
	}, strings.ToLower(host))
	return name[:min(len(name), 63)] // the longest name DNS allows; a stranger's certificate may hold more
}

func nodeKey(pub ed25519.PublicKey) string { return keyPrefix + hex.EncodeToString(pub) }

// loadKey reads <state>/lan/link.key, or makes it once. A damaged file is an error and stays as it is: a new key would
// make this a new machine to its group.
func loadKey(stateDir string) (ed25519.PrivateKey, error) {
	path := filepath.Join(stateDir, "lan", "link.key")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		_, priv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		return priv, fsx.CreateExclusive(path, []byte(hex.EncodeToString(priv.Seed())+"\n"))
	}
	if err != nil {
		return nil, err
	}
	seed, err := hex.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, fmt.Errorf("%s is damaged", path)
	}
	return ed25519.NewKeyFromSeed(seed), nil
}

// Start has nothing to bring up: New loaded the key, and the network is the system's.
func (n *Node) Start(ctx context.Context) error { return ctx.Err() }

// Self is this machine with its current addresses: on the main machine those inside its networks, else the private ones.
func (n *Node) Self() tailnet.Peer {
	p := tailnet.Peer{NodeKey: n.key, Host: n.name, Tags: []string{tailnet.TagOverlord}, Online: true, OS: runtime.GOOS}
	nets := n.networks
	if n.pin != nil {
		p.Tags, nets = []string{tailnet.TagPending}, privateRanges
	}
	own := ownAddrs()
	for _, r := range nets {
		for _, a := range own {
			if r.Contains(a) && !slices.Contains(p.Addrs, a) {
				p.Addrs = append(p.Addrs, a)
			}
		}
	}
	return p
}

func inAny(ranges []netip.Prefix, a netip.Addr) bool {
	return slices.ContainsFunc(ranges, func(p netip.Prefix) bool { return p.Contains(a) })
}

// ownAddrs are the addresses of this machine now, loopback included, without IPv6 zones.
func ownAddrs() []netip.Addr {
	var out []netip.Addr
	ifs, _ := net.InterfaceAddrs()
	for _, i := range ifs {
		if ipn, ok := i.(*net.IPNet); ok {
			if a, ok := netip.AddrFromSlice(ipn.IP); ok {
				out = append(out, a.Unmap())
			}
		}
	}
	return out
}

// Peers on a machine is its main machine, read from the pin now. The addresses that answer with the pinned key come
// first. Online says only that it is worth a try: Dial decides, and tells a wrong key from no answer. A main machine
// looks for nobody.
func (n *Node) Peers(ctx context.Context) ([]tailnet.Peer, error) {
	if n.pin == nil {
		return nil, nil
	}
	pin := n.pin()
	if pin.NodeKey == "" {
		return nil, errs.New(errs.E_UNAVAILABLE, "lannet: this machine does not know its main machine yet")
	}
	var addrs []netip.Addr
	for _, a := range pin.Addrs {
		addrs = append(addrs, a.Unmap())
	}
	if name := MachineName(pin.Host); name != "" {
		for _, a := range n.resolve(ctx, name, name+".local") {
			if a.Is4() || inAny(privateRanges, a) { // no fe80:: and no public IPv6 between machines
				addrs = append(addrs, a)
			}
		}
	}
	seen := map[netip.Addr]bool{}
	addrs = slices.DeleteFunc(addrs, func(a netip.Addr) bool { was := seen[a]; seen[a] = true; return was })

	ctx, cancel := context.WithTimeout(ctx, findLimit)
	defer cancel()
	answers := make([]bool, len(addrs))
	var wg sync.WaitGroup
	for i, a := range addrs {
		wg.Go(func() {
			if c, err := n.dial(ctx, "tcp", net.JoinHostPort(a.String(), n.port), pin.NodeKey); err == nil {
				answers[i] = true
				_ = c.Close()
			}
		})
	}
	wg.Wait()
	var first, rest []netip.Addr
	for i, a := range addrs {
		if answers[i] {
			first = append(first, a)
		} else {
			rest = append(rest, a)
		}
	}
	if len(first) > 0 && !slices.ContainsFunc(first, netip.Addr.Is4) {
		// Peer.Addr takes the first IPv4, also one that is silent; only IPv6 answered, so leave those out
		rest = slices.DeleteFunc(rest, netip.Addr.Is4)
	}
	return []tailnet.Peer{{NodeKey: pin.NodeKey, Host: pin.Host, Addrs: append(first, rest...), Tags: []string{tailnet.TagOverlord}, Online: true}}, nil
}

// resolve asks the system's name lookup for all names at once and gives the answers in the order of names.
func (n *Node) resolve(ctx context.Context, names ...string) []netip.Addr {
	ctx, cancel := context.WithTimeout(ctx, findLimit)
	defer cancel()
	found := make([][]netip.Addr, len(names))
	var wg sync.WaitGroup
	for i, name := range names {
		wg.Go(func() { found[i], _ = n.lookup(ctx, name) })
	}
	wg.Wait()
	var out []netip.Addr
	for _, a := range slices.Concat(found...) {
		out = append(out, a.Unmap().WithZone(""))
	}
	return out
}

// LocalName is <name>.local when this machine's own name lookup turns that into one of its own addresses. Else it is
// empty: nobody announces the name, so no other device would find it.
func (n *Node) LocalName(ctx context.Context) string {
	name, own := n.name+".local", ownAddrs()
	for _, a := range n.resolve(ctx, name) {
		if !a.IsLoopback() && slices.Contains(own, a) {
			return name
		}
	}
	return ""
}

// Dial links to the main machine and returns the open TLS connection. Any key but the pinned one is refused with an
// error that wraps tailnet.ErrImpostor. A server that hangs up before it shows a key is an ordinary error.
func (n *Node) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if n.pin == nil {
		return nil, errs.New(errs.E_FORBIDDEN, "lannet: the main machine calls no other machine")
	}
	return n.dial(ctx, network, addr, n.pin().NodeKey)
}

func (n *Node) dial(ctx context.Context, network, addr, want string) (net.Conn, error) {
	var d net.Dialer
	raw, err := d.DialContext(ctx, network, addr)
	if err != nil {
		return nil, err
	}
	c := &conn{Conn: raw, node: n, from: addrPort(raw.RemoteAddr().String())}
	tc := tls.Client(c, &tls.Config{
		MinVersion: tls.VersionTLS13, NextProtos: []string{LinkProto}, Certificates: []tls.Certificate{n.cert},
		InsecureSkipVerify: true, // no authority is involved: VerifyConnection accepts the one pinned key
		VerifyConnection: func(cs tls.ConnectionState) error {
			p, ok := certPeer(cs)
			if !ok || p.NodeKey != want {
				return fmt.Errorf("lannet: the machine at %s does not have the main machine's key: %w", addr, errImpostor)
			}
			p.Addrs, p.Tags = []netip.Addr{c.from.Addr()}, []string{tailnet.TagOverlord}
			c.peer = &p
			return nil
		},
	})
	hctx, cancel := context.WithTimeout(ctx, n.limit)
	defer cancel()
	if err := tc.HandshakeContext(hctx); err != nil {
		_ = c.Close()
		return nil, err
	}
	if !n.add(c) {
		_ = c.Close()
		return nil, net.ErrClosed
	}
	return tc, nil
}

// certPeer reads the key and the name from the certificate of the other side. The name is only for display.
func certPeer(cs tls.ConnectionState) (tailnet.Peer, bool) {
	if len(cs.PeerCertificates) == 0 {
		return tailnet.Peer{}, false
	}
	leaf := cs.PeerCertificates[0]
	pub, ok := leaf.PublicKey.(ed25519.PublicKey)
	if !ok {
		return tailnet.Peer{}, false
	}
	return tailnet.Peer{NodeKey: nodeKey(pub), Host: MachineName(leaf.Subject.CommonName), Online: true}, true
}

// conn is one open connection. Its Close takes the note away.
type conn struct {
	net.Conn
	node *Node
	from netip.AddrPort

	// Guarded by node.mu once the connection is in node.open.
	peer  *tailnet.Peer   // the key the other side showed; nil = none
	shake context.Context // a caller's handshake: done when it has ended; nil = proven already
}

func (c *conn) Close() error {
	c.node.forget(c)
	return c.Conn.Close()
}

// addrPort reads "host:port"; anything else gives the zero value, at which nothing is ever noted.
func addrPort(s string) netip.AddrPort {
	ap, _ := netip.ParseAddrPort(s)
	return netip.AddrPortFrom(ap.Addr().Unmap(), ap.Port())
}

func (n *Node) add(c *conn) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if !n.closed {
		n.open[c.from] = append(n.open[c.from], c)
	}
	return !n.closed
}

func (n *Node) forget(c *conn) {
	n.mu.Lock()
	defer n.mu.Unlock()
	left := slices.DeleteFunc(n.open[c.from], func(o *conn) bool { return o == c })
	if len(left) == 0 {
		delete(n.open, c.from)
		return
	}
	n.open[c.from] = left
}

// WhoIs says which machine proved its key on the open connection from remoteAddr. One address can hold two
// connections, to two of our ports; then both must have the same key noted, else the answer is nobody. crypto/tls shows
// us the certificate before it checks the caller's signature, so a key does not count while its handshake runs. Ask
// only for a connection that has finished its handshake, as http.Server and LinkListen do: a failed one keeps its note
// until its owner closes it, but it never carries a request, and it cannot lend its key to another connection.
func (n *Node) WhoIs(_ context.Context, remoteAddr string) (tailnet.Peer, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	var who *tailnet.Peer
	for _, c := range n.open[addrPort(remoteAddr)] {
		if c.peer == nil || c.shake != nil && c.shake.Err() == nil || who != nil && who.NodeKey != c.peer.NodeKey {
			who = nil
			break
		}
		who = c.peer
	}
	if who == nil {
		return tailnet.Peer{}, errs.New(errs.E_NOT_FOUND, "lannet: no machine has proven its key on the connection from "+remoteAddr)
	}
	return who.Clone(), nil
}

// Listen opens a port on the main machine. A caller from outside its networks is closed at once, unless it comes from
// this machine itself. That gives a connection, never a right.
func (n *Node) Listen(network, addr string) (net.Listener, error) {
	if n.pin != nil {
		return nil, errs.New(errs.E_FORBIDDEN, "lannet: only the main machine opens a port")
	}
	ln, err := net.Listen(network, addr)
	if err != nil {
		return nil, err
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.closed {
		_ = ln.Close()
		return nil, net.ErrClosed
	}
	n.listeners = append(n.listeners, ln)
	return &listener{Listener: ln, node: n}, nil
}

type listener struct {
	net.Listener
	node *Node
}

func (l *listener) Accept() (net.Conn, error) {
	for {
		raw, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		c := &conn{Conn: raw, node: l.node, from: addrPort(raw.RemoteAddr().String())}
		if l.node.allowed(c.from.Addr().WithZone("")) && l.node.add(c) {
			return c, nil
		}
		_ = raw.Close()
	}
}

func (n *Node) allowed(a netip.Addr) bool {
	return a.IsLoopback() || inAny(n.networks, a) || slices.Contains(ownAddrs(), a)
}

// ServerTLS is the TLS of a port that machines and browsers share; its connections must come from Listen. A hello that
// offers LinkProto gets the link certificate and must show its own. Every other hello gets page and is never asked for
// a certificate, so no browser shows a certificate chooser.
func (n *Node) ServerTLS(page func(*tls.ClientHelloInfo) (*tls.Certificate, error)) *tls.Config {
	return &tls.Config{MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}, GetCertificate: page,
		GetConfigForClient: func(h *tls.ClientHelloInfo) (*tls.Config, error) {
			if !slices.Contains(h.SupportedProtos, LinkProto) {
				return nil, nil
			}
			return n.linkTLS(h)
		}}
}

// linkTLS notes the caller's key on its connection. It has no NextProtos on purpose: http.Server closes a connection
// that agreed on a name it does not know. No session tickets: every connection proves its key.
func (n *Node) linkTLS(h *tls.ClientHelloInfo) (*tls.Config, error) {
	// h.Conn may be wrapped (the front door does), so our own connection is found by its two addresses.
	n.mu.Lock()
	var c *conn
	for _, o := range n.open[addrPort(h.Conn.RemoteAddr().String())] {
		if o.LocalAddr().String() == h.Conn.LocalAddr().String() {
			c = o
		}
	}
	n.mu.Unlock()
	if c == nil {
		return nil, errs.New(errs.E_INTERNAL, "lannet: this connection does not come from Listen")
	}
	return &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{n.cert}, ClientAuth: tls.RequireAnyClientCert, SessionTicketsDisabled: true,
		VerifyConnection: func(cs tls.ConnectionState) error {
			p, ok := certPeer(cs)
			if !ok {
				return errs.New(errs.E_BAD_SIGNATURE, "lannet: the caller's certificate has no link key")
			}
			p.Addrs, p.Tags = []netip.Addr{c.from.Addr()}, []string{tailnet.TagPending}
			n.mu.Lock()
			defer n.mu.Unlock()
			c.peer, c.shake = &p, h.Context()
			return nil
		}}, nil
}

// LinkListener hands on only machines that have proven their key.
type LinkListener struct {
	net.Listener
	ready   chan net.Conn
	ctx     context.Context
	stop    context.CancelFunc
	refused atomic.Uint64
}

// LinkListen puts the link in front of ln, which must come from Listen. It is for a port that only machines use (NATS):
// it finishes the handshake itself, within 5 seconds, and closes and counts everybody else.
func (n *Node) LinkListen(ln net.Listener) *LinkListener {
	l := &LinkListener{Listener: ln, ready: make(chan net.Conn)}
	l.ctx, l.stop = context.WithCancel(context.Background())
	go l.run(n.ServerTLS(nil), n.limit) // no page certificate: a hello without LinkProto fails
	return l
}

func (l *LinkListener) run(cfg *tls.Config, limit time.Duration) {
	defer l.stop()
	for {
		c, err := l.Listener.Accept()
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil { // too many open files, for example: the port must live on
			select {
			case <-l.ctx.Done():
				return
			case <-time.After(100 * time.Millisecond):
			}
			continue
		}
		go l.admit(c, cfg, limit)
	}
}

func (l *LinkListener) admit(c net.Conn, cfg *tls.Config, limit time.Duration) {
	ctx, cancel := context.WithTimeout(l.ctx, limit)
	defer cancel()
	tc := tls.Server(c, cfg)
	if err := tc.HandshakeContext(ctx); err != nil {
		_ = c.Close()
		if l.ctx.Err() == nil {
			l.refused.Add(1)
		}
		return
	}
	select {
	case l.ready <- tc:
	case <-l.ctx.Done():
		_ = c.Close()
	}
}

// Accept gives the next machine; its key is noted, so WhoIs knows it.
func (l *LinkListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ready:
		return c, nil
	case <-l.ctx.Done():
		return nil, net.ErrClosed
	}
}

// Close ends the listener and the handshakes under way.
func (l *LinkListener) Close() error {
	l.stop()
	return l.Listener.Close()
}

// Refused counts the callers closed for want of a key.
func (l *LinkListener) Refused() uint64 { return l.refused.Load() }

// Close ends every listener and every open connection of this node.
func (n *Node) Close() error {
	n.mu.Lock()
	n.closed = true
	lns, conns := n.listeners, slices.Concat(slices.Collect(maps.Values(n.open))...)
	n.listeners = nil
	n.mu.Unlock()
	for _, ln := range lns {
		_ = ln.Close()
	}
	for _, c := range conns {
		_ = c.Close()
	}
	return nil
}
