package fleet

// Receive-side validation (specs/006-m2-the-fleet design decision 5, docs/spec/03-architecture.md
// section 8.3): known kind, signature, origin rule, payload schema. Every refusal carries a
// peer_rejected reason (schema/v1/events.json) and increments a counter; nothing is dropped silently.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"sync"
	"time"

	"trellis.dev/core/internal/envelope"
)

// Rejection reasons: the peer_rejected reason enum (schema/v1/events.json).
const (
	ReasonForeignRealm   = "foreign_realm"
	ReasonStaleEpoch     = "stale_epoch"
	ReasonBadSignature   = "bad_signature"
	ReasonUnsigned       = "unsigned"
	ReasonUnknownKind    = "unknown_kind"
	ReasonOriginMismatch = "origin_mismatch"
	ReasonBadSchema      = "bad_schema"
	ReasonImpostor       = "impostor"
	ReasonDuplicate      = "duplicate"
)

// FromAux is the from value for traffic the local aux forwarded (fleet.send). Origin C kinds
// are never accepted from it.
const FromAux = "aux"

// Rejection is a refused message. Fields maps to the peer_rejected event payload.
type Rejection struct {
	Reason   string
	Sender   string
	Kind     string
	MsgID    string
	Realm    string
	Epoch    int64
	PeerAddr string
	Detail   string
	Cause    error
}

func (r *Rejection) Error() string {
	msg := "fleet: rejected " + r.Reason
	if r.Kind != "" {
		msg += " kind " + strconv.Quote(r.Kind)
	}
	if r.Sender != "" {
		msg += " from " + strconv.Quote(r.Sender)
	}
	if r.Detail != "" {
		msg += ": " + r.Detail
	}
	return msg
}

func (r *Rejection) Unwrap() error { return r.Cause }

// Fields returns the peer_rejected event payload (sender is required; "unknown" if absent).
func (r *Rejection) Fields() map[string]any {
	sender := r.Sender
	if sender == "" {
		sender = "unknown"
	}
	f := map[string]any{"reason": r.Reason, "sender": sender}
	put := func(k, v string) {
		if v != "" {
			f[k] = v
		}
	}
	put("kind", r.Kind)
	put("msg_id", r.MsgID)
	put("realm_id", r.Realm)
	put("peer_addr", r.PeerAddr)
	put("detail", r.Detail)
	if r.Epoch != 0 {
		f["epoch"] = r.Epoch
	}
	return f
}

// Checker validates received envelopes against the kind table and counts refusals.
type Checker struct {
	kinds *Kinds
	now   func() time.Time

	mu     sync.Mutex
	counts map[string]uint64
}

// NewChecker returns a Checker over kinds (nil: DefaultKinds) with clock now (nil: time.Now).
func NewChecker(kinds *Kinds, now func() time.Time) *Checker {
	if kinds == nil {
		kinds = DefaultKinds()
	}
	if now == nil {
		now = time.Now
	}
	return &Checker{kinds: kinds, now: now, counts: map[string]uint64{}}
}

// Counters returns a copy of the refusal counts by reason (for metrics).
func (c *Checker) Counters() map[string]uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make(map[string]uint64, len(c.counts))
	for k, v := range c.counts {
		out[k] = v
	}
	return out
}

func (c *Checker) count(reason string) {
	c.mu.Lock()
	c.counts[reason]++
	c.mu.Unlock()
}

// Check opens raw against pins and applies, in order: known kind, signature (envelope.Open),
// origin rule, payload schema. from is the transport-authenticated publisher: a node id,
// FromAux for aux-forwarded traffic, or "" when the transport cannot tell. A refusal returns
// a *Rejection and increments its counter.
func (c *Checker) Check(raw []byte, pins envelope.Pins, from string) (envelope.Envelope, error) {
	env, rej := c.check(raw, pins, from)
	if rej != nil {
		if from != "" && from != FromAux {
			rej.PeerAddr = from
		}
		c.count(rej.Reason)
		return envelope.Envelope{}, rej
	}
	return env, nil
}

func (c *Checker) check(raw []byte, pins envelope.Pins, from string) (envelope.Envelope, *Rejection) {
	var hdr envelope.Envelope
	if err := json.Unmarshal(raw, &hdr); err != nil {
		return hdr, &Rejection{Reason: ReasonBadSchema, Detail: "malformed envelope", Cause: err}
	}
	base := func(reason, detail string, cause error) *Rejection {
		return &Rejection{Reason: reason, Sender: hdr.Sender, Kind: hdr.Kind, MsgID: hdr.MsgID,
			Realm: hdr.Realm, Epoch: hdr.Epoch, Detail: detail, Cause: cause}
	}

	// 1. Known kind.
	spec, ok := c.kinds.byKind[hdr.Kind]
	if !ok {
		return hdr, base(ReasonUnknownKind, fmt.Sprintf("kind %q not in the kind table", hdr.Kind), nil)
	}

	// 2. Signature, realm, epoch, ttl (envelope.Open). Origin is enforced in step 3.
	if hdr.Sig == "" {
		return hdr, base(ReasonUnsigned, "no sig", nil)
	}
	pins.KnownKinds = c.kinds.Known()
	pins.PrivilegedKinds = nil
	env, err := envelope.Open(raw, pins, c.now())
	if err != nil {
		return hdr, base(openReason(err), err.Error(), err)
	}

	// 3. Origin rule: Origin C kinds only from the core of a pinned key, never via aux.
	if spec.Origin == OriginC {
		if env.Origin != envelope.OriginCore {
			return env, base(ReasonOriginMismatch, fmt.Sprintf("core-only kind with origin %q", env.Origin), nil)
		}
		if from == FromAux {
			return env, base(ReasonOriginMismatch, "core-only kind forwarded by aux", nil)
		}
	}
	if from != "" && from != FromAux && from != env.Sender {
		return env, base(ReasonImpostor, fmt.Sprintf("published by %q, signed as %q", from, env.Sender), nil)
	}

	// 4. Payload schema.
	if env.PayloadRef != nil && len(env.Payload) == 0 {
		return env, base(ReasonBadSchema, "payload_ref not allowed for this kind", nil)
	}
	if err := validatePayload(spec.schema, env.Payload); err != nil {
		return env, base(ReasonBadSchema, err.Error(), err)
	}
	return env, nil
}

