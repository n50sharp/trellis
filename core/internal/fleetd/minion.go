package fleetd

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/lannet"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/tailnet"
)

// Minion states reported by fleet.status besides the overlord states.
const (
	StateUnpinned   = "unpinned"
	StateConnecting = "connecting"
	StateConnected  = "connected"
	StateReadOnly   = "read-only"
	// Join outcomes and revoke
	StateQuarantined = "quarantined"
	StateDenied      = "denied"
	StateRevoked     = "revoked"
)

func (r *Runtime) startMinion(ctx context.Context) error {
	var err error
	if _, err = cred.RecoverKey(r.cfg.StateDir); err != nil {
		return err
	}
	if r.key, err = loadNodeKey(r.cfg.StateDir); err != nil {
		return err
	}
	r.mnx.key.Store(&r.key)
	if r.sn.ready() {
		r.removeAuthKey() // only after a login: a key that never logged in must stay for the next try
	}
	r.loadScopes()
	if c, err := cred.LoadCred(r.cfg.StateDir); err == nil {
		r.mnx.cred.Store(&c)
	}
	r.minionHandlers()
	r.policyMinion() // policy_apply.go
	if r.outbox, err = fleet.OpenOutbox(r.cfg.StateDir); err != nil {
		return err
	}
	r.onClose(func() { _ = r.outbox.Close() })
	r.swap = &swapTransport{}
	r.kick = make(chan struct{}, 1)
	if b, err := os.ReadFile(r.fpath(revokedFile)); err == nil {
		r.setMState(StateRevoked, strings.TrimSpace(string(b)))
		return nil // no reconnect until the state is wiped
	}
	if id := readSelfID(r.cfg.StateDir); id != "" {
		if err := r.newMinionLink(id); err != nil {
			return err
		}
	}
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		r.minionLoop(ctx)
	}()
	return nil
}

// minionLoop keeps this minion joined to its overlord: it joins the tailnet when that has not happened, runs
// one session at a time, redials with growing waits, and rebuilds the tailnet node after RejoinAfter failed
// sessions in a row. It returns when ctx ends or the node is denied or revoked.
func (r *Runtime) minionLoop(ctx context.Context) {
	sleep := func(d time.Duration) {
		select {
		case <-ctx.Done():
		case <-time.After(d):
		}
	}
	fails := 0
	var lastRebuild time.Time
	for ctx.Err() == nil {
		if !r.sn.ready() {
			if err := r.rejoinTailnet(ctx); err != nil {
				sleep(max(r.cfg.RetryEvery, r.cfg.RejoinEvery))
				continue
			}
			r.removeAuthKey()
		}
		err := r.session(ctx)
		if errors.Is(err, errStopped) {
			r.cfg.Logf("fleetd: minion stopped: %v", err)
			return
		} else if err != nil && ctx.Err() == nil {
			r.cfg.Logf("fleetd: minion session: %v", err)
		}
		if r.wasUp.Swap(false) {
			fails = 0 // the link was good: the next failure starts a fresh count
		}
		if err != nil {
			fails++
		}
		if !r.cfg.Local && fails >= r.cfg.RejoinAfter && time.Since(lastRebuild) >= r.cfg.RejoinEvery && ctx.Err() == nil {
			fails, lastRebuild = 0, time.Now()
			if err := r.rejoinTailnet(ctx); err != nil {
				sleep(max(r.cfg.RetryEvery, r.cfg.RejoinEvery))
			} else {
				r.removeAuthKey()
			}
			continue
		}
		sleep(r.redialWait(fails))
	}
}

func (r *Runtime) minionPins() envelope.Pins {
	ps := r.pins.Load()
	if ps == nil {
		return envelope.Pins{}
	}
	return defaultPins(ps.Pins())
}

func (r *Runtime) newMinionLink(id string) error {
	ps := r.pins.Load()
	realmID := ""
	if ps != nil {
		realmID = ps.Pin().RealmID
	} else if p, err := realm.OpenPinStore(r.cfg.StateDir); err == nil {
		r.pins.Store(p)
		realmID = p.Pin().RealmID
	}
	l, err := fleet.NewLink(fleet.Config{
		Transport: r.swap, NodeID: id, Realm: realmID,
		Sealer: sealFunc(func(e envelope.Envelope) (envelope.Envelope, error) { return fleet.KeySealer(r.nodeKey()).Seal(e) }),
		Epoch: func() int64 {
			if p := r.pins.Load(); p != nil {
				return p.Highest()
			}
			return 0
		},
		Pins: r.minionPins, Dedupe: r.dedupe, Rejector: r.rejected,
	})
	if err != nil {
		return err
	}
	if err := r.attach(l, r.minionGate); err != nil {
		return err
	}
	r.selfID.Store(id)
	r.linkp.Store(l)
	return nil
}

