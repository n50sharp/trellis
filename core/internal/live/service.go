package live

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/realm"
)

const (
	PaneBufferCap   = 64
	DefaultTimeout  = 5 * time.Second
	DefaultPaneIdle = 5 * time.Second
	DefaultMaxPanes = 1024
)

// Bus is the plain-NATS transport used by Service (*nats.Conn or test double).
type Bus interface {
	Connected() bool
	PublishMsg(m *nats.Msg) error
	RequestMsg(ctx context.Context, m *nats.Msg) (*nats.Msg, error)
	Subscribe(subj string, cb nats.MsgHandler) (*nats.Subscription, error)
	FlushTimeout(d time.Duration) error
}

type natsBus struct{ nc *nats.Conn }

func (b natsBus) Connected() bool              { return b.nc != nil && b.nc.IsConnected() }
func (b natsBus) PublishMsg(m *nats.Msg) error { return b.nc.PublishMsg(m) }
func (b natsBus) RequestMsg(ctx context.Context, m *nats.Msg) (*nats.Msg, error) {
	return b.nc.RequestMsgWithContext(ctx, m)
}
func (b natsBus) Subscribe(s string, cb nats.MsgHandler) (*nats.Subscription, error) {
	return b.nc.Subscribe(s, cb)
}
func (b natsBus) FlushTimeout(d time.Duration) error { return b.nc.FlushTimeout(d) }

// Config configures a live Service for minion or overlord.
type Config struct {
	Role, NodeID, Realm string
	Epoch               func() int64
	NodeKey, RealmKey   ed25519.PrivateKey
	// Node, when set, is asked for the fleet identity each time it is needed (a minion that joined quarantined only
	// learns its fleet node id and key once the owner approves it, long after the service started). A non-empty id
	// with a full-size key wins over NodeID and NodeKey.
	Node     func() (string, ed25519.PrivateKey)
	Pins     func() envelope.Pins
	Conn     *nats.Conn
	Bus      Bus
	Now      func() time.Time
	PaneIdle time.Duration
	MaxPanes int
	Logf     func(string, ...any) // optional: dropped messages (verify failures) for diagnosis
	// Approve decides a broker approval on this node for a live.lease op decide_approval (the overlord canvas forwards
	// decisions here); it returns the ticket JSON, or an *errs.Error. nil = this node answers none.
	Approve func(ctx context.Context, approver, id string, approve bool, reason string) ([]byte, error)
}

type pendingReply struct {
	replyTo, paneID string
	expires         time.Time
	local           chan []byte // in-process request (requestLocal): the reply goes here, not onto NATS
}

// MaxSubscribers is the most live.subscribe streams one service serves at once: the 65th is refused
// with E_UNAVAILABLE instead of growing memory without bound.
const MaxSubscribers = 64

// Per-subscriber queue depths. Only the newest frame matters, so frames keep 8 and drop the oldest;
// every other kind keeps 64 and drops the newest when full (a lease or input must not be lost to a later one).
const (
	frameQueueDepth = 8
	otherQueueDepth = 64
)

// subscriber holds the pending messages of one live.subscribe stream in a small bounded queue; a pump
// goroutine hands them to out one at a time, so a reader that stopped reading pins at most the queue
// (8 frames + 64 others) and the one message in flight.
type subscriber struct {
	kinds map[string]bool
	out   chan Message

	mu     sync.Mutex
	q      []Message
	frames int // how many of q are live.frame
	wake   chan struct{}
	done   chan struct{}
	once   sync.Once
}

func newSubscriber(kinds map[string]bool) *subscriber {
	sub := &subscriber{kinds: kinds, out: make(chan Message), wake: make(chan struct{}, 1), done: make(chan struct{})}
	go sub.pump()
	return sub
}

// offer queues m without blocking; false means m was dropped (a non-frame kind with its queue full).
func (sub *subscriber) offer(m Message) bool {
	sub.mu.Lock()
	defer sub.mu.Unlock()
	if m.Header.Kind == "live.frame" {
		if sub.frames >= frameQueueDepth {
			for i := range sub.q {
				if sub.q[i].Header.Kind == "live.frame" {
					sub.removeAt(i)
					break
				}
			}
		}
		sub.frames++
	} else if len(sub.q)-sub.frames >= otherQueueDepth {
		return false
	}
	sub.q = append(sub.q, m)
	select {
	case sub.wake <- struct{}{}:
	default:
	}
	return true
}

