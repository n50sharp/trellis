package fleet

// Signed fleet Link (specs/006-m2-the-fleet design decision 5, docs/spec/03-architecture.md
// sections 8.3 and 8.4, docs/spec/05-design.md section 4): every message is an envelope sealed
// with the sender's key; every received message passes Checker.Check; refusals go to the
// Rejector so the caller appends peer_rejected. The real Transport is natsx (card T064).

import (
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/envelope"
)

// Msg is one delivered transport message.
type Msg struct {
	Subject string
	Reply   string // reply subject of a request, "" otherwise
	Data    []byte
	MsgID   string // transport message id (Nats-Msg-Id), if any
	From    string // transport-authenticated publisher node id, FromAux, or ""
}

// Handler handles a delivered message; nil acks it, an error leaves it for redelivery.
type Handler func(Msg) error

// Subscription is an active subscription.
type Subscription interface{ Unsubscribe() error }

// Transport is the message bus under a Link. Publish must return nil only once the bus has
// accepted the message (the JetStream ack for durable subjects).
type Transport interface {
	Publish(subject string, data []byte, msgID string) error
	Request(subject string, data []byte, timeout time.Duration) ([]byte, error)
	Subscribe(subject string, handler Handler) (Subscription, error)
}

// Sealer signs an envelope (realm key on the overlord, node key on a minion).
type Sealer interface {
	Seal(envelope.Envelope) (envelope.Envelope, error)
}

// KeySealer seals with an Ed25519 private key.
type KeySealer ed25519.PrivateKey

// Seal implements Sealer.
func (k KeySealer) Seal(e envelope.Envelope) (envelope.Envelope, error) {
	return envelope.Seal(e, ed25519.PrivateKey(k))
}

// Deduper remembers handled msg_ids (Dedupe is the SQLite implementation).
type Deduper interface {
	Seen(msgID string) (bool, error)
	Mark(msgID string) error
}

// KindHandler handles a verified envelope; m.Reply is set for requests.
type KindHandler func(env envelope.Envelope, m Msg) error

// Config configures a Link. Transport, Sealer, NodeID, Realm, Epoch and Pins are required.
type Config struct {
	Transport Transport
	Sealer    Sealer
	NodeID    string               // own node id: envelope sender and <id> of own subjects
	Realm     string               // realm id stamped on sent envelopes
	Epoch     func() int64         // epoch stamped on sent envelopes
	Pins      func() envelope.Pins // current pins for received envelopes
	Kinds     *Kinds               // nil: DefaultKinds
	Checker   *Checker             // nil: NewChecker(Kinds, Now)
	Dedupe    Deduper              // nil: no receiver dedupe
	Rejector  func(*Rejection)     // receives every refused message
	Now       func() time.Time     // nil: time.Now
	SeqStart  int64                // last seq used; sent envelopes continue from SeqStart+1
}

// Link sends and receives signed fleet messages over a Transport.
type Link struct {
	cfg     Config
	kinds   *Kinds
	checker *Checker
	seq     atomic.Int64

	mu        sync.RWMutex
	handlers  map[string]KindHandler
	unhandled atomic.Uint64
}