func openReason(err error) string {
	switch {
	case errors.Is(err, envelope.ErrWrongRealm):
		return ReasonForeignRealm
	case errors.Is(err, envelope.ErrLowerEpoch), errors.Is(err, envelope.ErrExpiredTTL):
		return ReasonStaleEpoch
	case errors.Is(err, envelope.ErrBadSignature):
		return ReasonBadSignature
	case errors.Is(err, envelope.ErrUnpinnedSender):
		return ReasonImpostor
	case errors.Is(err, envelope.ErrUnknownKind):
		return ReasonUnknownKind
	case errors.Is(err, envelope.ErrPrivilegedKind):
		return ReasonOriginMismatch
	default:
		return ReasonBadSchema
	}
}

// ValidatePayload checks payload against the schema of kind.
func (k *Kinds) ValidatePayload(kind string, payload []byte) error {
	s, ok := k.byKind[kind]
	if !ok {
		return fmt.Errorf("fleet: unknown kind %q", kind)
	}
	return validatePayload(s.schema, payload)
}

func validatePayload(s *schemaNode, payload []byte) error {
	if len(payload) == 0 {
		payload = []byte("null")
	}
	dec := json.NewDecoder(bytes.NewReader(payload))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return fmt.Errorf("payload: %w", err)
	}
	return s.validate(v, "payload")
}

// schemaNode is the JSON Schema subset the fleet payloads use: type, required, properties,
// additionalProperties (false only), enum, items.
type schemaNode struct {
	Type                 string                 `json:"type"`
	Required             []string               `json:"required"`
	Properties           map[string]*schemaNode `json:"properties"`
	AdditionalProperties *bool                  `json:"additionalProperties"`
	Enum                 []json.RawMessage      `json:"enum"`
	Items                *schemaNode            `json:"items"`
}

func parseSchema(raw []byte) (*schemaNode, error) {
	var n schemaNode
	if err := json.Unmarshal(raw, &n); err != nil {
		return nil, err
	}
	return &n, n.check()
}

func (n *schemaNode) check() error {
	switch n.Type {
	case "", "object", "array", "string", "integer", "number", "boolean", "null":
	default:
		return fmt.Errorf("unsupported type %q", n.Type)
	}
	for name, p := range n.Properties {
		if p == nil {
			return fmt.Errorf("property %q: empty schema", name)
		}
		if err := p.check(); err != nil {
			return fmt.Errorf("property %q: %w", name, err)
		}
	}
	if n.Items != nil {
		return n.Items.check()
	}
	return nil
}

func (n *schemaNode) validate(v any, at string) error {
	if err := n.checkType(v, at); err != nil {
		return err
	}
	if len(n.Enum) > 0 {
		got, _ := json.Marshal(v)
		match := false
		for _, e := range n.Enum {
			var buf bytes.Buffer
			if json.Compact(&buf, e) == nil && bytes.Equal(buf.Bytes(), got) {
				match = true
				break
			}
		}
		if !match {
			return fmt.Errorf("%s: value %s not in enum", at, got)
		}
	}
	switch x := v.(type) {
	case map[string]any:
		for _, r := range n.Required {
			if _, ok := x[r]; !ok {
				return fmt.Errorf("%s: missing required %q", at, r)
			}
		}
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			p, ok := n.Properties[k]
			if !ok {
				if n.AdditionalProperties != nil && !*n.AdditionalProperties {
					return fmt.Errorf("%s: unknown property %q", at, k)
				}
				continue
			}
			if err := p.validate(x[k], at+"."+k); err != nil {
				return err
			}
		}
	case []any:
		if n.Items != nil {
			for i, e := range x {
				if err := n.Items.validate(e, fmt.Sprintf("%s[%d]", at, i)); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (n *schemaNode) checkType(v any, at string) error {
	ok := true
	switch n.Type {
	case "":
	case "object":
		_, ok = v.(map[string]any)
	case "array":
		_, ok = v.([]any)
	case "string":
		_, ok = v.(string)
	case "boolean":
		_, ok = v.(bool)
	case "null":
		ok = v == nil
	case "number":
		_, ok = v.(json.Number)
	case "integer":
		num, isNum := v.(json.Number)
		if ok = isNum; ok {
			_, err := strconv.ParseInt(num.String(), 10, 64)
			ok = err == nil
		}
	}
	if !ok {
		return fmt.Errorf("%s: want %s, got %s", at, n.Type, jsonTypeName(v))
	}
	return nil
}

func jsonTypeName(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case map[string]any:
		return "object"
	case []any:
		return "array"
	case string:
		return "string"
	case bool:
		return "boolean"
	case json.Number:
		return "number"
	}
	return fmt.Sprintf("%T", v)
}
