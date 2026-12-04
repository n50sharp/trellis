package fleetd

import (
	"context"
	"encoding/json"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

// Status is fleet.status.
type Status struct {
	Role         string                `json:"role"`
	RealmID      string                `json:"realm_id,omitempty"`
	Epoch        int64                 `json:"epoch"`
	State        string                `json:"state"` // active|standby|refused|demoted (overlord); unpinned|not-connected|connecting|connected|read-only (minion)
	NodeID       string                `json:"node_id,omitempty"`
	NodeKey      string                `json:"node_key,omitempty"` // own tailnet node key
	NodePub      string                `json:"node_pub,omitempty"` // minion: give to `trellisd node add`
	Overlord     string                `json:"overlord,omitempty"` // minion: the overlord peer (node key)
	Link         string                `json:"link"`               // up|down
	OutboxDepth  int                   `json:"outbox_depth"`
	ReadOnly     uint64                `json:"read_only_refused,omitempty"`
	Rejected     map[string]uint64     `json:"rejected,omitempty"`
	Peers        []RealmStatus         `json:"overlord_peers,omitempty"` // overlord: last probe
	Nodes        []registry.Node       `json:"nodes,omitempty"`          // overlord: registry
	Health       []heartbeat.NodeState `json:"health,omitempty"`         // overlord: heartbeat tracker (T069)
	LeaseExpires time.Time             `json:"lease_expires,omitzero"`   // minion: end of the current lease (spec 007 decision 11)
	Orphan       bool                  `json:"orphan,omitempty"`         // minion: no valid lease for 2 x lease_s
	Degraded     []audit.Health        `json:"degraded,omitempty"`       // conditions in force {what, since, detail}: lease, policy
	NotConnected string                `json:"not_connected,omitempty"`  // minion: plain-words reason it has not joined the tailnet (D87)
}

// Status returns fleet.status.
func (r *Runtime) Status(ctx context.Context) (Status, error) {
	rs := r.RealmStatus()
	st := Status{Role: rs.Role, RealmID: rs.RealmID, Epoch: rs.Epoch, State: rs.State, NodeKey: rs.NodeKey, Link: "down"}
	r.fillStatus(&st) // sprint-7 fields (hooks.go); sets only lease_expires, orphan, degraded
	if r.Link() != nil {
		st.Rejected = r.Link().Checker().Counters()
	}
	if r.cfg.Role == realm.RoleOverlord {
		if r.ovd != nil && r.ovd.ready.Load() {
			st.Link = "up"
		}
		if r.reg != nil {
			nodes, err := r.reg.List(ctx)
			if err != nil {
				return st, err
			}
			st.Nodes = nodes
		}
		if tr := r.tracker.Load(); tr != nil {
			st.Health = tr.Snapshot()
		}
		if r.ovd != nil {
			r.ovd.mu.Lock()
			for _, p := range r.ovd.peers {
				st.Peers = append(st.Peers, p)
			}
			r.ovd.mu.Unlock()
		}
		return st, nil
	}
	st.NodeID, _ = r.selfID.Load().(string)
	st.NodePub = r.NodePubHex()
	if p, ok := r.peer.Load().(tailnet.Peer); ok {
		st.Overlord = p.NodeKey
	}
	if r.up.Load() {
		st.Link = "up"
	}
	st.ReadOnly = r.ro.Load()
	if r.outbox != nil {
		d, err := r.outbox.Depth()
		if err != nil {
			return st, err
		}
		st.OutboxDepth = d
	}
	return st, nil
}

// SendParams are fleet.send / fleet.request parameters. To is the node id (overlord) and is
// ignored on a minion (its own subject).
type SendParams struct {
	Kind      string          `json:"kind"`
	To        string          `json:"to,omitempty"`
	Payload   json.RawMessage `json:"payload"`
	TimeoutMS int             `json:"timeout_ms,omitempty"`
}

// SendResult is the fleet.send result: msg_id when the bus acked it (overlord), outbox_seq when
// it was queued durably (minion; drained in order on (re)connect).
type SendResult struct {
	MsgID     string `json:"msg_id,omitempty"`
	OutboxSeq int64  `json:"outbox_seq,omitempty"`
}

// RequestResult is the fleet.request result: the verified reply envelope.
type RequestResult struct {
	Reply envelope.Envelope `json:"reply"`
}

// checkSend enforces origin (the aux may send only origin X kinds; admin any kind) and, on the
// overlord, the target node's scopes for every principal (spec 007 design decision 6).
func (r *Runtime) checkSend(principal string, p SendParams) (fleet.KindSpec, error) {
	spec, ok := fleet.DefaultKinds().Lookup(p.Kind)
	if !ok {
		return spec, errs.New(errs.EBadRequest, "fleetd: unknown kind "+p.Kind)
	}
	if principal != "admin" && spec.Origin != fleet.OriginX {
		return spec, errs.New(errs.EForbidden, "fleetd: kind "+p.Kind+" is core-only (origin C)")
	}
	if r.Link() == nil {
		return spec, errs.New(errs.EUnavailable, "fleetd: link not ready")
	}
	if r.ov != nil && !r.ov.Active() {
		return spec, errs.New(errs.EConflict, errNotActive.Error())
	}
	return spec, r.checkScope(p.To, spec.Scope)
}

// Send is fleet.send.
func (r *Runtime) Send(ctx context.Context, principal string, p SendParams) (SendResult, error) {
	spec, err := r.checkSend(principal, p)
	if err != nil {
		return SendResult{}, err
	}
	if r.ov == nil {
		if spec.Direction != fleet.DirM2O {
			return SendResult{}, errs.New(errs.EForbidden, "fleetd: a minion sends only M2O kinds")
		}
		seq, err := r.Link().Queue(r.outbox, p.Kind, p.Payload)
		if err != nil {
			return SendResult{}, errs.New(errs.EBadRequest, err.Error())
		}
		select {
		case r.kick <- struct{}{}:
		default:
		}
		return SendResult{OutboxSeq: seq}, nil
	}
	var subject string
	switch spec.Direction {
	case fleet.DirO2M:
		if p.To == "" {
			subject, err = r.Link().BroadcastSubject(p.Kind)
		} else {
			if err := r.ensureNode(ctx, p.To); err != nil {
				return SendResult{}, err
			}
			subject, err = fleet.DefaultKinds().SubjectFor(p.Kind, p.To)
		}
	case fleet.DirO2ALL, fleet.DirSYS:
		subject, err = r.Link().BroadcastSubject(p.Kind)
	default:
		err = errs.New(errs.EForbidden, "fleetd: the overlord does not send "+spec.Direction+" kinds")
	}
	if err != nil {
		return SendResult{}, err
	}
	env, err := r.Link().Seal(p.Kind, p.Payload, "")
	if err != nil {
		return SendResult{}, errs.New(errs.EBadRequest, err.Error())
	}
	if err := r.Link().PublishEnvelope(subject, env); err != nil {
		return SendResult{}, errs.New(errs.EUnavailable, err.Error())
	}
	return SendResult{MsgID: env.MsgID}, nil
}

// Request is fleet.request (request-reply; the reply is verified like any received message).
func (r *Runtime) Request(_ context.Context, principal string, p SendParams) (RequestResult, error) {
	if _, err := r.checkSend(principal, p); err != nil {
		return RequestResult{}, err
	}
	to := p.To
	if r.ov == nil {
		to, _ = r.selfID.Load().(string)
	}
	timeout := time.Duration(p.TimeoutMS) * time.Millisecond
	if timeout <= 0 || timeout > time.Minute {
		timeout = 5 * time.Second
	}
	rep, err := r.Link().Request(p.Kind, to, p.Payload, timeout)
	if err != nil {
		code := errs.EUnavailable
		if err == fleet.ErrTimeout {
			code = errs.ETimeout
		}
		return RequestResult{}, errs.New(code, err.Error())
	}
	return RequestResult{Reply: rep}, nil
}

// Delivery is one verified fleet message for fleet.subscribe.
type Delivery struct {
	Subject  string            `json:"subject"`
	From     string            `json:"from,omitempty"`
	Envelope envelope.Envelope `json:"envelope"`
}

// Subscribe is fleet.subscribe: verified messages of the given kinds (all when empty) until
// cancel is called. A subscriber that falls 256 messages behind loses the newest ones.
func (r *Runtime) Subscribe(kinds []string) (<-chan Delivery, func()) {
	want := map[string]bool{}
	for _, k := range kinds {
		want[k] = true
	}
	in := make(chan Delivery, 256)
	out := make(chan Delivery, 256)
	r.mu.Lock()
	id := r.nextSub
	r.nextSub++
	r.subs[id] = in
	r.mu.Unlock()
	stop := make(chan struct{})
	go func() {
		defer close(out)
		for {
			select {
			case <-stop:
				return
			case d := <-in:
				if len(want) == 0 || want[d.Envelope.Kind] {
					select {
					case out <- d:
					default:
					}
				}
			}
		}
	}()
	var once bool
	return out, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if !once {
			once = true
			delete(r.subs, id)
			close(stop)
		}
	}
}

