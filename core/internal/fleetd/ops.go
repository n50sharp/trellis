package fleetd

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/heartbeat"
	"trellis.dev/core/internal/netpolicy"
	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
	"trellis.dev/core/internal/vault"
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
	Health       []heartbeat.NodeState `json:"health,omitempty"`         // overlord: heartbeat tracker
	LeaseExpires time.Time             `json:"lease_expires,omitzero"`   // minion: end of the current lease
	Orphan       bool                  `json:"orphan,omitempty"`         // minion: no valid lease for 2 x lease_s
	Degraded     []audit.Health        `json:"degraded,omitempty"`       // conditions in force {what, since, detail}: lease, policy
	NotConnected string                `json:"not_connected,omitempty"`  // minion: plain-words reason it has not joined the tailnet
	Nous         *NousStatus           `json:"nous,omitempty"`           // cached Nous state + owner-facing line, never a token
	Network      string                `json:"network,omitempty"`        // NetworkLocal, or left out in a Tailscale group, like the next two
	OverlordAddr string                `json:"overlord_addr,omitempty"`  // local minion: the main machine's address, from the pin
	OverlordHost string                `json:"overlord_host,omitempty"`  // local minion: the main machine's name, from the pin
}

// NousStatus is the plain Nous status on fleet.status: state + owner-facing line, never a token.
type NousStatus struct {
	State string `json:"state"`
	Line  string `json:"line"`
}