// removeAt drops q[i] and releases its body for the GC. The caller holds sub.mu.
func (sub *subscriber) removeAt(i int) {
	if sub.q[i].Header.Kind == "live.frame" {
		sub.frames--
	}
	n := copy(sub.q[i:], sub.q[i+1:])
	sub.q[i+n] = Message{}
	sub.q = sub.q[:i+n]
}

func (sub *subscriber) pump() {
	defer close(sub.out)
	for {
		sub.mu.Lock()
		if len(sub.q) == 0 {
			sub.mu.Unlock()
			select {
			case <-sub.wake:
				continue
			case <-sub.done:
				return
			}
		}
		m := sub.q[0]
		sub.removeAt(0)
		sub.mu.Unlock()
		select {
		case sub.out <- m:
		case <-sub.done:
			return
		}
	}
}

func (sub *subscriber) stop() { sub.once.Do(func() { close(sub.done) }) }

type paneQueue struct {
	mu    sync.Mutex
	wake  chan struct{}
	items []*nats.Msg
}

// Service implements live.publish, live.subscribe, live.reply and Request over plain NATS.
type Service struct {
	cfg      Config
	dropLogs atomic.Int64
	verifier *Verifier
	kinds    *fleet.Kinds
	stop     chan struct{}

	busMu     sync.RWMutex
	bus       Bus
	mu        sync.Mutex
	closed    bool
	pubSeq    map[seqKey]int64
	seqFloor  int64
	maxPubSeq int64
	panes     map[string]*paneQueue
	natsSub   []*nats.Subscription
	subs      map[int]*subscriber
	nextSub   int
	pending   map[string]pendingReply
	wg        sync.WaitGroup
}

// New constructs a live Service.
func New(cfg Config) (*Service, error) {
	if cfg.Realm == "" || cfg.Epoch == nil || cfg.Pins == nil {
		return nil, errs.New(errs.E_BAD_REQUEST, "live: realm, epoch and pins are required")
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	b := cfg.Bus
	if b == nil && cfg.Conn != nil {
		b = natsBus{cfg.Conn}
	}
	return &Service{
		cfg: cfg, verifier: NewVerifier(cfg.Pins), kinds: fleet.DefaultKinds(), stop: make(chan struct{}),
		bus: b, pubSeq: map[seqKey]int64{}, panes: map[string]*paneQueue{}, subs: map[int]*subscriber{},
		pending: map[string]pendingReply{},
	}, nil
}

func (s *Service) Verifier() *Verifier { return s.verifier }

// ActivePanes returns the number of active per-pane publisher queues.
func (s *Service) ActivePanes() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.panes)
}

func (s *Service) maxPanes() int {
	if s.cfg.MaxPanes > 0 {
		return s.cfg.MaxPanes
	}
	return DefaultMaxPanes
}

func (s *Service) SetConn(nc *nats.Conn) {
	if nc == nil {
		s.SetBus(nil)
		return
	}
	s.SetBus(natsBus{nc})
}

func (s *Service) SetBus(b Bus) {
	s.busMu.Lock()
	s.bus = b
	s.busMu.Unlock()
	s.mu.Lock()
	for _, sub := range s.natsSub {
		if sub != nil {
			_ = sub.Unsubscribe()
		}
	}
	s.natsSub = nil
	need := len(s.subs) > 0 && !s.closed
	s.mu.Unlock()
	if need && b != nil && b.Connected() {
		_ = s.ensureNATS(b)
	}
}

func (s *Service) getBus() Bus {
	s.busMu.RLock()
	defer s.busMu.RUnlock()
	return s.bus
}

// Close stops all per-pane publisher workers and NATS subscriptions.
func (s *Service) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	close(s.stop)
	for _, sub := range s.natsSub {
		if sub != nil {
			_ = sub.Unsubscribe()
		}
	}
	s.natsSub = nil
	for id, sub := range s.subs {
		sub.stop()
		delete(s.subs, id)
	}
	s.mu.Unlock()
	s.wg.Wait()
}