// CodePeerAPICompiledIn is the doctor finding for a trellisd built with Tailscale's PeerAPI server
// (T073, spec 006 scenario 8): tsnet then listens on a random tailnet port.
const CodePeerAPICompiledIn = "peerapi_compiled_in"

// peerAPICompiled reports whether the PeerAPI server is compiled in; tests swap it.
var peerAPICompiled = tailnet.PeerAPIServerCompiled

// buildFindings are the doctor findings about how this binary was built, for either role.
func buildFindings() []netpolicy.Finding {
	if !peerAPICompiled() {
		return nil
	}
	return []netpolicy.Finding{{
		Code:    CodePeerAPICompiledIn,
		Message: "trellisd was built with Tailscale's PeerAPI server; tsnet opens a TCP listener on a random tailnet port, so this node is not listener-free",
		Fix:     tailnet.PeerAPIFix,
	}}
}

// Doctor runs netpolicy.Probe from this minion through its tailnet node (scenario 11): the
// overlord's ports 443, 4443, 4222 must answer, another overlord port and every other peer must
// be blocked. Each Finding carries its exact Fix. On an overlord it returns no probe findings.
// On either role it first reports peerapi_compiled_in when the binary still has the PeerAPI server.
func (r *Runtime) Doctor(ctx context.Context) ([]netpolicy.Finding, error) {
	found := buildFindings()
	if r.cfg.Role != realm.RoleMinion || r.node == nil {
		return found, nil
	}
	peer, ok := r.peer.Load().(tailnet.Peer)
	if !ok {
		return nil, errs.New(errs.EUnavailable, "fleetd: no overlord found yet; nothing to probe")
	}
	t := netpolicy.ProbeTargets{OverlordAddr: addrOf(peer), OtherOverlordPort: 8080, DialTimeout: 2 * time.Second}
	peers, err := r.node.Peers(ctx)
	if err != nil {
		return nil, err
	}
	for _, p := range peers {
		if p.NodeKey == peer.NodeKey || !p.Online {
			continue
		}
		if a, ok := p.Addr(); ok {
			t.OtherPeers = append(t.OtherPeers, netpolicy.PeerTarget{Name: p.Host, Addr: a.String()})
		}
	}
	probed, err := netpolicy.Probe(ctx, r.node.Dial, t)
	if err != nil {
		return nil, err
	}
	return append(found, probed...), nil
}
