// Package live implements signed plain-NATS live messaging for the App Canvas:
// docs/spec/05-design.md sections 10.1 to 10.6 and specs/008-app-control-slice/spec.md design decision 6.
package live

import (
	"bytes"
	"container/list"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
)

const (
	Version           = 1
	MaxBodyBytes      = 512 * 1024 // 512 KiB (design 10.1)
	DefaultMaxSeqKeys = 4096
	HeaderLive        = "Trellis-Live"
	HeaderSig         = "Trellis-Sig"
	HeaderLiveReq     = "Trellis-Live-Req"
	HeaderLiveTo      = "Trellis-Live-To"

	ReasonBadHeader      = "bad_header"
	ReasonBadVersion     = "bad_version"
	ReasonForeignRealm   = "foreign_realm"
	ReasonStaleEpoch     = "stale_epoch"
	ReasonUnsigned       = "unsigned"
	ReasonUnpinnedSender = "unpinned_sender"
	ReasonImpostor       = "impostor"
	ReasonBadSignature   = "bad_signature"
	ReasonUnknownKind    = "unknown_kind"
	ReasonOriginMismatch = "origin_mismatch"
	ReasonBadBodyHash    = "bad_body_sha256"
	ReasonBodyTooLarge   = "body_too_large"
	ReasonBadBodyLen     = "bad_body_len"
	ReasonBadSchema      = "bad_schema"
	ReasonSeqReplay      = "seq_replay"
)

// DropError reports a rejected live message with its drop reason.
type DropError struct{ Reason, Detail string }

func (e *DropError) Error() string { return "live: drop " + e.Reason + ": " + e.Detail }

// Header is the signed live header of design 10.1; per-kind fields (e.g. 10.2) ride in Extra.
type Header struct {
	V          int                        `json:"v"`
	Realm      string                     `json:"realm"`
	Epoch      int64                      `json:"epoch"`
	Sender     string                     `json:"sender"`
	Kind       string                     `json:"kind"`
	Origin     string                     `json:"origin"`
	PaneID     string                     `json:"pane_id"`
	Seq        int64                      `json:"seq"`
	TS         string                     `json:"ts"`
	CorrID     *string                    `json:"corr_id"`
	TTLS       *int64                     `json:"ttl_s,omitempty"`
	BodyType   string                     `json:"body_type"`
	BodyLen    int                        `json:"body_len"`
	BodySHA256 string                     `json:"body_sha256"`
	Extra      map[string]json.RawMessage `json:"-"`
}

type headerAlias Header

var commonKeys = map[string]bool{
	"v": true, "realm": true, "epoch": true, "sender": true, "kind": true, "origin": true,
	"pane_id": true, "seq": true, "ts": true, "corr_id": true, "ttl_s": true,
	"body_type": true, "body_len": true, "body_sha256": true,
}

