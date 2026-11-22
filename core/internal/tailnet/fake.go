package tailnet

import (
	"context"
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

// FakeNet is an in-memory tailnet connecting multiple FakeNode instances for
// offline unit and integration tests in tailnet and downstream core packages.
type FakeNet struct {
	mu            sync.Mutex
	cond          *sync.Cond
	nextID        int
	nodes         map[string]*FakeNode // keyed by NodeKey
	loopbackPeers map[string]*FakeNode // real loopback client addr -> dialing FakeNode
}

// NewFakeNet constructs an empty in-memory tailnet.
func NewFakeNet() *FakeNet {
	fn := &FakeNet{
		nodes:         make(map[string]*FakeNode),
		loopbackPeers: make(map[string]*FakeNode),
	}
	fn.cond = sync.NewCond(&fn.mu)
	return fn
}

// AddNode registers a new FakeNode on the FakeNet. Missing NodeKey, Host,
// Addrs, and OS fields are assigned deterministic defaults.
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
		hi := byte((id >> 8) & 0xff)
		lo := byte(id & 0xff)
		cp.Addrs = []netip.Addr{netip.AddrFrom4([4]byte{100, 64, hi, lo})}
	}
	if cp.OS == "" {
		cp.OS = "linux"
	}

	n := &FakeNode{
		net:       fn,
		peer:      cp,
		listeners: make(map[int]*fakeListener),
	}
	fn.nodes[cp.NodeKey] = n
	return n
}