// NewLink validates cfg and returns a Link.
func NewLink(cfg Config) (*Link, error) {
	switch {
	case cfg.Transport == nil:
		return nil, errors.New("fleet: link needs a Transport")
	case cfg.Sealer == nil:
		return nil, errors.New("fleet: link needs a Sealer")
	case cfg.Epoch == nil || cfg.Pins == nil:
		return nil, errors.New("fleet: link needs Epoch and Pins")
	case cfg.Realm == "":
		return nil, errors.New("fleet: link needs a Realm")
	}
	if err := checkSubjectToken(cfg.NodeID); err != nil {
		return nil, fmt.Errorf("fleet: link: %w", err)
	}
	if cfg.Kinds == nil {
		cfg.Kinds = DefaultKinds()
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.Checker == nil {
		cfg.Checker = NewChecker(cfg.Kinds, cfg.Now)
	}
	l := &Link{cfg: cfg, kinds: cfg.Kinds, checker: cfg.Checker, handlers: map[string]KindHandler{}}
	l.seq.Store(cfg.SeqStart)
	return l, nil
}

// Checker returns the link's Checker (Counters for metrics).
func (l *Link) Checker() *Checker { return l.checker }

// Unhandled counts verified messages of a kind with no registered handler.
func (l *Link) Unhandled() uint64 { return l.unhandled.Load() }

// Seal builds and seals an envelope of kind with payload (any JSON value; []byte and
// json.RawMessage are used as is). The payload is checked against the kind's schema first.
func (l *Link) Seal(kind string, payload any, corrID string) (envelope.Envelope, error) {
	if _, ok := l.kinds.Lookup(kind); !ok {
		return envelope.Envelope{}, fmt.Errorf("fleet: unknown kind %q", kind)
	}
	var raw json.RawMessage
	switch p := payload.(type) {
	case json.RawMessage:
		raw = p
	case []byte:
		raw = p
	default:
		b, err := json.Marshal(payload)
		if err != nil {
			return envelope.Envelope{}, fmt.Errorf("fleet: marshal %s payload: %w", kind, err)
		}
		raw = b
	}
	if err := l.kinds.ValidatePayload(kind, raw); err != nil {
		return envelope.Envelope{}, fmt.Errorf("fleet: %s payload: %w", kind, err)
	}
	now := l.cfg.Now().UTC()
	id, err := envelope.NewULIDAt(now)
	if err != nil {
		return envelope.Envelope{}, err
	}
	return l.cfg.Sealer.Seal(envelope.Envelope{
		V: envelope.CurrentVersion, Realm: l.cfg.Realm, Epoch: l.cfg.Epoch(), MsgID: id,
		Sender: l.cfg.NodeID, Seq: l.seq.Add(1), TS: now.Format(time.RFC3339Nano), Kind: kind,
		Origin: envelope.OriginCore, CorrID: corrID, Payload: raw,
	})
}

// PublishEnvelope publishes a sealed envelope to subject with Nats-Msg-Id = msg_id.
func (l *Link) PublishEnvelope(subject string, env envelope.Envelope) error {
	data, err := json.Marshal(env)
	if err != nil {
		return err
	}
	return l.cfg.Transport.Publish(subject, data, env.MsgID)
}

// Send publishes kind on the link's own subject (<id> = NodeID).
func (l *Link) Send(kind string, payload any) error { return l.SendTo(kind, l.cfg.NodeID, payload) }

// SendTo publishes kind on the subject of node id.
func (l *Link) SendTo(kind, id string, payload any) error {
	subject, err := l.kinds.SubjectFor(kind, id)
	if err != nil {
		return err
	}
	env, err := l.Seal(kind, payload, "")
	if err != nil {
		return err
	}
	return l.PublishEnvelope(subject, env)
}

// BroadcastSubject is the subject Broadcast uses for kind: the table subject for O2ALL and
// SYS kinds, trellis.v1.all.<kind> for O2M kinds. M2O kinds cannot be broadcast.
func (l *Link) BroadcastSubject(kind string) (string, error) {
	spec, ok := l.kinds.Lookup(kind)
	if !ok {
		return "", fmt.Errorf("fleet: unknown kind %q", kind)
	}
	switch spec.Direction {
	case DirO2ALL, DirSYS:
		return l.kinds.SubjectFor(kind, "")
	case DirO2M:
		return BroadcastPrefix + kind, nil
	}
	return "", fmt.Errorf("fleet: kind %q (%s) cannot be broadcast", kind, spec.Direction)
}

// Broadcast publishes kind to every node.
func (l *Link) Broadcast(kind string, payload any) error {
	subject, err := l.BroadcastSubject(kind)
	if err != nil {
		return err
	}
	env, err := l.Seal(kind, payload, "")
	if err != nil {
		return err
	}
	return l.PublishEnvelope(subject, env)
}

// Request sends kind to node id's subject and waits for a reply envelope whose corr_id is the
// request's msg_id. The reply passes Check like any received message.
func (l *Link) Request(kind, id string, payload any, timeout time.Duration) (envelope.Envelope, error) {
	subject, err := l.kinds.SubjectFor(kind, id)
	if err != nil {
		return envelope.Envelope{}, err
	}
	req, err := l.Seal(kind, payload, "")
	if err != nil {
		return envelope.Envelope{}, err
	}
	data, err := json.Marshal(req)
	if err != nil {
		return envelope.Envelope{}, err
	}
	raw, err := l.cfg.Transport.Request(subject, data, timeout)
	if err != nil {
		return envelope.Envelope{}, err
	}
	rep, err := l.checker.Check(raw, l.cfg.Pins(), "")
	if err != nil {
		l.reject(err)
		return envelope.Envelope{}, err
	}
	if rep.CorrID != req.MsgID {
		rej := &Rejection{Reason: ReasonBadSchema, Sender: rep.Sender, Kind: rep.Kind, MsgID: rep.MsgID,
			Realm: rep.Realm, Epoch: rep.Epoch, Detail: fmt.Sprintf("corr_id %q, want %q", rep.CorrID, req.MsgID)}
		l.checker.count(rej.Reason)
		l.reject(rej)
		return envelope.Envelope{}, rej
	}
	return rep, nil
}

// Reply answers request req (delivered as m) with kind; corr_id is req's msg_id.
func (l *Link) Reply(req envelope.Envelope, m Msg, kind string, payload any) error {
	if m.Reply == "" {
		return errors.New("fleet: message has no reply subject")
	}
	env, err := l.Seal(kind, payload, req.MsgID)
	if err != nil {
		return err
	}
	return l.PublishEnvelope(m.Reply, env)
}

// OnKind registers the handler for kind (one per kind; a later call replaces it).
func (l *Link) OnKind(kind string, h KindHandler) error {
	if _, ok := l.kinds.Lookup(kind); !ok {
		return fmt.Errorf("fleet: unknown kind %q", kind)
	}
	l.mu.Lock()
	l.handlers[kind] = h
	l.mu.Unlock()
	return nil
}

// Listen subscribes to subject (wildcards allowed) and dispatches verified messages.
func (l *Link) Listen(subject string) (Subscription, error) {
	return l.cfg.Transport.Subscribe(subject, l.Deliver)
}

// Deliver runs one received message through Check, dedupe and its kind handler. Refused
// messages are acked (they never become valid) after the Rejector has them; a redelivered
// msg_id is acked, counted as duplicate and skipped; a handler error is returned so the
// transport redelivers.
func (l *Link) Deliver(m Msg) error {
	env, err := l.checker.Check(m.Data, l.cfg.Pins(), m.From)
	if err != nil {
		l.reject(err)
		return nil
	}
	if l.cfg.Dedupe != nil {
		seen, err := l.cfg.Dedupe.Seen(env.MsgID)
		if err != nil {
			return err
		}
		if seen {
			l.checker.count(ReasonDuplicate)
			return nil
		}
	}
	l.mu.RLock()
	h := l.handlers[env.Kind]
	l.mu.RUnlock()
	if h == nil {
		l.unhandled.Add(1)
	} else if err := h(env, m); err != nil {
		return err
	}
	if l.cfg.Dedupe != nil {
		return l.cfg.Dedupe.Mark(env.MsgID)
	}
	return nil
}

func (l *Link) reject(err error) {
	var rej *Rejection
	if errors.As(err, &rej) && l.cfg.Rejector != nil {
		l.cfg.Rejector(rej)
	}
}