// Publish fills realm, epoch, sender, seq, signs and queues h+body on plain NATS.
// Returns dropped=true when the link is down or the 64-message per-pane buffer is full (newest wins).
func (s *Service) Publish(_ context.Context, targetNode string, h Header, body []byte) (bool, error) {
	spec, ok := s.kinds.Lookup(h.Kind)
	if !ok || !strings.HasPrefix(h.Kind, "live.") {
		return false, errs.New(errs.E_BAD_REQUEST, "live: unknown kind "+h.Kind)
	}
	want := map[string]string{fleet.OriginC: envelope.OriginCore, fleet.OriginX: envelope.OriginAux}[spec.Origin]
	if h.Origin == "" {
		h.Origin = want
	} else if h.Origin != want {
		return false, errs.New(errs.E_FORBIDDEN, fmt.Sprintf("live: kind %s requires origin %s", h.Kind, want))
	}
	if s.cfg.Role == "overlord" {
		if self, _ := s.self(); self != "" && (spec.Direction == fleet.DirM2O || targetNode == self) {
			return s.publishLocal(self, h, body)
		}
	}
	key, sender, err := s.signerFor(h.Origin, spec.Direction)
	if err != nil {
		return false, err
	}
	nodeID := targetNode
	if self, _ := s.self(); spec.Direction == fleet.DirM2O && self != "" {
		nodeID = self
	}
	subj, err := SubjectFor(h.Kind, nodeID, h.PaneID)
	if err != nil {
		return false, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	b := s.getBus()
	if b == nil || !b.Connected() {
		return true, nil
	}
	msg, err := s.buildMsg(subj, h, body, key, sender)
	if err != nil {
		return false, err
	}
	paneKey := h.PaneID
	if paneKey == "" {
		paneKey = nodeID
	}
	return s.enqueue(paneKey, msg), nil
}

// publishLocal delivers a message from or to a pane hosted on this overlord straight to its own subscribers: the
// publisher and the subscriber are the same process, so nothing is signed or put on NATS.
func (s *Service) publishLocal(self string, h Header, body []byte) (bool, error) {
	if h.BodyType == "application/json" && len(body) > 0 {
		canon, err := envelope.Canonical(body)
		if err != nil {
			return false, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("live: invalid JSON body: %v", err))
		}
		body = canon
	}
	if len(body) > MaxBodyBytes {
		return false, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("live: body %d bytes exceeds %d", len(body), MaxBodyBytes))
	}
	subj, err := SubjectFor(h.Kind, self, h.PaneID)
	if err != nil {
		return false, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	h.V, h.Realm, h.Epoch, h.Sender = Version, s.cfg.Realm, s.cfg.Epoch(), self
	if h.TS == "" {
		h.TS = s.cfg.Now().UTC().Format(time.RFC3339Nano)
	}
	h.BodyLen, h.BodySHA256 = len(body), BodySHA256(body)
	msg := Message{Subject: subj, From: self, Header: h, Body: append([]byte(nil), body...)}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return true, nil
	}
	for _, sub := range s.subs {
		if len(sub.kinds) == 0 || sub.kinds[h.Kind] {
			sub.offer(msg)
		}
	}
	return false, nil
}

// self is this node's live identity: Config.Node when it has one, else NodeID and NodeKey.
func (s *Service) self() (string, ed25519.PrivateKey) {
	if s.cfg.Node != nil {
		if id, k := s.cfg.Node(); id != "" && len(k) == ed25519.PrivateKeySize {
			return id, k
		}
	}
	return s.cfg.NodeID, s.cfg.NodeKey
}

func (s *Service) signerFor(origin, direction string) (ed25519.PrivateKey, string, error) {
	if origin == envelope.OriginCore || direction == fleet.DirO2M {
		if len(s.cfg.RealmKey) != ed25519.PrivateKeySize {
			return nil, "", errs.New(errs.E_FORBIDDEN, "live: realm key required")
		}
		return s.cfg.RealmKey, realm.KeyFingerprint(s.cfg.RealmKey.Public().(ed25519.PublicKey)), nil
	}
	if id, nk := s.self(); len(nk) == ed25519.PrivateKeySize && id != "" && !strings.HasPrefix(id, "realm:") {
		return nk, id, nil
	}
	return nil, "", errs.New(errs.E_UNAVAILABLE, "live: node signing key not configured")
}

