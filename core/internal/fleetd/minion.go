package fleetd

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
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
)

func (r *Runtime) startMinion(ctx context.Context) error {
	var err error
	if r.key, err = loadNodeKey(r.cfg.StateDir); err != nil {
		return err
	}
	if r.outbox, err = fleet.OpenOutbox(r.cfg.StateDir); err != nil {
		return err
	}
	r.onClose(func() { _ = r.outbox.Close() })
	r.swap = &swapTransport{}
	r.kick = make(chan struct{}, 1)
	if id := readSelfID(r.cfg.StateDir); id != "" {
		if err := r.newMinionLink(id); err != nil {
			return err
		}
	}
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		for ctx.Err() == nil {
			if err := r.session(ctx); err != nil && ctx.Err() == nil {
				r.cfg.Logf("fleetd: minion session: %v", err)
			}
			select {
			case <-ctx.Done():
			case <-time.After(r.cfg.RetryEvery):
			}
		}
	}()
	return nil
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
		Transport: r.swap, Sealer: fleet.KeySealer(r.key), NodeID: id, Realm: realmID,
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
	if err := r.attach(l, r.fenceOverlord); err != nil {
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
	if err != nil {
		return err
	}
	r.peer.Store(peer)
	var who struct {
		NodeID string `json:"node_id"`
	}
	if err := r.getJSON(ctx, peer, "/v1/node", &who); err != nil || !natsx.ValidNodeID(who.NodeID) {
		_ = conn.Close()
		return fmt.Errorf("fleetd: overlord does not know this node (run trellisd node add on the overlord): %v", err)
	}
	if cur, _ := r.selfID.Load().(string); cur != who.NodeID {
		if err := writeSelfID(r.cfg.StateDir, who.NodeID); err != nil {
			_ = conn.Close()
			return err
		}
		if err := r.newMinionLink(who.NodeID); err != nil {
			_ = conn.Close()
			return err
		}
	}
	id := who.NodeID
	done := make(chan struct{})
	first := conn
	nc, err := nats.Connect("nats://"+net.JoinHostPort(addrOf(peer), PortNATS),
		nats.SetCustomDialer(dialOnce(func() (net.Conn, error) {
			if c := first; c != nil {
				first = nil
				return c, nil
			}
			return nil, errLinkDown
		})),
		nats.CustomInboxPrefix(natsx.InboxPrefix(id)), nats.NoReconnect(), nats.Name(id),
		nats.ClosedHandler(func(*nats.Conn) { close(done) }))
	if err != nil {
		_ = conn.Close()
		return err
	}
	defer nc.Close()
	js, err := jetstream.New(nc)
	if err != nil {
		return err
	}
	cons, err := natsx.MinionConsumer(ctx, js, id)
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
	if r.cfg.Heartbeat != nil {
		r.cfg.Heartbeat(sctx, r, realm.RoleMinion)
	}
	for _, s := range []string{cmdSubj, fleet.BroadcastPrefix + ">", "trellis.v1.sys.>"} {
		sub, err := r.Link().Listen(s)
		if err != nil {
			return err
		}
		defer func() { _ = sub.Unsubscribe() }()
	}
	r.up.Store(true)
	defer r.up.Store(false)
	r.cfg.Logf("fleetd: linked to overlord %s as %s", peer.Host, id)
	if _, err := r.Link().Queue(r.outbox, "hello", map[string]any{"node_id": id, "os": r.cfg.OS,
		"versions": map[string]any{"core": r.cfg.CoreVersion}}); err != nil {
		r.cfg.Logf("fleetd: queue hello: %v", err)
	}
	for {
		if _, err := r.Link().DrainOutbox(sctx, r.outbox); err != nil && sctx.Err() == nil {
			r.cfg.Logf("fleetd: drain outbox: %v", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-done:
			return errLinkDown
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

// findOverlord finds the overlord by tag (scenario 1), rejecting impostors loudly (scenario 2),
// else reconnects by the verified cached overlord (scenario 3), and dials its NATS port.
func (r *Runtime) findOverlord(ctx context.Context, ps *realm.PinStore) (net.Conn, tailnet.Peer, error) {
	pin := ps.Pin()
	op := tailnet.OverlordPin{RealmID: pin.RealmID, OverlordNodeKey: pin.OverlordNodeKey, LastAddr: pin.OverlordAddr,
		Host: pin.OverlordHost, Verify: func(ctx context.Context, p tailnet.Peer) error {
			st, err := r.fetchRealm(ctx, p)
			switch {
			case err != nil:
				return tailnet.ErrImpostor
			case st.RealmID != pin.RealmID || st.RealmPub != pin.RealmPub:
				return tailnet.ErrForeignRealm
			}
			return nil
		}}
	cache, err := tailnet.NewOverlordCache(r.cfg.StateDir)
	if err != nil {
		return nil, tailnet.Peer{}, err
	}
	var conn net.Conn
	peer, rej, ferr := tailnet.FindOverlord(ctx, r.node, op)
	r.rejectPeers(rej)
	if ferr == nil {
		conn, ferr = r.node.Dial(ctx, "tcp", net.JoinHostPort(addrOf(peer), PortNATS))
	}
	if ferr != nil {
		res, err := tailnet.Reconnect(ctx, tailnet.ReconnectRequest{Node: r.node, Pin: op, Cache: cache,
			Epoch: uint64(ps.Highest()), Port: PortNATS})
		r.rejectPeers(res.Rejected)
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
	_ = cache.Save(tailnet.CachedOverlord{NodeKey: peer.NodeKey, RealmID: pin.RealmID, Epoch: uint64(ps.Highest()),
		LastAddr: addrOf(peer), Host: peer.Host})
	_ = ps.UpdateOverlord(peer.NodeKey, addrOf(peer), peer.Host)
	return conn, peer, nil
}

func (r *Runtime) minionState() string {
	switch {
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
	if r.key == nil {
		return ""
	}
	return hex.EncodeToString(r.key.Public().(ed25519.PublicKey))
}