// RemoveNode unregisters a node by NodeKey.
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
			for _, a := range n.peer.Addrs {
				if a == ip {
					return n, a, true
				}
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

func (fn *FakeNet) recordLoopbackDialer(loopbackAddr string, dialer *FakeNode) {
	fn.mu.Lock()
	fn.loopbackPeers[loopbackAddr] = dialer
	fn.cond.Broadcast()
	fn.mu.Unlock()
}

func (fn *FakeNet) lookupLoopbackDialer(loopbackAddr string, wait time.Duration) *FakeNode {
	deadline := time.Now().Add(wait)
	fn.mu.Lock()
	defer fn.mu.Unlock()
	for {
		if n, ok := fn.loopbackPeers[loopbackAddr]; ok {
			return n
		}
		if time.Now().After(deadline) {
			return nil
		}
		// Wake promptly on recordLoopbackDialer or retry on a short timer.
		go func() {
			time.Sleep(2 * time.Millisecond)
			fn.mu.Lock()
			fn.cond.Broadcast()
			fn.mu.Unlock()
		}()
		fn.cond.Wait()
	}
}

// FakeNode is an in-memory Node attached to a FakeNet.
type FakeNode struct {
	net *FakeNet

	peer      Peer // protected by net.mu
	closed    bool // protected by net.mu
	peersErr  error
	whoIsErr  error
	dialErr   error
	listeners map[int]*fakeListener
}

// Start marks the fake node online.
func (n *FakeNode) Start(_ context.Context) error {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	if n.closed {
		return errs.New(errs.EStopped, "tailnet: fake node is closed")
	}
	n.peer.Online = true
	return nil
}

// Self returns a snapshot of this node's Peer state.
func (n *FakeNode) Self() Peer {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	return n.peer.Clone()
}

// SetOnline toggles whether this node is online on the FakeNet.
func (n *FakeNode) SetOnline(online bool) {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	n.peer.Online = online
}

// SetTags replaces this node's ACL tags.
func (n *FakeNode) SetTags(tags ...string) {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	n.peer.Tags = append([]string(nil), tags...)
}

// SetAddrs replaces this node's tailnet IP addresses.
func (n *FakeNode) SetAddrs(addrs ...netip.Addr) {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	n.peer.Addrs = append([]netip.Addr(nil), addrs...)
}

// SetPeersErr configures an error to be returned by subsequent Peers calls.
func (n *FakeNode) SetPeersErr(err error) {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	n.peersErr = err
}

// SetWhoIsErr configures an error to be returned by subsequent WhoIs calls.
func (n *FakeNode) SetWhoIsErr(err error) {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	n.whoIsErr = err
}

// SetDialErr configures an error to be returned by subsequent Dial calls.
func (n *FakeNode) SetDialErr(err error) {
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	n.dialErr = err
}

// Peers returns all other nodes registered on the FakeNet.
func (n *FakeNode) Peers(ctx context.Context) ([]Peer, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	if n.closed {
		return nil, errs.New(errs.EStopped, "tailnet: fake node is closed")
	}
	if !n.peer.Online {
		return nil, errs.New(errs.EUnavailable, "tailnet: fake node is offline")
	}
	if n.peersErr != nil {
		return nil, n.peersErr
	}
	peers := make([]Peer, 0, len(n.net.nodes))
	for _, other := range n.net.nodes {
		if other == n {
			continue
		}
		peers = append(peers, other.peer.Clone())
	}
	sort.Slice(peers, func(i, j int) bool {
		return peers[i].NodeKey < peers[j].NodeKey
	})
	return peers, nil
}

// WhoIs maps remoteAddr (IP or IP:port) back to the dialing FakeNode's Peer.
func (n *FakeNode) WhoIs(ctx context.Context, remoteAddr string) (Peer, error) {
	if err := ctx.Err(); err != nil {
		return Peer{}, err
	}
	n.net.mu.Lock()
	defer n.net.mu.Unlock()
	if n.closed {
		return Peer{}, errs.New(errs.EStopped, "tailnet: fake node is closed")
	}
	if !n.peer.Online {
		return Peer{}, errs.New(errs.EUnavailable, "tailnet: fake node is offline")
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
	if peerNode, ok := n.net.loopbackPeers[remoteAddr]; ok {
		return peerNode.peer.Clone(), nil
	}
	return Peer{}, errs.New(errs.ENotFound, fmt.Sprintf("tailnet: whois unknown addr %q", remoteAddr))
}

// Listen opens a virtual tailnet listener backed by an ephemeral loopback TCP socket.
func (n *FakeNode) Listen(network, addr string) (net.Listener, error) {
	if network == "" {
		network = "tcp"
	}
	switch network {
	case "tcp", "tcp4", "tcp6":
	default:
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("tailnet: unsupported network %q", network))
	}

	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("tailnet: invalid listen addr %q: %v", addr, err))
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 0 || port > 65535 {
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("tailnet: invalid listen port %q", portStr))
	}

	n.net.mu.Lock()
	if n.closed {
		n.net.mu.Unlock()
		return nil, errs.New(errs.EStopped, "tailnet: fake node is closed")
	}
	if !n.peer.Online {
		n.net.mu.Unlock()
		return nil, errs.New(errs.EUnavailable, "tailnet: fake node is offline")
	}
	listenIP, ok := n.peer.Addr()
	if !ok {
		n.net.mu.Unlock()
		return nil, errs.New(errs.EInternal, "tailnet: fake node has no address")
	}
	if host != "" && host != "0.0.0.0" && host != "::" {
		ip, err := netip.ParseAddr(host)
		if err != nil || !n.hasAddrLocked(ip) {
			n.net.mu.Unlock()
			return nil, errs.New(errs.EBadRequest, fmt.Sprintf("tailnet: listen host %q does not belong to node", host))
		}
		listenIP = ip
	}
	if port != 0 {
		if _, exists := n.listeners[port]; exists {
			n.net.mu.Unlock()
			return nil, errs.New(errs.EConflict, fmt.Sprintf("tailnet: port %d already listening", port))
		}
	}
	n.net.mu.Unlock()

	raw, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	if port == 0 {
		port = raw.Addr().(*net.TCPAddr).Port
	}

	fl := &fakeListener{
		node:         n,
		raw:          raw,
		loopbackAddr: raw.Addr().String(),
		virtualAddr:  &net.TCPAddr{IP: listenIP.AsSlice(), Port: port},
		port:         port,
	}

	n.net.mu.Lock()
	if n.closed {
		n.net.mu.Unlock()
		_ = raw.Close()
		return nil, errs.New(errs.EStopped, "tailnet: fake node is closed")
	}
	if _, exists := n.listeners[port]; exists {
		n.net.mu.Unlock()
		_ = raw.Close()
		return nil, errs.New(errs.EConflict, fmt.Sprintf("tailnet: port %d already listening", port))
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
	if network == "" {
		network = "tcp"
	}
	switch network {
	case "tcp", "tcp4", "tcp6":
	default:
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("tailnet: unsupported network %q", network))
	}

	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("tailnet: invalid dial addr %q: %v", addr, err))
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("tailnet: invalid dial port %q", portStr))
	}

	n.net.mu.Lock()
	if n.closed {
		n.net.mu.Unlock()
		return nil, errs.New(errs.EStopped, "tailnet: fake node is closed")
	}
	if !n.peer.Online {
		n.net.mu.Unlock()
		return nil, errs.New(errs.EUnavailable, "tailnet: fake node is offline")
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
		return nil, errs.New(errs.ENotFound, fmt.Sprintf("tailnet: peer %q not found", host))
	}
	if target.closed || !target.peer.Online {
		n.net.mu.Unlock()
		return nil, errs.New(errs.EUnavailable, fmt.Sprintf("tailnet: peer %q is offline", host))
	}
	fl := target.listeners[port]
	if fl == nil {
		n.net.mu.Unlock()
		return nil, errs.New(errs.EUnavailable, fmt.Sprintf("tailnet: peer %q not listening on port %d", host, port))
	}
	loopbackAddr := fl.loopbackAddr
	if !targetIP.IsValid() {
		targetIP, _ = target.peer.Addr()
	}
	n.net.mu.Unlock()

	rawConn, err := (&net.Dialer{}).DialContext(ctx, "tcp", loopbackAddr)
	if err != nil {
		return nil, err
	}
	n.net.recordLoopbackDialer(rawConn.LocalAddr().String(), n)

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
	n.closed = true
	n.peer.Online = false
	lns := make([]*fakeListener, 0, len(n.listeners))
	for _, fl := range n.listeners {
		lns = append(lns, fl)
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
	dialer := l.node.net.lookupLoopbackDialer(rawConn.RemoteAddr().String(), 100*time.Millisecond)
	if dialer == nil {
		return rawConn, nil
	}
	l.node.net.mu.Lock()
	dialerIP, _ := dialer.peer.Addr()
	l.node.net.mu.Unlock()
	clientPort := rawConn.RemoteAddr().(*net.TCPAddr).Port
	return &fakeConn{
		Conn:       rawConn,
		localAddr:  l.virtualAddr,
		remoteAddr: &net.TCPAddr{IP: dialerIP.AsSlice(), Port: clientPort},
	}, nil
}

func (l *fakeListener) Close() error {
	l.node.net.mu.Lock()
	if l.node.listeners != nil && l.node.listeners[l.port] == l {
		delete(l.node.listeners, l.port)
	}
	l.node.net.mu.Unlock()
	return l.raw.Close()
}

func (l *fakeListener) Addr() net.Addr {
	return l.virtualAddr
}

type fakeConn struct {
	net.Conn
	localAddr  net.Addr
	remoteAddr net.Addr
}

func (c *fakeConn) LocalAddr() net.Addr  { return c.localAddr }
func (c *fakeConn) RemoteAddr() net.Addr { return c.remoteAddr }