// Status returns fleet.status.
func (r *Runtime) Status(ctx context.Context) (Status, error) {
	rs := r.RealmStatus()
	st := Status{Role: rs.Role, RealmID: rs.RealmID, Epoch: rs.Epoch, State: rs.State, NodeKey: rs.NodeKey, Link: "down", Network: rs.Network}
	r.fillStatus(&st) // fields from hooks.go; sets only lease_expires, orphan, degraded
	r.fillNous(&st)   // Nous lines into degraded[]; memory only, the background watch fills it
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
	if ps := r.pins.Load(); r.cfg.Local && ps != nil {
		st.OverlordAddr, st.OverlordHost = ps.Pin().OverlordAddr, ps.Pin().OverlordHost
	}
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
// overlord, the target node's scopes for every principal.
func (r *Runtime) checkSend(principal string, p SendParams) (fleet.KindSpec, error) {
	spec, ok := fleet.DefaultKinds().Lookup(p.Kind)
	if !ok {
		return spec, errs.New(errs.E_BAD_REQUEST, "fleetd: unknown kind "+p.Kind)
	}
	if principal != "admin" && spec.Origin != fleet.OriginX {
		return spec, errs.New(errs.E_FORBIDDEN, "fleetd: kind "+p.Kind+" is core-only (origin C)")
	}
	if r.Link() == nil {
		return spec, errs.New(errs.E_UNAVAILABLE, "fleetd: link not ready")
	}
	if r.ov != nil && !r.ov.Active() {
		return spec, errs.New(errs.E_CONFLICT, errNotActive.Error())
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
			return SendResult{}, errs.New(errs.E_FORBIDDEN, "fleetd: a minion sends only M2O kinds")
		}
		seq, err := r.Link().Queue(r.outbox, p.Kind, p.Payload)
		if err != nil {
			return SendResult{}, errs.New(errs.E_BAD_REQUEST, err.Error())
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
		err = errs.New(errs.E_FORBIDDEN, "fleetd: the overlord does not send "+spec.Direction+" kinds")
	}
	if err != nil {
		return SendResult{}, err
	}
	env, err := r.Link().Seal(p.Kind, p.Payload, "")
	if err != nil {
		return SendResult{}, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	if err := r.Link().PublishEnvelope(subject, env); err != nil {
		return SendResult{}, errs.New(errs.E_UNAVAILABLE, err.Error())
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
		code := errs.E_UNAVAILABLE
		if err == fleet.ErrTimeout {
			code = errs.E_TIMEOUT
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

// SubscriberCount is the number of fleet.subscribe subscribers right now (for trellisd's periodic 'mem' line).
func (r *Runtime) SubscriberCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.subs)
}

// MaxSubscribers is the most fleet.subscribe streams one runtime serves at once: the 65th is refused
// with E_UNAVAILABLE instead of growing memory without bound.
const MaxSubscribers = 64

// Queue depths of one fleet.subscribe stream: in is only the hand-off from the link's fan-out (which never
// blocks), out is what the client can fall behind by before it loses the newest messages.
const (
	subInDepth  = 16
	subOutDepth = 64
)

// Subscribe is fleet.subscribe without the cap error: when MaxSubscribers streams are open it returns a closed
// channel. The API uses SubscribeCapped to refuse the 65th with E_UNAVAILABLE.
func (r *Runtime) Subscribe(kinds []string) (<-chan Delivery, func()) {
	ch, cancel, err := r.SubscribeCapped(kinds)
	if err != nil {
		closed := make(chan Delivery)
		close(closed)
		return closed, func() {}
	}
	return ch, cancel
}

// SubscribeCapped is fleet.subscribe: verified messages of the given kinds (all when empty) until cancel is
// called. A subscriber that falls 64 messages behind loses the newest ones; the 65th open stream gets E_UNAVAILABLE.
func (r *Runtime) SubscribeCapped(kinds []string) (<-chan Delivery, func(), error) {
	want := map[string]bool{}
	for _, k := range kinds {
		want[k] = true
	}
	in := make(chan Delivery, subInDepth)
	out := make(chan Delivery, subOutDepth)
	r.mu.Lock()
	if len(r.subs) >= MaxSubscribers {
		r.mu.Unlock()
		return nil, nil, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("fleet: %d fleet streams are already open; close one and try again", MaxSubscribers))
	}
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
	}, nil
}

// CodePeerAPICompiledIn is the doctor finding for a trellisd built with Tailscale's PeerAPI server: tsnet then listens on a random tailnet port.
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
// All three are about Tailscale: a group on a local network runs none of them.
func (r *Runtime) Doctor(ctx context.Context) ([]netpolicy.Finding, error) {
	if r.cfg.Local {
		return nil, nil
	}
	found := buildFindings()
	if r.cfg.Role != realm.RoleMinion || r.node == nil {
		return found, nil
	}
	peer, ok := r.peer.Load().(tailnet.Peer)
	if !ok {
		return nil, errs.New(errs.E_UNAVAILABLE, "fleetd: no overlord found yet; nothing to probe")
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

// Nous lines of fleet.status (design docs/78-v110-design.md section 6: nothing slows a
// reply). fillNous reads only the cache; the watch, started once per runtime on the first fleet.status read and
// ended at Close, runs every nousStatusEvery and at each Nous token change:
//   - overlord: nousauth.Fallback.Check (dead sign-in or the owner's core.toml [nous] auth = "api_key" -> the owner's
//     key into the egress secret and the push to minions, or agents stopped without one), then nousauth.OverlordReport;
//   - minion: nousauth.MinionReport (the pushed key, signed in, or "waiting for the overlord");
//   - both: the Nous plan window from this node's ledger (nousauth.PlanWatch).
// The plain lines go to degraded[] (what "nous" / "nous_plan"), which the Machines page, trellisd status and the
// Welcome page show. fleet.status keeps its shape: a typed nous field would change schema/v1/core-api.json.

// nousStatusEvery is how often the watch passes without a token change (tests shorten it).
var nousStatusEvery = 30 * time.Second

var nousStatusWatches sync.Map // *Runtime -> *nousStatusWatch

type nousStatusWatch struct {
	every time.Duration
	plan  nousauth.PlanWatch

	mu    sync.Mutex
	rep   *nousauth.Report
	since map[string]time.Time // degraded line -> first seen
}

// nousWatch returns this runtime's watch, starting it on first use.
func (r *Runtime) nousWatch() *nousStatusWatch {
	if w, ok := nousStatusWatches.Load(r); ok {
		return w.(*nousStatusWatch)
	}
	w := &nousStatusWatch{every: nousStatusEvery, since: map[string]time.Time{}}
	if q, ok := r.cfg.Ledger.(nousauth.LedgerQuery); ok {
		w.plan.Ledger = q
	}
	if got, loaded := nousStatusWatches.LoadOrStore(r, w); loaded {
		return got.(*nousStatusWatch)
	}
	ctx := r.nousCtx()
	r.onClose(func() { nousStatusWatches.Delete(r) })
	go r.nousStatusLoop(ctx, w)
	return w
}

func (r *Runtime) nousStatusLoop(ctx context.Context, w *nousStatusWatch) {
	for ctx.Err() == nil {
		v := r.nousVault()
		var changed <-chan struct{}
		if v != nil {
			changed = nousauth.Changed(v) // before the pass, so no change is missed
		}
		r.nousStatusPass(ctx, w, v)
		t := time.NewTimer(w.every)
		select {
		case <-ctx.Done():
		case <-changed:
		case <-t.C:
		}
		t.Stop()
	}
}

func (r *Runtime) logf(format string, args ...any) {
	if r.cfg.Logf != nil {
		r.cfg.Logf(format, args...)
	}
}

func (r *Runtime) nousStatusPass(ctx context.Context, w *nousStatusWatch, v *vault.Vault) {
	now := time.Now()
	if err := w.plan.Scan(ctx, now); err != nil && ctx.Err() == nil {
		r.logf("fleetd: Nous plan limit: %v", err)
	}
	var rep *nousauth.Report
	if r.cfg.Role == realm.RoleMinion {
		rep = nousauth.MinionReport(v, now)
	} else if v != nil {
		mode := nousauth.ModeFromConfig(r.canvas().ConfigPath)
		m := r.nousManager()
		fb := nousauth.Fallback{Vault: v, Refresher: m.Refresher, Mode: func() string { return mode }}
		switch st, err := fb.Check(); {
		case err != nil:
			r.logf("fleetd: Nous API key fallback: %v", err)
		case st == nousauth.StateFallback:
			r.logf("fleetd: %s", nousauth.FallbackMessage)
		case st == nousauth.StateStopped:
			r.logf("fleetd: %s", nousauth.NoKeyMessage)
		}
		rfState := ""
		if rf := m.Refresher(); rf != nil {
			rfState, _ = rf.State()
		}
		rep = nousauth.OverlordReport(v, mode, rfState)
	}
	if until, ok := w.plan.Active(now); ok {
		rep = rep.WithPlan(until)
	}
	w.mu.Lock()
	w.rep = rep
	w.mu.Unlock()
}

// report is a copy of the cached Nous report (nil when nothing about Nous is recorded).
func (w *nousStatusWatch) report() *nousauth.Report {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.rep == nil {
		return nil
	}
	rep := *w.rep
	return &rep
}

// fillNous puts the cached Nous status (including signed_in) into st.Nous and degraded lines into st.Degraded (no vault, file or ledger read here).
func (r *Runtime) fillNous(st *Status) {
	w := r.nousWatch()
	w.mu.Lock()
	defer w.mu.Unlock()
	next := map[string]time.Time{} // a line keeps its first-seen time while it stays the same
	defer func() { w.since = next }()
	st.Nous = nousStatusForRole(r.cfg.Role, w.rep)
	if w.rep == nil {
		return
	}
	rep := *w.rep
	now := time.Now()
	for _, l := range [][2]string{{"nous", rep.Message}, {"nous_plan", rep.PlanLimit}} {
		if l[1] == "" || (l[0] == "nous" && rep.State == nousauth.StateSignedIn) {
			continue
		}
		key := l[0] + "|" + l[1]
		since, ok := w.since[key]
		if !ok {
			since = now
		}
		next[key] = since
		st.Degraded = append(st.Degraded, audit.Health{What: l[0], Since: stamp(since), Detail: l[1]})
	}
}

func nousStatusForRole(role realm.Role, rep *nousauth.Report) *NousStatus {
	if role == realm.RoleMinion {
		if rep == nil {
			return &NousStatus{State: nousauth.StateSignedOut, Line: "Not signed in; sign in on the overlord"}
		}
		switch rep.State {
		case nousauth.StateSignedIn:
			return &NousStatus{State: nousauth.StateSignedIn, Line: "Signed in through the overlord"}
		case nousauth.StateWaiting, nousauth.StateExpired:
			return &NousStatus{State: nousauth.StateWaiting, Line: "Waiting for the overlord"}
		case nousauth.StateFallback:
			return &NousStatus{State: nousauth.StateFallback, Line: "Using the API key"}
		case nousauth.StateSignedOut, "":
			return &NousStatus{State: nousauth.StateSignedOut, Line: "Not signed in; sign in on the overlord"}
		default:
			line := rep.Message
			if line == "" {
				line = rep.PlanLimit
			}
			return &NousStatus{State: rep.State, Line: line}
		}
	}
	if rep == nil {
		return nil
	}
	line := rep.Message
	if line == "" {
		switch rep.State {
		case nousauth.StateSignedIn:
			line = "Signed in with Nous"
		case nousauth.StateSignedOut:
			line = "Not signed in"
		default:
			line = rep.PlanLimit
		}
	}
	return &NousStatus{State: rep.State, Line: line}
}
