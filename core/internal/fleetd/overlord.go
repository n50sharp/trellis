package fleetd

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/lannet"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/nousauth"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

// RealmStatus is realm.status: served on the overlord's front door (GET /v1/realm, the probe of
// design decision 8) and on the local core API.
type RealmStatus struct {
	Role      string `json:"role"`
	RealmID   string `json:"realm_id,omitempty"`
	RealmPub  string `json:"realm_pub,omitempty"`
	Epoch     int64  `json:"epoch"`
	State     string `json:"state"`
	NodeKey   string `json:"node_key,omitempty"`
	Host      string `json:"host,omitempty"`
	Addr      string `json:"addr,omitempty"`
	FrontURL  string `json:"front_url,omitempty"`  // https://<name>.<tailnet>.ts.net front door base; empty while https is off
	HTTPSNote string `json:"https_note,omitempty"` // one plain line for the owner when https is off

	Network         string `json:"network,omitempty"`          // NetworkLocal, or left out in a Tailscale group, like the next two
	LocalName       string `json:"local_name,omitempty"`       // <name>.local when the network knows this machine by it
	PageFingerprint string `json:"page_fingerprint,omitempty"` // SHA-256 of the page certificate served now
}

// NetworkLocal is the network field of a group on a plain local network (docs/v1.5.0/ax20-tailscale-optional.md D1).
const NetworkLocal = "local"

type overlordSide struct {
	srv *natsx.Server
	js  jetstream.JetStream

	ready    atomic.Bool // NATS, link and handlers are up: the front door may ensure streams
	ensureMu sync.Mutex
	syncMu   sync.Mutex
	mu       sync.Mutex
	streams  map[string]bool                // node id -> CMD/EVT streams ensured and EVT consumed
	senders  map[string][]ed25519.PublicKey // node id -> keys valid now (current first, then in grace)
	peers    map[string]RealmStatus         // last probe result by node key

	// Local group: callers refused at the NATS port, for want of a key or with a key of no machine of the group.
	links    *lannet.LinkListener
	unknown  atomic.Uint64
	reported uint64
}

func evtStream(id string) string { return "EVT_" + id }

func (r *Runtime) startOverlord(ctx context.Context) error {
	if r.lan, _ = r.node.(localNode); r.cfg.Local && r.lan == nil {
		return errs.New(errs.E_BAD_REQUEST, "fleetd: this node cannot serve a local group")
	}
	id, err := realm.CreateOnce(ctx, r.cfg.StateDir, r.cfg.LedgerNode, r.cfg.Ledger)
	if err != nil {
		return err
	}
	r.ident, r.ov = id, realm.NewOverlord(id, r.cfg.Ledger)
	if err := r.loadRealmKey(); err != nil {
		return err
	}
	if r.reg, err = registry.Open(r.cfg.StateDir); err != nil {
		return err
	}
	r.onClose(func() { _ = r.reg.Close() })
	r.ovd = &overlordSide{streams: map[string]bool{}, peers: map[string]RealmStatus{}}

	front, err := r.node.Listen("tcp", ":"+PortFrontDoor)
	if err != nil {
		return fmt.Errorf("fleetd: front door listen: %w", err)
	}
	r.serveFrontDoor(ctx, front, r.frontDoor()) // https + http redirect when the tailnet has certificates

	r.probe(ctx) // probe before start (K12)
	if _, err := r.ov.Start(ctx, r.cfg.ForceRealm); err != nil {
		return err
	}

	ln, err := r.node.Listen("tcp", ":"+PortNATS)
	if err != nil {
		return fmt.Errorf("fleetd: nats listen: %w", err)
	}
	if r.cfg.Local {
		r.ovd.links = r.lan.LinkListen(ln)
		ln = r.ovd.links
	}
	srv, err := natsx.Start(natsx.Config{
		StateDir: r.cfg.StateDir, Listener: ln,
		WhoIs: func(addr string) (string, []string, error) {
			p, err := r.node.WhoIs(context.Background(), addr)
			return p.NodeKey, p.Tags, err
		},
		Lookup: func(key string) (string, bool) {
			n, err := r.reg.Get(context.Background(), key)
			return n.NodeID, err == nil && n.State == registry.StateActive
		},
		OnReject: func(addr, reason string) {
			if r.cfg.Local && reason == natsx.RejectUnknown { // anybody can make a link key
				r.ovd.unknown.Add(1)
				return
			}
			r.rejected(&fleet.Rejection{Reason: fleet.ReasonImpostor, Sender: addr, PeerAddr: addr, Detail: "nats " + reason})
		},
		RequireCred: r.cfg.RequireCred, RealmPub: id.PublicKey(),
	})
	if err != nil {
		return err
	}
	r.onClose(srv.Shutdown)
	r.ovd.srv = srv
	nc, err := srv.Connect()
	if err != nil {
		return err
	}
	r.onClose(nc.Close)
	r.setNATS(nc)
	if r.ovd.js, err = jetstream.New(nc); err != nil {
		return err
	}
	tr := &natsTransport{nc: nc, js: r.ovd.js, from: func(subject string) string {
		if rest, ok := strings.CutPrefix(subject, "trellis.v1.m."); ok {
			id, _, _ := strings.Cut(rest, ".")
			return id
		}
		return ""
	}}
	link, err := fleet.NewLink(fleet.Config{
		Transport: tr, Sealer: sealFunc(id.Sealer()), NodeID: id.SenderID(), Realm: id.RealmID(),
		Epoch: id.Epoch, Pins: r.overlordPins, Dedupe: r.dedupe, Rejector: r.rejected,
	})
	if err != nil {
		return err
	}
	r.linkp.Store(link)
	if err := r.attach(r.Link(), r.overlordGate); err != nil {
		return err
	}
	r.OnKind("cred.renew", r.onCredRenew)
	r.OnKind("key.rotate", r.onKeyRotate)
	if err := r.serveReplication(); err != nil {
		return err
	}
	if r.cfg.Heartbeat != nil { // before any consumer starts
		r.cfg.Heartbeat(ctx, r, realm.RoleOverlord)
	}
	if _, err := r.Link().Listen("trellis.v1.m.*.req.>"); err != nil {
		return err
	}
	r.syncNodes(ctx)
	r.ovd.ready.Store(true)
	nousOn := r.startNousRefresh(ctx)
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		t, sw := time.NewTicker(r.cfg.ProbeEvery), time.NewTicker(sweepEvery)
		defer t.Stop()
		defer sw.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if r.cfg.Local {
					r.refreshLocal(ctx)
					r.reportRefused()
				}
				r.probe(ctx)
				r.syncNodes(ctx)
				if !nousOn { // the vault may come up after the overlord (trellisd serve wires it)
					nousOn = r.startNousRefresh(ctx)
				}
			case <-sw.C:
				r.sweep(ctx)
			}
		}
	}()
	return nil
}

