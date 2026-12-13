package tailnet

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
)

var _ Node = (*FakeNode)(nil)

type loopbackEdge struct {
	client string
	server string
}

// FakeNet is an in-memory tailnet connecting multiple FakeNode instances for
// offline unit and integration tests in tailnet and downstream core packages.
type FakeNet struct {
	mu            sync.Mutex
	cond          *sync.Cond
	nextID        int
	nodes         map[string]*FakeNode
	loopbackPeers map[loopbackEdge][]*FakeNode
}

// NewFakeNet constructs an empty in-memory tailnet.
func NewFakeNet() *FakeNet {
	fn := &FakeNet{nodes: make(map[string]*FakeNode), loopbackPeers: make(map[loopbackEdge][]*FakeNode)}
	fn.cond = sync.NewCond(&fn.mu)
	return fn
}

// AddNode registers a new FakeNode on the FakeNet, assigning defaults to empty fields.
func (fn *FakeNet) AddNode(p Peer) *FakeNode {
	fn.mu.Lock()
	defer fn.mu.Unlock()
	fn.nextID++
	id := fn.nextID
	cp := p.Clone()
	if cp.NodeKey == "" {
		cp.NodeKey = fmt.Sprintf("nodekey:fake-%d", id)
	}
	if cp.Host == "" {
		cp.Host = fmt.Sprintf("fake-%d", id)
	}
	if len(cp.Addrs) == 0 {
		cp.Addrs = []netip.Addr{netip.AddrFrom4([4]byte{100, 64, byte((id >> 8) & 0xff), byte(id & 0xff)})}
	}
	if cp.OS == "" {
		cp.OS = "linux"
	}
	n := &FakeNode{net: fn, peer: cp, listeners: make(map[int]*fakeListener)}
	fn.nodes[cp.NodeKey] = n
	return n
}

// RemoveNode unregisters a node by NodeKey and closes its listeners.
func (fn *FakeNet) RemoveNode(nodeKey string) {
	fn.mu.Lock()
	n := fn.nodes[nodeKey]
	delete(fn.nodes, nodeKey)
	fn.mu.Unlock()
	if n != nil {
		_ = n.Close()
	}
}

func (fn *FakeNet) findByAddrOrHostLocked(host string) (*FakeNode, netip.Addr, bool) {
	if ip, err := netip.ParseAddr(host); err == nil {
		for _, n := range fn.nodes {
			if n.hasAddrLocked(ip) {
				return n, ip, true
			}
		}
		return nil, netip.Addr{}, false
	}
	for _, n := range fn.nodes {
		if n.peer.Host == host {
			a, _ := n.peer.Addr()
			return n, a, true
		}
	}
	return nil, netip.Addr{}, false
}

func (fn *FakeNet) recordLoopbackDialer(clientAddr, serverAddr string, dialer *FakeNode) {
	fn.mu.Lock()
	edge := loopbackEdge{client: clientAddr, server: serverAddr}
	fn.loopbackPeers[edge] = append(fn.loopbackPeers[edge], dialer)
	fn.cond.Broadcast()
	fn.mu.Unlock()
}

func (fn *FakeNet) lookupLoopbackDialer(clientAddr, serverAddr string, wait time.Duration) *FakeNode {
	deadline := time.Now().Add(wait)
	edge := loopbackEdge{client: clientAddr, server: serverAddr}
	fn.mu.Lock()
	defer fn.mu.Unlock()
	for {
		if q := fn.loopbackPeers[edge]; len(q) > 0 {
			dialer := q[0]
			if len(q) == 1 {
				delete(fn.loopbackPeers, edge)
			} else {
				fn.loopbackPeers[edge] = q[1:]
			}
			return dialer
		}
		if time.Now().After(deadline) {
			return nil
		}
		go func() {
			time.Sleep(2 * time.Millisecond)
			fn.mu.Lock()
			fn.cond.Broadcast()
			fn.mu.Unlock()
		}()
		fn.cond.Wait()
	}
}

func (fn *FakeNet) pruneLoopbackListenerLocked(serverAddr string) {
	for edge := range fn.loopbackPeers {
		if edge.server == serverAddr {
			delete(fn.loopbackPeers, edge)
		}
	}
}

// FakeNode is an in-memory Node attached to a FakeNet.
type FakeNode struct {
	net       *FakeNet
	peer      Peer
	closed    bool
	peersErr  error
	whoIsErr  error
	dialErr   error
	listeners map[int]*fakeListener
	certDNS   string
	cert      *tls.Certificate
}

func (n *FakeNode) checkReadyLocked() error {
	if n.closed {
		return errs.New(errs.E_STOPPED, "tailnet: fake node is closed")
	}
	if !n.peer.Online {
		return errs.New(errs.E_UNAVAILABLE, "tailnet: fake node is offline")
	}
	return nil
}

// Start marks the fake node online.
func (n *FakeNode) Start(_ context.Context) error {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	if n.closed {
		return errs.New(errs.E_STOPPED, "tailnet: fake node is closed")
	}
	n.peer.Online = true
	return nil
}