func (s *Service) buildMsg(subj string, h Header, body []byte, key ed25519.PrivateKey, sender string) (*nats.Msg, error) {
	if h.BodyType == "application/json" && len(body) > 0 {
		canon, err := envelope.Canonical(body)
		if err != nil {
			return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("live: invalid JSON body: %v", err))
		}
		body = canon
	}
	if len(body) > MaxBodyBytes {
		return nil, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("live: body %d bytes exceeds %d", len(body), MaxBodyBytes))
	}
	h.V, h.Realm, h.Epoch, h.Sender = Version, s.cfg.Realm, s.cfg.Epoch(), sender
	if h.TS == "" {
		h.TS = s.cfg.Now().UTC().Format(time.RFC3339Nano)
	}
	h.BodyLen, h.BodySHA256 = len(body), BodySHA256(body)
	s.mu.Lock()
	k := seqKey{sender, h.PaneID, h.Kind}
	if base := s.cfg.Now().UnixMicro(); base > s.seqFloor {
		s.seqFloor = base
	}
	if _, ok := s.pubSeq[k]; !ok && len(s.pubSeq) >= s.maxPanes()*4 {
		if s.maxPubSeq > s.seqFloor {
			s.seqFloor = s.maxPubSeq
		}
		clear(s.pubSeq)
	}
	seq := max(s.pubSeq[k], s.seqFloor) + 1
	s.pubSeq[k] = seq
	if seq > s.maxPubSeq {
		s.maxPubSeq = seq
	}
	h.Seq = seq
	s.mu.Unlock()
	liveB64, sigB64, err := Sign(h, key)
	if err != nil {
		return nil, errs.New(errs.E_INTERNAL, err.Error())
	}
	return &nats.Msg{Subject: subj, Header: nats.Header{HeaderLive: {liveB64}, HeaderSig: {sigB64}}, Data: body}, nil
}

func (s *Service) enqueue(paneKey string, msg *nats.Msg) bool {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return true
	}
	pq, ok := s.panes[paneKey]
	if !ok {
		if len(s.panes) >= s.maxPanes() {
			s.mu.Unlock()
			return true
		}
		pq = &paneQueue{wake: make(chan struct{}, 1)}
		s.panes[paneKey] = pq
		s.wg.Add(1)
		go s.drainPane(paneKey, pq)
	}
	pq.mu.Lock()
	dropped := len(pq.items) >= PaneBufferCap
	if dropped {
		pq.items = append(pq.items[1:], msg)
	} else {
		pq.items = append(pq.items, msg)
	}
	pq.mu.Unlock()
	s.mu.Unlock()
	select {
	case pq.wake <- struct{}{}:
	default:
	}
	return dropped
}

func (s *Service) drainPane(paneKey string, pq *paneQueue) {
	defer s.wg.Done()
	idle := s.cfg.PaneIdle
	if idle <= 0 {
		idle = DefaultPaneIdle
	}
	t := time.NewTimer(idle)
	defer t.Stop()
	for {
		for {
			pq.mu.Lock()
			if len(pq.items) == 0 {
				pq.items = nil
				pq.mu.Unlock()
				break
			}
			msg := pq.items[0]
			pq.items[0] = nil
			pq.items = pq.items[1:]
			empty := len(pq.items) == 0
			pq.mu.Unlock()
			if b := s.getBus(); b != nil && b.Connected() {
				_ = b.PublishMsg(msg)
				if empty {
					_ = b.FlushTimeout(2 * time.Second)
				}
			}
		}
		if !t.Stop() {
			select {
			case <-t.C:
			default:
			}
		}
		t.Reset(idle)
		select {
		case <-s.stop:
			return
		case <-pq.wake:
		case <-t.C:
			s.mu.Lock()
			pq.mu.Lock()
			if len(pq.items) == 0 {
				if s.panes[paneKey] == pq {
					delete(s.panes, paneKey)
				}
				pq.mu.Unlock()
				s.mu.Unlock()
				return
			}
			pq.mu.Unlock()
			s.mu.Unlock()
		}
	}
}

func NormalizeKind(k string) string {
	if strings.HasPrefix(k, "live.") {
		return k
	}
	return "live." + k
}

var roleKinds = map[string][]string{
	"minion": {"live.watch", "live.lease", "live.input"},
	// An overlord also hosts local panes: its own pane controller takes watch/lease/input for them (loopback, see
	// publishLocal), so it may subscribe to those kinds too.
	"overlord": {"live.frame", "live.overlay", "live.withheld", "live.watch", "live.lease", "live.input"},
}