func (h Header) MarshalJSON() ([]byte, error) {
	base, err := json.Marshal(headerAlias(h))
	if err != nil || len(h.Extra) == 0 {
		return base, err
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(base, &m); err != nil {
		return nil, err
	}
	for k, v := range h.Extra {
		if !commonKeys[k] && k != "sig" {
			m[k] = v
		}
	}
	return json.Marshal(m)
}

func (h *Header) UnmarshalJSON(data []byte) error {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(data, &m); err != nil {
		return err
	}
	var a headerAlias
	if err := json.Unmarshal(data, &a); err != nil {
		return err
	}
	*h = Header(a)
	for k, v := range m {
		if !commonKeys[k] {
			if h.Extra == nil {
				h.Extra = map[string]json.RawMessage{}
			}
			h.Extra[k] = v
		}
	}
	return nil
}

// Message is a verified live message delivered to live.subscribe or Request.
type Message struct {
	Subject string `json:"subject,omitempty"`
	From    string `json:"from,omitempty"`
	Header  Header `json:"header"`
	Body    []byte `json:"body,omitempty"`
}

// SignRaw returns the RFC 8785 JCS canonical JSON bytes of h.
func SignRaw(h Header) ([]byte, error) {
	raw, err := json.Marshal(h)
	if err != nil {
		return nil, err
	}
	return envelope.Canonical(raw)
}

// Sign returns Trellis-Live (base64url of JCS header) and Trellis-Sig (base64 Ed25519 over JCS bytes).
func Sign(h Header, key ed25519.PrivateKey) (string, string, error) {
	if len(key) != ed25519.PrivateKeySize {
		return "", "", fmt.Errorf("live: invalid ed25519 private key length %d", len(key))
	}
	jcsBytes, err := SignRaw(h)
	if err != nil {
		return "", "", err
	}
	return base64.RawURLEncoding.EncodeToString(jcsBytes), base64.StdEncoding.EncodeToString(ed25519.Sign(key, jcsBytes)), nil
}

// BodySHA256 returns "sha256:<hex>" for body.
func BodySHA256(body []byte) string {
	s := sha256.Sum256(body)
	return "sha256:" + hex.EncodeToString(s[:])
}

type seqKey struct{ sender, paneID, kind string }

type seqEntry struct {
	key seqKey
	seq int64
}

// Verifier verifies incoming live messages per design 10.1 and counts drops per reason.
type Verifier struct {
	pins         func() envelope.Pins
	kinds        *fleet.Kinds
	mu           sync.Mutex
	maxSeqKeys   int
	seqOrder     *list.List
	lastSeq      map[seqKey]*list.Element
	evictedFloor map[string]int64
	drops        map[string]uint64
}

func NewVerifier(pins func() envelope.Pins) *Verifier {
	return &Verifier{
		pins:         pins,
		kinds:        fleet.DefaultKinds(),
		maxSeqKeys:   DefaultMaxSeqKeys,
		seqOrder:     list.New(),
		lastSeq:      map[seqKey]*list.Element{},
		evictedFloor: map[string]int64{},
		drops:        map[string]uint64{},
	}
}

// SetMaxSeqKeys sets the bounded capacity of the per-key seq tracker (values <= 0 use DefaultMaxSeqKeys).
func (v *Verifier) SetMaxSeqKeys(n int) {
	v.mu.Lock()
	if n <= 0 {
		n = DefaultMaxSeqKeys
	}
	v.maxSeqKeys = n
	v.evictExcessLocked()
	v.mu.Unlock()
}

func (v *Verifier) evictExcessLocked() {
	for len(v.lastSeq) > v.maxSeqKeys {
		front := v.seqOrder.Front()
		if front == nil {
			break
		}
		ent := v.seqOrder.Remove(front).(*seqEntry)
		delete(v.lastSeq, ent.key)
		if ent.seq > v.evictedFloor[ent.key.sender] {
			v.evictedFloor[ent.key.sender] = ent.seq
		}
	}
}

func (v *Verifier) Counters() map[string]uint64 {
	v.mu.Lock()
	defer v.mu.Unlock()
	return maps.Clone(v.drops)
}

// TrackedSeqKeys returns the number of active (sender, pane_id, kind) entries in the seq tracker.
func (v *Verifier) TrackedSeqKeys() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return len(v.lastSeq)
}

func (v *Verifier) drop(reason, detail string) (Header, error) {
	v.mu.Lock()
	v.drops[reason]++
	v.mu.Unlock()
	return Header{}, &DropError{Reason: reason, Detail: detail}
}

// Verify runs design 10.1 checks in order:
// v, realm, epoch, signature, origin per kind (and key-to-origin binding), body_sha256, body_len <= 512 KiB, seq per (sender, pane_id, kind).
func (v *Verifier) Verify(liveB64, sigB64 string, body []byte, expectedSender string) (Header, error) {
	return v.verify(liveB64, sigB64, body, expectedSender, false)
}

// VerifyReply verifies a node-signed live.lease reply (origin aux) returned on a NATS reply inbox.
func (v *Verifier) VerifyReply(liveB64, sigB64 string, body []byte, expectedSender string) (Header, error) {
	return v.verify(liveB64, sigB64, body, expectedSender, true)
}