// reportRefused writes one event, at most one a minute, for all callers refused at the NATS port since the last one.
func (r *Runtime) reportRefused() {
	n := r.ovd.links.Refused() + r.ovd.unknown.Load()
	if n > r.ovd.reported && r.oncePerMinute() {
		r.rejected(&fleet.Rejection{Reason: fleet.ReasonImpostor,
			Detail: fmt.Sprintf("%d callers with no key of a machine of this group refused at port %s", n-r.ovd.reported, PortNATS)})
		r.ovd.reported = n
	}
}

// startNousRefresh attaches the Nous token refresher to the overlord's sign-in manager
// once the vault is up. It runs only on the overlord (minions get the current token from it) and only while
// signed in: a later sign-in starts it. One refresher per core; the claim file in the state dir keeps a second core
// on the same state dir from refreshing at the same time (refresh tokens are single use).
func (r *Runtime) startNousRefresh(ctx context.Context) bool {
	b := providerBackend.Load()
	if b == nil || b.Vault == nil {
		return false
	}
	m := r.nousManager()
	if m.Refresher() != nil {
		return true
	}
	rf := &nousauth.Refresher{
		Vault: b.Vault, PortalURL: m.PortalURL, HTTP: m.HTTP, Logf: r.cfg.Logf,
		ClientID:  func() string { return nousauth.ClientIDFromConfig(r.canvas().ConfigPath) },
		ClaimPath: filepath.Join(r.cfg.StateDir, "nous-refresh.claim"),
	}
	m.SetRefresher(rf)
	rf.Start(ctx)
	return true
}

type sealFunc realm.SealFunc

func (f sealFunc) Seal(e envelope.Envelope) (envelope.Envelope, error) { return f(e) }

// overlordPins accepts minion messages signed by registered node keys (sender = node id) and
// the realm key itself.
func (r *Runtime) overlordPins() envelope.Pins {
	r.ovd.mu.Lock()
	sets := r.ovd.senders // replaced whole by syncNodes, never mutated
	r.ovd.mu.Unlock()
	return defaultPins(envelope.Pins{Realm: r.ident.RealmID(), SenderKeySets: sets,
		Senders: map[string]ed25519.PublicKey{r.ident.SenderID(): r.ident.PublicKey()}})
}