// fenceOverlord runs on every verified overlord message before dispatch: fence (realm, epoch),
// persist the highest epoch, feed the two-signer detector; false refuses the message.
func (r *Runtime) fenceOverlord(env envelope.Envelope) bool {
	ps := r.pins.Load()
	if ps == nil {
		return false
	}
	if reason := ps.Fence(env); reason != "" {
		r.rejected(&fleet.Rejection{Reason: string(reason), Sender: env.Sender, Kind: env.Kind, MsgID: env.MsgID,
			Realm: env.Realm, Epoch: env.Epoch})
		return false
	}
	if _, err := ps.Observe(env.Epoch); err != nil {
		r.cfg.Logf("fleetd: persist epoch %d: %v", env.Epoch, err)
	}
	peer, _ := r.peer.Load().(tailnet.Peer)
	if r.signerp.Load() != nil {
		if ev := r.signerp.Load().Record(peer.NodeKey, env.Epoch, time.Now()); ev != nil {
			if _, err := r.cfg.Ledger.Append(context.Background(), []ledger.Event{*ev}); err != nil {
				r.cfg.Logf("fleetd: append realm_conflict: %v", err)
			}
		}
		if r.signerp.Load().ReadOnly() {
			r.ro.Add(1)
			r.cfg.Logf("fleetd: read-only (two signers %v): refused %s %s", r.signerp.Load().Signers(), env.Kind, env.MsgID)
			return false
		}
	}
	return true
}

