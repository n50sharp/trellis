package fleetd

// A minion rejoins the overlord by itself after sleep or network loss.
//
//   - The tailnet node of a minion sits behind swapNode, so a node the tailnet dropped can be rebuilt
//     (logging in again with the kept key, never the used-up pending file) without touching the link code.
//   - A core that cannot join the tailnet still starts its local side: it reports state "not-connected"
//     with a plain reason and keeps trying in the background instead of exiting (the boot service used to
//     restart it every 60 s because it never became ready).
//   - The session loop redials with growing waits, and after RejoinAfter failed sessions in a row rebuilds
//     the tailnet node at most once per RejoinEvery.

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"sync"
	"time"

	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/tailnet"
)

// StateNotConnected is the minion state while its tailnet node is not joined.
const StateNotConnected = "not-connected"

const (
	defaultTailnetWait = 15 * time.Second
	defaultRejoinEvery = 60 * time.Second
	defaultRejoinAfter = 5
	maxRedialWait      = 30 * time.Second
)

var errNotJoined = errs.New(errs.E_UNAVAILABLE, "fleetd: not connected to the overlord: this machine has not joined the tailnet")

// swapNode is a tailnet.Node whose real node can be replaced; with none it answers errNotJoined.
type swapNode struct {
	mu     sync.RWMutex
	inner  tailnet.Node
	closed bool
}

func (s *swapNode) get() tailnet.Node {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.inner
}

func (s *swapNode) ready() bool { return s.get() != nil }

// set installs n (nil = not joined) and returns the node it replaced.
func (s *swapNode) set(n tailnet.Node) tailnet.Node {
	s.mu.Lock()
	defer s.mu.Unlock()
	old := s.inner
	s.inner = n
	return old
}

func (s *swapNode) Start(context.Context) error { return nil } // the runtime starts the inner node itself

func (s *swapNode) Self() tailnet.Peer {
	if n := s.get(); n != nil {
		return n.Self()
	}
	return tailnet.Peer{}
}

func (s *swapNode) Peers(ctx context.Context) ([]tailnet.Peer, error) {
	if n := s.get(); n != nil {
		return n.Peers(ctx)
	}
	return nil, errNotJoined
}

func (s *swapNode) WhoIs(ctx context.Context, a string) (tailnet.Peer, error) {
	if n := s.get(); n != nil {
		return n.WhoIs(ctx, a)
	}
	return tailnet.Peer{}, errNotJoined
}

func (s *swapNode) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if n := s.get(); n != nil {
		return n.Dial(ctx, network, addr)
	}
	return nil, errNotJoined
}

func (s *swapNode) Listen(network, addr string) (net.Listener, error) {
	if n := s.get(); n != nil {
		return n.Listen(network, addr)
	}
	return nil, errNotJoined
}

// WhoIsLogin and CertSource pass through when the real node has them.
func (s *swapNode) WhoIsLogin(ctx context.Context, a string) (tailnet.Peer, string, error) {
	if ln, ok := s.get().(LoginWhoIs); ok {
		return ln.WhoIsLogin(ctx, a)
	}
	return tailnet.Peer{}, "", errNotJoined
}

func (s *swapNode) CertSource(ctx context.Context) (string, func(*tls.ClientHelloInfo) (*tls.Certificate, error), error) {
	if cs, ok := s.get().(tailnet.CertSource); ok {
		return cs.CertSource(ctx)
	}
	return "", nil, errNotJoined
}

func (s *swapNode) Close() error {
	s.mu.Lock()
	s.closed = true
	n := s.inner
	s.inner = nil
	s.mu.Unlock()
	if n != nil {
		return n.Close()
	}
	return nil
}

// startTailnet builds and starts one tailnet node, giving up after TailnetWait so a node waiting for a login
// (its key used up, the tailnet dropped it) cannot hold the core back.
func (r *Runtime) startTailnet(ctx context.Context) (tailnet.Node, error) {
	node, err := r.cfg.NewNode(r.cfg.Tailnet)
	if err != nil {
		return nil, err
	}
	sctx, cancel := context.WithTimeout(ctx, r.cfg.TailnetWait)
	defer cancel()
	if err := node.Start(sctx); err != nil {
		_ = node.Close()
		return nil, fmt.Errorf("fleetd: tailnet start: %w", err)
	}
	return node, nil
}

// setNotConnected records (or with "" clears) why this minion is not joined.
func (r *Runtime) setNotConnected(reason string) {
	if reason == "" {
		r.ntc.Store(nil)
		return
	}
	r.ntc.Store(&reason)
}

// NotConnectedReason is the plain-words reason a minion is not joined to the overlord's tailnet, or, in a local group,
// does not reach the main machine; or "".
func (r *Runtime) NotConnectedReason() string {
	if p := r.ntc.Load(); p != nil {
		return *p
	}
	return ""
}

// rejoinTailnet replaces the minion's tailnet node: the old one is closed first (two nodes must never share
// one state dir), then a new one logs in with the kept key. On failure the minion stays "not-connected". Never in a
// local group: its node has no login to lose.
func (r *Runtime) rejoinTailnet(ctx context.Context) error {
	if old := r.sn.set(nil); old != nil {
		_ = old.Close()
	}
	r.setNotConnected("not connected to the overlord: this machine is not on the tailnet yet; trying again")
	node, err := r.startTailnet(ctx)
	if err != nil {
		if ctx.Err() == nil {
			r.cfg.Logf("fleetd: not connected to the overlord (tailnet): %v", err)
		}
		return err
	}
	r.sn.mu.Lock()
	closed := r.sn.closed
	r.sn.mu.Unlock()
	if closed {
		_ = node.Close()
		return errors.New("fleetd: closed")
	}
	r.sn.set(node)
	r.setNotConnected("")
	r.cfg.Logf("fleetd: tailnet node joined again")
	return nil
}

// redialWait is the pause before session attempt number fails+1: RetryEvery, doubling, capped.
func (r *Runtime) redialWait(fails int) time.Duration {
	d := r.cfg.RetryEvery
	limit := min(r.cfg.RetryEvery*8, maxRedialWait)
	for i := 1; i < fails && d < limit; i++ {
		d *= 2
	}
	return min(d, max(limit, r.cfg.RetryEvery))
}