// syncNodes refreshes the sender keys from the registry and ensures CMD_<id> and EVT_<id> (with
// a consumer feeding the link) for every active node.
func (r *Runtime) syncNodes(ctx context.Context) {
	r.ovd.syncMu.Lock()
	defer r.ovd.syncMu.Unlock()
	nodes, err := r.reg.List(ctx)
	if err != nil {
		r.cfg.Logf("fleetd: registry list: %v", err)
		return
	}
	senders := map[string][]ed25519.PublicKey{}
	for _, n := range nodes {
		if n.State != registry.StateActive {
			continue
		}
		keys, err := r.reg.ActiveKeys(ctx, n.NodeID)
		if err != nil || len(keys) == 0 {
			keys = []string{n.NodePub}
		}
		for _, k := range keys {
			if pub, err := hex.DecodeString(k); err == nil && len(pub) == ed25519.PublicKeySize {
				senders[n.NodeID] = append(senders[n.NodeID], pub)
			}
		}
		if err := r.ensureNode(ctx, n.NodeID); err != nil {
			r.cfg.Logf("fleetd: streams for %s: %v", n.NodeID, err)
		}
	}
	r.ovd.mu.Lock()
	r.ovd.senders = senders
	r.ovd.mu.Unlock()
}

func (r *Runtime) ensureNode(ctx context.Context, id string) error {
	r.ovd.ensureMu.Lock()
	defer r.ovd.ensureMu.Unlock()
	r.ovd.mu.Lock()
	done := r.ovd.streams[id]
	r.ovd.mu.Unlock()
	if done || !natsx.ValidNodeID(id) {
		return nil
	}
	if _, err := r.ovd.srv.EnsureMinionStream(ctx, id); err != nil {
		return err
	}
	js := r.ovd.js
	if _, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name: evtStream(id), Subjects: evtSubjects(id), Storage: jetstream.FileStorage,
		Retention: jetstream.WorkQueuePolicy, Duplicates: natsx.DuplicateWindow, MaxAge: natsx.CmdMaxAge,
	}); err != nil {
		return err
	}
	cons, err := js.CreateOrUpdateConsumer(ctx, evtStream(id), jetstream.ConsumerConfig{
		Durable: "overlord", AckPolicy: jetstream.AckExplicitPolicy, AckWait: natsx.CmdAckWait,
	})
	if err != nil {
		return err
	}
	tr := &natsTransport{js: js, durable: func(string) (jetstream.Consumer, string) { return cons, id }}
	sub, err := tr.Subscribe(natsx.EvtSubject(id, ">"), r.Link().Deliver)
	if err != nil {
		return err
	}
	r.onClose(func() { _ = sub.Unsubscribe() })
	r.ovd.mu.Lock()
	r.ovd.streams[id] = true
	r.ovd.mu.Unlock()
	return nil
}

// frontDoor serves the overlord's tsnet :4443 realm API.
func (r *Runtime) frontDoor() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/realm", func(w http.ResponseWriter, q *http.Request) {
		if r.cfg.Local { // machines only: a browser on a local network may be anybody's
			if _, err := r.node.WhoIs(q.Context(), q.RemoteAddr); err != nil {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": errs.E_FORBIDDEN})
				return
			}
		}
		writeJSON(w, http.StatusOK, r.RealmStatus())
	})
	// GET /v1/node tells a registered minion its node id (WhoIs on the connection, K13).
	mux.HandleFunc("GET /v1/node", func(w http.ResponseWriter, q *http.Request) {
		p, err := r.node.WhoIs(q.Context(), q.RemoteAddr)
		if err != nil {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": errs.E_FORBIDDEN})
			return
		}
		n, err := r.reg.Get(q.Context(), p.NodeKey)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": errs.E_NOT_FOUND})
			return
		}
		if n.State != registry.StateActive { // quarantined, pending or revoked: tell the state and reason
			writeJSON(w, http.StatusForbidden, map[string]string{"error": errs.E_FORBIDDEN, "node_id": n.NodeID,
				"state": n.State, "reason": n.StateReason})
			return
		}
		if !r.ovd.ready.Load() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": errs.E_UNAVAILABLE})
			return
		}
		if err := r.ensureNode(q.Context(), n.NodeID); err != nil {
			r.cfg.Logf("fleetd: streams for %s: %v", n.NodeID, err)
		}
		r.syncNodes(q.Context())
		writeJSON(w, http.StatusOK, map[string]any{"node_id": n.NodeID, "state": n.State, "scopes": n.Scopes})
	})
	mux.HandleFunc("POST /v1/join", r.handleJoin)
	mux.HandleFunc("GET /get/{file...}", r.handleGet)
	r.canvasRoutes(mux)  // canvas.go
	r.missionRoutes(mux) // mission.go
	r.stopRoutes(mux)    // frontdoor_stop.go
	r.policyRoutes(mux)  // policy_push.go
	r.setupRoutes(mux)   // frontdoor_setup.go
	r.restartRoutes(mux) // frontdoor_restart.go
	return mux
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// RealmStatus returns this node's realm view.
func (r *Runtime) RealmStatus() RealmStatus {
	st := RealmStatus{Role: string(r.cfg.Role), FrontURL: r.FrontURL(), HTTPSNote: r.HTTPSNote()}
	if r.node != nil {
		self := r.node.Self()
		st.NodeKey, st.Host, st.Addr = self.NodeKey, self.Host, addrOf(self)
	}
	if r.cfg.Local {
		st.Network = NetworkLocal
		if r.cfg.PageCert != nil {
			st.PageFingerprint = r.cfg.PageCert.PageFingerprint()
		}
		r.ftls.mu.Lock()
		st.LocalName = r.ftls.local
		r.ftls.mu.Unlock()
	}
	if r.ident != nil {
		st.RealmID, st.RealmPub, st.Epoch = r.ident.RealmID(), hex.EncodeToString(r.ident.PublicKey()), r.ident.Epoch()
		st.State = string(r.ov.State())
		return st
	}
	if ps := r.pins.Load(); ps != nil {
		p := ps.Pin()
		st.RealmID, st.RealmPub, st.Epoch = p.RealmID, p.RealmPub, ps.Highest()
	}
	st.State = r.minionState()
	return st
}