// Subscribe returns a channel of verified live messages matching kinds (defaults to the role's kinds).
func (s *Service) Subscribe(kinds []string) (<-chan Message, func(), error) {
	allowed := roleKinds[s.cfg.Role]
	if len(kinds) == 0 {
		kinds = allowed
	}
	want := map[string]bool{}
	for _, raw := range kinds {
		k := NormalizeKind(raw)
		if _, ok := s.kinds.Lookup(k); !ok || !strings.HasPrefix(k, "live.") || (len(allowed) > 0 && !slices.Contains(allowed, k)) {
			return nil, nil, errs.New(errs.E_BAD_REQUEST, "live: invalid subscribe kind "+raw)
		}
		want[k] = true
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, nil, errs.New(errs.E_UNAVAILABLE, "live: service closed")
	}
	if len(s.subs) >= MaxSubscribers {
		s.mu.Unlock()
		return nil, nil, errs.New(errs.E_UNAVAILABLE, fmt.Sprintf("live: %d live streams are already open; close one and try again", MaxSubscribers))
	}
	sub := newSubscriber(want)
	id := s.nextSub
	s.nextSub++
	s.subs[id] = sub
	need := len(s.natsSub) == 0
	s.mu.Unlock()
	if need {
		if b := s.getBus(); b != nil && b.Connected() {
			if err := s.ensureNATS(b); err != nil {
				s.unsub(id)
				return nil, nil, err
			}
		}
	}
	return sub.out, func() { s.unsub(id) }, nil
}

// SubscriberCount is the number of live subscribers right now (for trellisd's periodic 'mem' line).
func (s *Service) SubscriberCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.subs)
}

func (s *Service) unsub(id int) {
	s.mu.Lock()
	if sub, ok := s.subs[id]; ok {
		delete(s.subs, id)
		sub.stop()
	}
	s.mu.Unlock()
}