// session runs one connection to the overlord until it drops.
func (r *Runtime) session(ctx context.Context) error {
	ps, err := realm.OpenPinStore(r.cfg.StateDir)
	if err != nil {
		return err // E_NOT_FOUND until `trellisd realm pin` installs one
	}
	r.pins.Store(ps)
	if r.signerp.Load() == nil {
		r.signerp.Store(realm.NewTwoSigners(ps.Pin().RealmID, 0))
	}
	conn, peer, err := r.findOverlord(ctx, ps)
	if p := ps.Pin(); r.cfg.Local && ctx.Err() == nil {
		why := ""
		if err != nil { // screen 11c
			why = fmt.Sprintf("Cannot reach the main machine at %s (%s). Check that it is switched on and on the same network. Kheira keeps trying.", cmp.Or(p.OverlordAddr, p.OverlordHost), p.OverlordHost)
		}
		r.setNotConnected(why)
	}
	if err != nil {
		return err
	}
	r.peer.Store(peer)
	id, err := r.joinIfNeeded(ctx, peer)
	if err == nil && id != r.selfIDStr() {
		if err = writeSelfID(r.cfg.StateDir, id); err == nil {
			err = r.newMinionLink(id)
		}
	}
	if err != nil {
		_ = conn.Close()
		if errors.Is(err, errQuarantined) {
			return r.awaitActive(ctx, peer)
		}
		return err
	}
	done := make(chan struct{})
	first := conn
	opts := []nats.Option{nats.SetCustomDialer(dialOnce(func() (net.Conn, error) {
		if c := first; c != nil {
			first = nil
			return c, nil
		}
		return nil, errLinkDown
	})), nats.CustomInboxPrefix(natsx.InboxPrefix(id)), nats.NoReconnect(), nats.Name(id),
		nats.ClosedHandler(func(*nats.Conn) { close(done) })}
	if c := r.mnx.cred.Load(); r.cfg.RequireCred && c != nil {
		opts = append(opts, nats.Token(cred.Token(*c)))
	}
	nc, err := nats.Connect("nats://"+net.JoinHostPort(addrOf(peer), PortNATS), opts...)
	if err != nil {
		_ = conn.Close()
		return err
	}
	defer nc.Close()
	js, err := jetstream.New(nc)
	if err != nil {
		return err
	}
	consCtx, consCancel := context.WithTimeout(ctx, 10*time.Second)
	cons, err := natsx.MinionConsumer(consCtx, js, id)
	consCancel()
	if err != nil {
		return err
	}
	cmdSubj := natsx.CmdSubject(id, ">")
	r.swap.set(&natsTransport{nc: nc, js: js, durable: func(s string) (jetstream.Consumer, string) {
		if s == cmdSubj {
			return cons, ""
		}
		return nil, ""
	}})
	defer r.swap.set(nil)
	// Handlers (heartbeat card) are registered before the consumers start, so no redelivered
	// command reaches the link without its handler.
	sctx, cancel := context.WithCancel(ctx)
	defer cancel()
	for _, s := range []string{cmdSubj, fleet.BroadcastPrefix + ">", "trellis.v1.sys.>"} {
		sub, err := r.Link().Listen(s)
		if err != nil {
			return err
		}
		defer func() { _ = sub.Unsubscribe() }()
	}
	r.up.Store(true)
	r.wasUp.Store(true)
	defer r.up.Store(false)
	r.setNATS(nc)
	defer r.setNATS(nil)
	r.recoverPendingKey(sctx, id)
	prevLease := r.leasep.Load()
	if r.cfg.Heartbeat != nil {
		r.cfg.Heartbeat(sctx, r, realm.RoleMinion)
	}
	r.startReplicator(sctx, id)
	r.cfg.Logf("fleetd: linked to overlord %s as %s", peer.Host, id)
	if _, err := r.Link().Queue(r.outbox, "hello", map[string]any{"node_id": id, "os": r.cfg.OS,
		"versions": map[string]any{"core": r.cfg.CoreVersion}}); err != nil {
		r.cfg.Logf("fleetd: queue hello: %v", err)
	}
	credDrop := r.keepFresh(sctx, id, prevLease)
	checkEvery := r.cfg.ProbeEvery
	if checkEvery <= 0 || checkEvery > 5*time.Second {
		checkEvery = 5 * time.Second
	}
	checkTick := time.NewTicker(checkEvery)
	defer checkTick.Stop()
	for {
		if _, err := r.Link().DrainOutbox(sctx, r.outbox); err != nil && sctx.Err() == nil {
			r.cfg.Logf("fleetd: drain outbox: %v", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-done:
			return errLinkDown
		case <-credDrop:
			return errLinkDown
		case <-r.mnx.revoked:
			return errStopped
		case <-checkTick.C:
			// If our connected overlord is no longer active (standby, demoted, or refused) while
			// keeping NATS open, drop the session so discovery can attach to the active overlord.
			if st, err := r.fetchRealm(sctx, peer); err == nil &&
				(st.RealmID != ps.Pin().RealmID || st.RealmPub != ps.Pin().RealmPub || st.State != string(realm.StateActive)) {
				r.cfg.Logf("fleetd: connected overlord %s is %s (not active); reconnecting", peer.Host, st.State)
				return errLinkDown
			}
		case <-r.kick:
		case <-time.After(r.cfg.RetryEvery):
		}
	}
}

type dialOnce func() (net.Conn, error)

func (d dialOnce) Dial(string, string) (net.Conn, error) { return d() }

func addrOf(p tailnet.Peer) string {
	if a, ok := p.Addr(); ok {
		return a.String()
	}
	return p.Host
}

const dialTimeout = 5 * time.Second

var (
	errOverlordUnreachable = errors.New("fleetd: overlord probe unreachable")
	errOverlordNotActive   = errors.New("fleetd: overlord is not active")
)

type probeOutcome struct {
	st  RealmStatus
	err error
}

// probeCacheNode wraps a tailnet.Node for a single discovery/reconnect pass: Peers probes all
// online tag:trellis-overlord candidates concurrently (bounding dead peers to one probe window)
// and hides unreachable or non-active same-realm peers so only active same-realm overlords (and
// live foreign-realm overlords, for explicit peer_rejected {foreign_realm}) reach verification.
type probeCacheNode struct {
	tailnet.Node
	rt      *Runtime
	realmID string
	pubHex  string

	mu         sync.Mutex
	probed     map[string]probeOutcome
	skipReject map[string]string
}

func newProbeCacheNode(rt *Runtime, pin realm.Pin) *probeCacheNode {
	return &probeCacheNode{
		Node:       rt.node,
		rt:         rt,
		realmID:    pin.RealmID,
		pubHex:     pin.RealmPub,
		probed:     map[string]probeOutcome{},
		skipReject: map[string]string{},
	}
}

func (n *probeCacheNode) Peers(ctx context.Context) ([]tailnet.Peer, error) {
	peers, err := n.Node.Peers(ctx)
	if err != nil {
		return nil, err
	}
	var cands []tailnet.Peer
	for _, p := range peers {
		if p.Online && p.HasTag(tailnet.TagOverlord) {
			cands = append(cands, p)
		}
	}
	outcomes := make([]probeOutcome, len(cands))
	var wg sync.WaitGroup
	for i, p := range cands {
		wg.Add(1)
		go func(idx int, peer tailnet.Peer) {
			defer wg.Done()
			st, ferr := n.rt.fetchRealm(ctx, peer)
			outcomes[idx] = probeOutcome{st: st, err: ferr}
		}(i, p)
	}
	wg.Wait()

	byKey := make(map[string]probeOutcome, len(cands))
	for i, p := range cands {
		byKey[p.NodeKey] = outcomes[i]
	}
	n.mu.Lock()
	for k, v := range byKey {
		n.probed[k] = v
	}
	n.mu.Unlock()

	filtered := make([]tailnet.Peer, 0, len(peers))
	for _, p := range peers {
		if p.Online && p.HasTag(tailnet.TagOverlord) {
			if out, ok := byKey[p.NodeKey]; ok {
				if out.err != nil && !errors.Is(out.err, tailnet.ErrImpostor) { // a wrong key goes on to verify, which refuses it
					n.rt.cfg.Logf("fleetd: overlord candidate %s (%s) unreachable: %v", p.Host, p.NodeKey, out.err)
					continue
				}
				if out.st.RealmID == n.realmID && out.st.RealmPub == n.pubHex && out.st.State != string(realm.StateActive) {
					n.rt.cfg.Logf("fleetd: skipping same-realm overlord %s (%s) in state %q", p.Host, p.NodeKey, out.st.State)
					continue
				}
			}
		}
		filtered = append(filtered, p)
	}
	return filtered, nil
}

func (n *probeCacheNode) setSkipReject(nodeKey, reason string) {
	n.mu.Lock()
	if reason == "" {
		delete(n.skipReject, nodeKey)
	} else {
		n.skipReject[nodeKey] = reason
	}
	n.mu.Unlock()
}

func (n *probeCacheNode) verify(ctx context.Context, p tailnet.Peer) error {
	n.mu.Lock()
	out, ok := n.probed[p.NodeKey]
	n.mu.Unlock()
	if !ok {
		st, err := n.rt.fetchRealm(ctx, p)
		out = probeOutcome{st: st, err: err}
		n.mu.Lock()
		n.probed[p.NodeKey] = out
		n.mu.Unlock()
	}
	switch {
	case errors.Is(out.err, tailnet.ErrImpostor): // from lannet's Dial: another machine sits at the address
		n.setSkipReject(p.NodeKey, "")
		return out.err
	case out.err != nil:
		n.setSkipReject(p.NodeKey, "unreachable: "+out.err.Error())
		return fmt.Errorf("%w: %v", errOverlordUnreachable, out.err)
	case out.st.RealmID != n.realmID || out.st.RealmPub != n.pubHex:
		n.setSkipReject(p.NodeKey, "")
		return tailnet.ErrForeignRealm
	case out.st.State != string(realm.StateActive):
		n.setSkipReject(p.NodeKey, "not active (state="+out.st.State+")")
		return fmt.Errorf("%w: state=%s", errOverlordNotActive, out.st.State)
	}
	n.setSkipReject(p.NodeKey, "")
	return nil
}

// filterRejects drops non-impostor skips (unreachable or same-realm non-active overlords) so they
// are logged as skip/unreachable rather than recorded as peer_rejected {reason: impostor}.
func (n *probeCacheNode) filterRejects(rs []tailnet.Rejected) []tailnet.Rejected {
	if len(rs) == 0 {
		return nil
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	var out []tailnet.Rejected
	for _, r := range rs {
		if strings.Contains(r.Detail, errOverlordUnreachable.Error()) || strings.Contains(r.Detail, errOverlordNotActive.Error()) {
			n.rt.cfg.Logf("fleetd: overlord %s (%s) skipped: %s", r.Peer.Host, r.Peer.NodeKey, r.Detail)
			continue
		}
		if why, ok := n.skipReject[r.Peer.NodeKey]; ok && r.Detail != "node key at cached address does not match pinned overlord" {
			n.rt.cfg.Logf("fleetd: overlord %s (%s) skipped: %s", r.Peer.Host, r.Peer.NodeKey, why)
			continue
		}
		out = append(out, r)
	}
	return out
}

// findOverlord finds the overlord by tag (scenario 1), rejecting impostors loudly (scenario 2),
// else reconnects by the verified cached overlord (scenario 3), and dials its NATS port.
func (r *Runtime) findOverlord(ctx context.Context, ps *realm.PinStore) (net.Conn, tailnet.Peer, error) {
	pin := ps.Pin()
	discProbe := newProbeCacheNode(r, pin)
	op := tailnet.OverlordPin{RealmID: pin.RealmID, OverlordNodeKey: pin.OverlordNodeKey, LastAddr: pin.OverlordAddr,
		Host: pin.OverlordHost, Verify: discProbe.verify}
	cache, err := tailnet.NewOverlordCache(r.cfg.StateDir)
	if err != nil {
		return nil, tailnet.Peer{}, err
	}
	var conn net.Conn
	peer, rej, ferr := tailnet.FindOverlord(ctx, discProbe, op)
	r.rejectPeers(discProbe.filterRejects(rej))
	if ferr == nil {
		dctx, cancel := context.WithTimeout(ctx, dialTimeout)
		conn, ferr = r.node.Dial(dctx, "tcp", net.JoinHostPort(addrOf(peer), PortNATS))
		cancel()
	}
	if ferr != nil && r.cfg.Local {
		return nil, tailnet.Peer{}, ferr // the pin is the only cache of a local group, and Peers has just read it
	}
	if ferr != nil {
		recProbe := newProbeCacheNode(r, pin)
		recPin := op
		recPin.Verify = recProbe.verify
		res, err := tailnet.Reconnect(ctx, tailnet.ReconnectRequest{
			Node:  recProbe,
			Pin:   recPin,
			Cache: cache,
			Epoch: uint64(ps.Highest()),
			Port:  PortNATS,
			DialAddr: func(dctx context.Context, addr string) (net.Conn, error) {
				tctx, cancel := context.WithTimeout(dctx, dialTimeout)
				defer cancel()
				return r.node.Dial(tctx, "tcp", net.JoinHostPort(addr, PortNATS))
			},
		})
		r.rejectPeers(recProbe.filterRejects(res.Rejected))
		if err != nil {
			return nil, tailnet.Peer{}, errors.Join(ferr, err)
		}
		conn, peer = res.Conn, res.Peer
		if _, ok := peer.Addr(); !ok {
			if a, e := netip.ParseAddr(res.Addr); e == nil {
				peer.Addrs = append(peer.Addrs, a)
			}
		}
	}
	if !r.cfg.Local {
		_ = cache.Save(tailnet.CachedOverlord{NodeKey: peer.NodeKey, RealmID: pin.RealmID, Epoch: uint64(ps.Highest()),
			LastAddr: addrOf(peer), Host: peer.Host})
	}
	_ = ps.UpdateOverlord(peer.NodeKey, addrOf(peer), peer.Host)
	return conn, peer, nil
}

// LocalPin reads the main machine's key, name and address from the pin at every call, so a new address counts at the
// next try (lannet.Config.Pin of a local minion).
func LocalPin(stateDir string) func() lannet.Pin {
	return func() lannet.Pin {
		ps, err := realm.OpenPinStore(stateDir)
		if err != nil {
			return lannet.Pin{}
		}
		p := ps.Pin()
		out := lannet.Pin{NodeKey: p.OverlordNodeKey, Host: p.OverlordHost}
		if a, err := netip.ParseAddr(p.OverlordAddr); err == nil {
			out.Addrs = []netip.Addr{a}
		}
		return out
	}
}

func (r *Runtime) minionState() string {
	switch {
	case r.mnx.st.Load() != nil && r.mnx.st.Load()[0] != "":
		return r.mnx.st.Load()[0]
	case r.NotConnectedReason() != "":
		return StateNotConnected
	case r.pins.Load() == nil:
		return StateUnpinned
	case r.signerp.Load() != nil && r.signerp.Load().ReadOnly():
		return StateReadOnly
	case r.up.Load():
		return StateConnected
	}
	return StateConnecting
}

// NodePubHex is this minion's public node key.
func (r *Runtime) NodePubHex() string {
	if r.nodeKey() == nil {
		return ""
	}
	return hex.EncodeToString(r.nodeKey().Public().(ed25519.PublicKey))
}