// probe asks every other tag:trellis-overlord peer for its realm status concurrently and feeds the
// state machine (design decision 8). A peer that does not answer is skipped.
func (r *Runtime) probe(ctx context.Context) {
	peers, err := r.node.Peers(ctx)
	if err != nil {
		r.cfg.Logf("fleetd: probe peers: %v", err)
		return
	}
	self := r.node.Self().NodeKey
	var cands []tailnet.Peer
	for _, p := range peers {
		if p.Online && p.NodeKey != self && p.HasTag(tailnet.TagOverlord) {
			cands = append(cands, p)
		}
	}
	if len(cands) == 0 {
		return
	}
	results := make([]RealmStatus, len(cands))
	ok := make([]bool, len(cands))
	var wg sync.WaitGroup
	for i, p := range cands {
		wg.Add(1)
		go func(idx int, peer tailnet.Peer) {
			defer wg.Done()
			st, err := r.fetchRealm(ctx, peer)
			if err == nil {
				results[idx] = st
				ok[idx] = true
			}
		}(i, p)
	}
	wg.Wait()
	for i, p := range cands {
		if !ok[i] {
			continue
		}
		st := results[i]
		r.ovd.mu.Lock()
		r.ovd.peers[p.NodeKey] = st
		r.ovd.mu.Unlock()
		if _, err := r.ov.Observe(ctx, realm.PeerStatus{NodeID: p.NodeKey, RealmID: st.RealmID, Epoch: st.Epoch,
			Active: st.State == string(realm.StateActive)}); err != nil {
			r.cfg.Logf("fleetd: observe %s: %v", p.NodeKey, err)
		}
	}
}

// fetchRealm GETs /v1/realm from peer p's front door over the tailnet.
func (r *Runtime) fetchRealm(ctx context.Context, p tailnet.Peer) (RealmStatus, error) {
	var st RealmStatus
	return st, r.getJSON(ctx, p, "/v1/realm", &st)
}

func (r *Runtime) getJSON(ctx context.Context, p tailnet.Peer, path string, out any) error {
	addr, ok := p.Addr()
	if !ok {
		return errs.New(errs.E_UNAVAILABLE, "fleetd: peer has no address")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cl := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return r.node.Dial(ctx, "tcp", net.JoinHostPort(addr.String(), PortFrontDoor))
	}, DisableKeepAlives: true}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+net.JoinHostPort(addr.String(), PortFrontDoor)+path, nil)
	if err != nil {
		return err
	}
	resp, err := cl.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("fleetd: %s %s: HTTP %d", p.Host, path, resp.StatusCode))
	}
	return json.NewDecoder(http.MaxBytesReader(nil, resp.Body, 64<<10)).Decode(out)
}

// Promote is `trellisd realm promote` on a running overlord: bump the epoch, become active and
// announce the new epoch on sys.realm.
func (r *Runtime) Promote(ctx context.Context) (RealmStatus, error) {
	if r.ov == nil {
		return RealmStatus{}, errs.New(errs.E_CONFLICT, "fleetd: realm promote runs on an overlord")
	}
	epoch, err := r.ov.Promote(ctx)
	if err != nil {
		return RealmStatus{}, err
	}
	if r.Link() != nil {
		if err := r.Link().Broadcast("realm.announce", map[string]any{"realm_id": r.ident.RealmID(), "epoch": epoch,
			"node_key": r.node.Self().NodeKey, "ts": time.Now().UTC().Format(time.RFC3339)}); err != nil {
			r.cfg.Logf("fleetd: announce epoch %d: %v", epoch, err)
		}
	}
	return r.RealmStatus(), nil
}

var errNotActive = errors.New("fleetd: this overlord is not active (standby, demoted or refused)")