// Self returns a snapshot of this node's Peer state.
func (n *FakeNode) Self() Peer { n.net.mu.Lock(); defer n.net.mu.Unlock(); return n.peer.Clone() }

// SetOnline toggles whether this node is online on the FakeNet.
func (n *FakeNode) SetOnline(online bool) {
	n.net.mu.Lock()
	n.peer.Online = online
	n.net.mu.Unlock()
}

// SetTags replaces this node's ACL tags.
func (n *FakeNode) SetTags(tags ...string) {
	n.net.mu.Lock()
	n.peer.Tags = append([]string(nil), tags...)
	n.net.mu.Unlock()
}

// SetAddrs replaces this node's tailnet IP addresses.
func (n *FakeNode) SetAddrs(addrs ...netip.Addr) {
	n.net.mu.Lock()
	n.peer.Addrs = append([]netip.Addr(nil), addrs...)
	n.net.mu.Unlock()
}

// SetPeersErr injects an error returned by subsequent Peers calls.
func (n *FakeNode) SetPeersErr(err error) { n.net.mu.Lock(); n.peersErr = err; n.net.mu.Unlock() }

// SetWhoIsErr injects an error returned by subsequent WhoIs calls.
func (n *FakeNode) SetWhoIsErr(err error) { n.net.mu.Lock(); n.whoIsErr = err; n.net.mu.Unlock() }

// SetDialErr injects an error returned by subsequent Dial calls.
func (n *FakeNode) SetDialErr(err error) { n.net.mu.Lock(); n.dialErr = err; n.net.mu.Unlock() }

// Peers returns all other nodes registered on the FakeNet.
func (n *FakeNode) Peers(ctx context.Context) ([]Peer, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	if err := n.checkReadyLocked(); err != nil {
		return nil, err
	}
	if n.peersErr != nil {
		return nil, n.peersErr
	}
	peers := make([]Peer, 0, len(n.net.nodes))
	for _, other := range n.net.nodes {
		if other != n {
			peers = append(peers, other.peer.Clone())
		}
	}
	sort.Slice(peers, func(i, j int) bool { return peers[i].NodeKey < peers[j].NodeKey })
	return peers, nil
}

// WhoIs maps remoteAddr (IP or IP:port) back to the dialing FakeNode's Peer.
func (n *FakeNode) WhoIs(ctx context.Context, remoteAddr string) (Peer, error) {
	if err := ctx.Err(); err != nil {
		return Peer{}, err
	}
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	if err := n.checkReadyLocked(); err != nil {
		return Peer{}, err
	}
	if n.whoIsErr != nil {
		return Peer{}, n.whoIsErr
	}
	host := strings.TrimSpace(remoteAddr)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	if peerNode, _, ok := n.net.findByAddrOrHostLocked(host); ok {
		return peerNode.peer.Clone(), nil
	}
	for edge, q := range n.net.loopbackPeers {
		if edge.client == remoteAddr && len(q) > 0 {
			return q[0].peer.Clone(), nil
		}
	}
	return Peer{}, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("tailnet: whois unknown addr %q", remoteAddr))
}

// Listen opens a virtual tailnet listener backed by an ephemeral loopback TCP socket.
func (n *FakeNode) Listen(network, addr string) (net.Listener, error) {
	host, port, err := parseFakeTCPAddr(network, addr, true)
	if err != nil {
		return nil, err
	}
	n.net.mu.Lock()
	if err := n.checkReadyLocked(); err != nil {
		n.net.mu.Unlock()
		return nil, err
	}
	listenIP, ok := n.peer.Addr()
	if !ok {
		n.net.mu.Unlock()
		return nil, errs.New(errs.E_INTERNAL, "tailnet: fake node has no address")
	}
	if host != "" && host != "0.0.0.0" && host != "::" {
		ip, err := netip.ParseAddr(host)
		if err != nil || !n.hasAddrLocked(ip) {
			n.net.mu.Unlock()
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("tailnet: listen host %q does not belong to node", host))
		}
		listenIP = ip
	}
	if port != 0 && n.listeners[port] != nil {
		n.net.mu.Unlock()
		return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("tailnet: port %d already listening", port))
	}
	n.net.mu.Unlock()

	raw, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	if port == 0 {
		port = raw.Addr().(*net.TCPAddr).Port
	}
	fl := &fakeListener{node: n, raw: raw, loopbackAddr: raw.Addr().String(), virtualAddr: &net.TCPAddr{IP: listenIP.AsSlice(), Port: port}, port: port}

	n.net.mu.Lock()
	if n.closed || n.listeners[port] != nil {
		closed := n.closed
		n.net.mu.Unlock()
		_ = raw.Close()
		if closed {
			return nil, errs.New(errs.E_STOPPED, "tailnet: fake node is closed")
		}
		return nil, errs.New(errs.E_CONFLICT, fmt.Sprintf("tailnet: port %d already listening", port))
	}
	n.listeners[port] = fl
	n.net.mu.Unlock()
	return fl, nil
}