func (v *Verifier) verify(liveB64, sigB64 string, body []byte, expectedSender string, isReply bool) (Header, error) {
	hdrBytes, err := base64.RawURLEncoding.Strict().DecodeString(liveB64)
	if err != nil {
		return v.drop(ReasonBadHeader, "invalid base64url")
	}
	var hdr Header
	if err := json.Unmarshal(hdrBytes, &hdr); err != nil {
		return v.drop(ReasonBadHeader, err.Error())
	}
	if hdr.V != Version {
		return v.drop(ReasonBadVersion, fmt.Sprintf("v=%d", hdr.V))
	}
	pins := v.pins()
	if hdr.Realm == "" || hdr.Realm != pins.Realm {
		return v.drop(ReasonForeignRealm, hdr.Realm)
	}
	if hdr.Epoch < pins.MinEpoch {
		return v.drop(ReasonStaleEpoch, fmt.Sprintf("epoch=%d", hdr.Epoch))
	}
	if sigB64 == "" {
		return v.drop(ReasonUnsigned, "missing Trellis-Sig")
	}
	sigBytes, err := base64.StdEncoding.Strict().DecodeString(sigB64)
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return v.drop(ReasonBadSignature, "malformed signature")
	}
	if expectedSender != "" && hdr.Sender != expectedSender {
		return v.drop(ReasonImpostor, hdr.Sender)
	}
	pubs := append([]ed25519.PublicKey{}, pins.SenderKeySets[hdr.Sender]...)
	if k, ok := pins.Senders[hdr.Sender]; ok {
		pubs = append(pubs, k)
	}
	pubs = slices.DeleteFunc(pubs, func(k ed25519.PublicKey) bool { return len(k) != ed25519.PublicKeySize })
	if len(pubs) == 0 {
		return v.drop(ReasonUnpinnedSender, hdr.Sender)
	}
	canon, err := envelope.Canonical(hdrBytes)
	if err != nil || !bytes.Equal(canon, hdrBytes) || !slices.ContainsFunc(pubs, func(p ed25519.PublicKey) bool { return ed25519.Verify(p, hdrBytes, sigBytes) }) {
		return v.drop(ReasonBadSignature, "signature or JCS check failed")
	}
	spec, ok := v.kinds.Lookup(hdr.Kind)
	if !ok || !strings.HasPrefix(hdr.Kind, "live.") {
		return v.drop(ReasonUnknownKind, hdr.Kind)
	}
	isRealm := strings.HasPrefix(hdr.Sender, "realm:")
	if hdr.Origin == envelope.OriginCore && !isRealm {
		return v.drop(ReasonOriginMismatch, "origin core requires realm key")
	}
	if isReply {
		if hdr.Kind != "live.lease" || hdr.Origin != envelope.OriginAux || isRealm {
			return v.drop(ReasonOriginMismatch, hdr.Origin)
		}
	} else {
		want := map[string]string{fleet.OriginC: envelope.OriginCore, fleet.OriginX: envelope.OriginAux}[spec.Origin]
		if hdr.Origin != want {
			return v.drop(ReasonOriginMismatch, hdr.Origin)
		}
		if spec.Direction == fleet.DirM2O && isRealm {
			return v.drop(ReasonOriginMismatch, "M2O kind requires node key")
		}
		if spec.Direction == fleet.DirO2M && !isRealm {
			return v.drop(ReasonOriginMismatch, "O2M kind requires realm key")
		}
	}
	if hdr.BodySHA256 != BodySHA256(body) {
		return v.drop(ReasonBadBodyHash, "sha256 mismatch")
	}
	if len(body) > MaxBodyBytes || hdr.BodyLen > MaxBodyBytes {
		return v.drop(ReasonBodyTooLarge, fmt.Sprintf("len=%d", max(len(body), hdr.BodyLen)))
	}
	if hdr.BodyLen < 0 || hdr.BodyLen != len(body) {
		return v.drop(ReasonBadBodyLen, fmt.Sprintf("body_len=%d actual=%d", hdr.BodyLen, len(body)))
	}
	if hdr.BodyType == "application/json" && len(body) > 0 {
		if cb, err := envelope.Canonical(body); err != nil || !bytes.Equal(cb, body) {
			return v.drop(ReasonBadSchema, "JSON body is not JCS")
		}
	}
	k := seqKey{hdr.Sender, hdr.PaneID, hdr.Kind}
	v.mu.Lock()
	el, seen := v.lastSeq[k]
	floor := v.evictedFloor[hdr.Sender]
	if hdr.Seq <= 0 || (seen && hdr.Seq <= el.Value.(*seqEntry).seq) || (!seen && hdr.Seq <= floor) {
		v.drops[ReasonSeqReplay]++
		v.mu.Unlock()
		return Header{}, &DropError{Reason: ReasonSeqReplay, Detail: fmt.Sprintf("seq=%d", hdr.Seq)}
	}
	if seen {
		el.Value.(*seqEntry).seq = hdr.Seq
		v.seqOrder.MoveToBack(el)
	} else {
		v.lastSeq[k] = v.seqOrder.PushBack(&seqEntry{key: k, seq: hdr.Seq})
		v.evictExcessLocked()
	}
	v.mu.Unlock()
	return hdr, nil
}

// SubjectFor returns the NATS subject for kind, target nodeID and optional paneID.
func SubjectFor(kind, nodeID, paneID string) (string, error) {
	subj, err := fleet.DefaultKinds().SubjectFor(kind, nodeID)
	if err != nil {
		return "", err
	}
	if strings.Contains(subj, "<pane>") {
		if paneID == "" || strings.ContainsAny(paneID, ".*> \t\r\n") {
			return "", fmt.Errorf("live: invalid pane_id %q", paneID)
		}
		subj = strings.ReplaceAll(subj, "<pane>", paneID)
	}
	return subj, nil
}