func (s *Service) ensureNATS(b Bus) error {
	subjects := []string{"trellis.v1.m.*.live.frame.*", "trellis.v1.m.*.live.overlay.*"}
	if s.cfg.Role == "minion" {
		subjects = nil
		for _, k := range roleKinds["minion"] {
			self, _ := s.self()
			subj, err := s.kinds.SubjectFor(k, self)
			if err != nil {
				return err
			}
			subjects = append(subjects, subj)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || len(s.natsSub) > 0 {
		return nil
	}
	for _, subj := range subjects {
		ns, err := b.Subscribe(subj, s.onNATSMsg)
		if err != nil {
			return err
		}
		if ns != nil {
			s.natsSub = append(s.natsSub, ns)
		}
	}
	return b.FlushTimeout(2 * time.Second)
}

func (s *Service) onNATSMsg(m *nats.Msg) {
	expected := ""
	if s.cfg.Role == "overlord" {
		if rest, ok := strings.CutPrefix(m.Subject, "trellis.v1.m."); ok {
			expected, _, _ = strings.Cut(rest, ".")
		}
	}
	hdr, err := s.verifier.Verify(m.Header.Get(HeaderLive), m.Header.Get(HeaderSig), m.Data, expected)
	if err != nil {
		if s.cfg.Logf != nil && s.dropLogs.Add(1) <= 20 {
			s.cfg.Logf("live: dropped %s: %v", m.Subject, err)
		}
		return
	}
	now := s.cfg.Now()
	s.mu.Lock()
	if m.Reply != "" && hdr.CorrID != nil && *hdr.CorrID != "" {
		for id, p := range s.pending {
			if now.After(p.expires) {
				delete(s.pending, id)
			}
		}
		s.pending[*hdr.CorrID] = pendingReply{replyTo: m.Reply, paneID: hdr.PaneID, expires: now.Add(30 * time.Second)}
	}
	msg := Message{Subject: m.Subject, From: hdr.Sender, Header: hdr, Body: append([]byte(nil), m.Data...)}
	if s.cfg.Approve != nil && hdr.Kind == "live.lease" && hdr.CorrID != nil && m.Reply != "" {
		var d struct {
			Op, Login, ApprovalID, Decision, Reason string `json:",omitempty"`
		}
		var raw map[string]string
		if json.Unmarshal(m.Data, &raw) == nil && raw["op"] == "decide_approval" {
			d.Login, d.ApprovalID, d.Decision, d.Reason = raw["login"], raw["approval_id"], raw["decision"], raw["reason"]
			s.mu.Unlock()
			go s.decideApproval(*hdr.CorrID, d.Login, d.ApprovalID, d.Decision == "approve", d.Reason)
			return
		}
	}
	for _, sub := range s.subs {
		if len(sub.kinds) == 0 || sub.kinds[hdr.Kind] {
			sub.offer(msg)
		}
	}
	s.mu.Unlock()
}

// Reply sends a signed live.lease reply for corrID to the requester's NATS reply inbox.
func (s *Service) Reply(_ context.Context, corrID string, payload []byte) error {
	if corrID == "" {
		return errs.New(errs.E_BAD_REQUEST, "live.reply: corr_id is required")
	}
	s.mu.Lock()
	p, ok := s.pending[corrID]
	delete(s.pending, corrID)
	s.mu.Unlock()
	if !ok {
		return errs.New(errs.E_NOT_FOUND, "live.reply: unknown or expired corr_id")
	}
	if s.cfg.Now().After(p.expires) {
		return errs.New(errs.E_EXPIRED, "live.reply: corr_id expired")
	}
	if p.local != nil {
		p.local <- append([]byte(nil), payload...) // buffered 1, entry already removed: one reply only
		return nil
	}
	selfID, selfKey := s.self()
	if len(selfKey) != ed25519.PrivateKeySize || selfID == "" || strings.HasPrefix(selfID, "realm:") {
		return errs.New(errs.E_UNAVAILABLE, "live.reply: node key not configured")
	}
	b := s.getBus()
	if b == nil || !b.Connected() {
		return errs.New(errs.E_UNAVAILABLE, "live.reply: link down")
	}
	msg, err := s.buildMsg(p.replyTo, Header{
		Kind: "live.lease", Origin: envelope.OriginAux, PaneID: p.paneID, CorrID: &corrID, BodyType: "application/json",
	}, payload, selfKey, selfID)
	if err != nil {
		return err
	}
	if err := b.PublishMsg(msg); err != nil {
		return errs.New(errs.E_UNAVAILABLE, err.Error())
	}
	return b.FlushTimeout(2 * time.Second)
}

// Request sends a realm-signed request (e.g. live.lease) to nodeID and waits up to timeout (default 5s).
func (s *Service) Request(ctx context.Context, nodeID, kind string, body []byte, timeout time.Duration) (Message, error) {
	spec, ok := s.kinds.Lookup(kind)
	if !ok || spec.Direction != fleet.DirO2M {
		return Message{}, errs.New(errs.E_BAD_REQUEST, "live: invalid request kind "+kind)
	}
	if spec.Origin != fleet.OriginC {
		return Message{}, errs.New(errs.E_FORBIDDEN, "live: Request requires origin core kind")
	}
	if s.cfg.Role == "overlord" {
		if self, _ := s.self(); self != "" && nodeID == self {
			return s.requestLocal(ctx, self, kind, body, timeout)
		}
	}
	key, sender, err := s.signerFor(envelope.OriginCore, fleet.DirO2M)
	if err != nil {
		return Message{}, err
	}
	var pane struct {
		PaneID string `json:"pane_id"`
	}
	_ = json.Unmarshal(body, &pane)
	subj, err := SubjectFor(kind, nodeID, pane.PaneID)
	if err != nil {
		return Message{}, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	corrID := envelope.NewULID()
	hdr := Header{Kind: kind, Origin: envelope.OriginCore, PaneID: pane.PaneID, CorrID: &corrID, BodyType: "application/json"}
	if kind == "live.lease" {
		ttl := int64(10)
		hdr.TTLS = &ttl
	}
	msg, err := s.buildMsg(subj, hdr, body, key, sender)
	if err != nil {
		return Message{}, err
	}
	b := s.getBus()
	if b == nil || !b.Connected() {
		return Message{}, errs.New(errs.E_UNAVAILABLE, "live: link down")
	}
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	rctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	rep, err := b.RequestMsg(rctx, msg)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, nats.ErrTimeout) {
			return Message{}, errs.New(errs.E_TIMEOUT, "live: request timed out")
		}
		return Message{}, errs.New(errs.E_UNAVAILABLE, err.Error())
	}
	repHdr, err := s.verifier.VerifyReply(rep.Header.Get(HeaderLive), rep.Header.Get(HeaderSig), rep.Data, nodeID)
	if err != nil {
		return Message{}, err
	}
	if repHdr.CorrID == nil || *repHdr.CorrID != corrID {
		return Message{}, errs.New(errs.E_BAD_SIGNATURE, "live: reply corr_id mismatch")
	}
	return Message{Subject: rep.Subject, From: repHdr.Sender, Header: repHdr, Body: rep.Data}, nil
}

// requestLocal is Request to this overlord's own node: the pane controller subscribes in-process, so the request is
// handed to it directly (like publishLocal) and its Reply comes back on a channel. Nothing is signed or put on NATS,
// so the expected-sender check and "no responders" never apply.
func (s *Service) requestLocal(ctx context.Context, self, kind string, body []byte, timeout time.Duration) (Message, error) {
	var pane struct {
		PaneID string `json:"pane_id"`
	}
	_ = json.Unmarshal(body, &pane)
	subj, err := SubjectFor(kind, self, pane.PaneID)
	if err != nil {
		return Message{}, errs.New(errs.E_BAD_REQUEST, err.Error())
	}
	if len(body) > MaxBodyBytes {
		return Message{}, errs.New(errs.E_BAD_REQUEST, fmt.Sprintf("live: body %d bytes exceeds %d", len(body), MaxBodyBytes))
	}
	corrID := envelope.NewULID()
	now := s.cfg.Now()
	h := Header{V: Version, Realm: s.cfg.Realm, Epoch: s.cfg.Epoch(), Sender: self, Kind: kind, Origin: envelope.OriginCore,
		PaneID: pane.PaneID, CorrID: &corrID, TS: now.UTC().Format(time.RFC3339Nano), BodyType: "application/json",
		BodyLen: len(body), BodySHA256: BodySHA256(body)}
	if kind == "live.lease" {
		ttl := int64(10)
		h.TTLS = &ttl
	}
	msg := Message{Subject: subj, From: self, Header: h, Body: append([]byte(nil), body...)}
	reply := make(chan []byte, 1)
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return Message{}, errs.New(errs.E_UNAVAILABLE, "live: service closed")
	}
	for id, p := range s.pending {
		if now.After(p.expires) {
			delete(s.pending, id)
		}
	}
	s.pending[corrID] = pendingReply{paneID: pane.PaneID, expires: now.Add(30 * time.Second), local: reply}
	if s.cfg.Approve != nil && kind == "live.lease" {
		var raw map[string]string
		if json.Unmarshal(body, &raw) == nil && raw["op"] == "decide_approval" {
			s.mu.Unlock()
			go s.decideApproval(corrID, raw["login"], raw["approval_id"], raw["decision"] == "approve", raw["reason"])
			return s.awaitLocal(ctx, corrID, reply, self, subj, h, timeout)
		}
	}
	delivered := false
	for _, sub := range s.subs {
		if len(sub.kinds) == 0 || sub.kinds[kind] {
			if sub.offer(msg) {
				delivered = true
			}
		}
	}
	if !delivered {
		delete(s.pending, corrID)
		s.mu.Unlock()
		return Message{}, errs.New(errs.E_UNAVAILABLE, "live: no local subscriber for "+kind)
	}
	s.mu.Unlock()
	return s.awaitLocal(ctx, corrID, reply, self, subj, h, timeout)
}