// Dial connects to target addr (tailnet IP:port or host:port) on the FakeNet.
func (n *FakeNode) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	host, port, err := parseFakeTCPAddr(network, addr, false)
	if err != nil {
		return nil, err
	}
	n.net.mu.Lock()
	if err := n.checkReadyLocked(); err != nil {
		n.net.mu.Unlock()
		return nil, err
	}
	if n.dialErr != nil {
		err := n.dialErr
		n.net.mu.Unlock()
		return nil, err
	}
	callerIP, _ := n.peer.Addr()
	target, targetIP, ok := n.net.findByAddrOrHostLocked(host)
	if !ok {
		n.net.mu.Unlock()
		return nil, errs.New(errs.E_NOT_FOUND, fmt.Sprintf("tailnet: peer %q not found", host))
	}
	if target.closed || !target.peer.Online {
		n.net.mu.Unlock()
		return nil, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("tailnet: peer %q is offline", host))
	}
	fl := target.listeners[port]
	if fl == nil {
		n.net.mu.Unlock()
		return nil, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("tailnet: peer %q not listening on port %d", host, port))
	}
	loopbackAddr := fl.loopbackAddr
	n.net.mu.Unlock()

	rawConn, err := (&net.Dialer{}).DialContext(ctx, "tcp", loopbackAddr)
	if err != nil {
		return nil, err
	}
	n.net.recordLoopbackDialer(rawConn.LocalAddr().String(), loopbackAddr, n)
	clientPort := rawConn.LocalAddr().(*net.TCPAddr).Port
	return &fakeConn{
		Conn:       rawConn,
		localAddr:  &net.TCPAddr{IP: callerIP.AsSlice(), Port: clientPort},
		remoteAddr: &net.TCPAddr{IP: targetIP.AsSlice(), Port: port},
	}, nil
}

// Close closes all active listeners on the FakeNode and marks it offline.
func (n *FakeNode) Close() error {
	n.net.mu.Lock()
	if n.closed {
		n.net.mu.Unlock()
		return nil
	}
	n.closed, n.peer.Online = true, false
	lns := make([]*fakeListener, 0, len(n.listeners))
	for _, fl := range n.listeners {
		lns = append(lns, fl)
		n.net.pruneLoopbackListenerLocked(fl.loopbackAddr)
	}
	n.listeners = nil
	n.net.mu.Unlock()

	var firstErr error
	for _, fl := range lns {
		if err := fl.raw.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (n *FakeNode) hasAddrLocked(ip netip.Addr) bool {
	for _, a := range n.peer.Addrs {
		if a == ip {
			return true
		}
	}
	return false
}

func parseFakeTCPAddr(network, addr string, allowZeroPort bool) (string, int, error) {
	switch network {
	case "", "tcp", "tcp4", "tcp6":
	default:
		return "", 0, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("tailnet: unsupported network %q", network))
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return "", 0, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("tailnet: invalid addr %q: %v", addr, err))
	}
	port, err := strconv.Atoi(portStr)
	minPort := 1
	if allowZeroPort {
		minPort = 0
	}
	if err != nil || port < minPort || port > 65535 {
		return "", 0, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("tailnet: invalid port %q", portStr))
	}
	return host, port, nil
}

type fakeListener struct {
	node         *FakeNode
	raw          net.Listener
	loopbackAddr string
	virtualAddr  *net.TCPAddr
	port         int
}

func (l *fakeListener) Accept() (net.Conn, error) {
	rawConn, err := l.raw.Accept()
	if err != nil {
		return nil, err
	}
	dialer := l.node.net.lookupLoopbackDialer(rawConn.RemoteAddr().String(), l.loopbackAddr, 100*time.Millisecond)
	if dialer == nil {
		return rawConn, nil
	}
	l.node.net.mu.Lock()
	dialerIP, _ := dialer.peer.Addr()
	l.node.net.mu.Unlock()
	clientPort := rawConn.RemoteAddr().(*net.TCPAddr).Port
	return &fakeConn{Conn: rawConn, localAddr: l.virtualAddr, remoteAddr: &net.TCPAddr{IP: dialerIP.AsSlice(), Port: clientPort}}, nil
}

func (l *fakeListener) Close() error {
	l.node.net.mu.Lock()
	if l.node.listeners != nil && l.node.listeners[l.port] == l {
		delete(l.node.listeners, l.port)
	}
	l.node.net.pruneLoopbackListenerLocked(l.loopbackAddr)
	l.node.net.mu.Unlock()
	return l.raw.Close()
}

func (l *fakeListener) Addr() net.Addr { return l.virtualAddr }

type fakeConn struct {
	net.Conn
	localAddr, remoteAddr net.Addr
}

func (c *fakeConn) LocalAddr() net.Addr  { return c.localAddr }
func (c *fakeConn) RemoteAddr() net.Addr { return c.remoteAddr }