func (s *Service) awaitLocal(ctx context.Context, corrID string, reply <-chan []byte, self, subj string, h Header, timeout time.Duration) (Message, error) {
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	t := time.NewTimer(timeout)
	defer t.Stop()
	select {
	case out := <-reply:
		rh := h
		rh.Origin = envelope.OriginAux
		rh.BodyLen, rh.BodySHA256 = len(out), BodySHA256(out)
		return Message{Subject: subj, From: self, Header: rh, Body: out}, nil
	case <-t.C:
	case <-ctx.Done():
	}
	s.mu.Lock()
	delete(s.pending, corrID)
	s.mu.Unlock()
	return Message{}, errs.New(errs.E_TIMEOUT, "live: request timed out")
}

// decideApproval answers a live.lease decide_approval request: the broker ticket, or {ok:false,error,message}.
func (s *Service) decideApproval(corrID, login, id string, approve bool, reason string) {
	out, err := s.cfg.Approve(context.Background(), "human:"+login, id, approve, reason)
	if err != nil {
		e := (*errs.Error)(nil)
		if !errors.As(err, &e) {
			e = errs.New(errs.E_UNAVAILABLE, err.Error())
		}
		out, _ = json.Marshal(map[string]any{"ok": false, "error": e.Code, "message": e.Message})
	}
	if err := s.Reply(context.Background(), corrID, out); err != nil && s.cfg.Logf != nil {
		s.cfg.Logf("live: approval reply: %v", err)
	}
}
