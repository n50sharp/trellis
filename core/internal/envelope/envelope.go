// Package envelope implements canonical JSON (RFC 8785 JCS), monotonic ULIDs,
// fleet message envelope sealing/opening (docs/spec/03-architecture.md section 8.3,
// docs/spec/05-design.md sections 4 and 5.1), and detached artifact signatures
// (docs/spec/05-design.md section 7.1).
package envelope

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/gowebpki/jcs"
)

const (
	// CurrentVersion is the supported major envelope schema version (v1).
	CurrentVersion = 1

	// OriginCore marks envelopes produced by the immutable core.
	OriginCore = "core"
	// OriginAux marks envelopes produced by the changeable aux via fleet.send.
	OriginAux = "aux"
)

// Shared error codes from docs/spec/05-design.md section 5.1.
const (
	CodeBadRequest      = "E_BAD_REQUEST"
	CodeUnauthenticated = "E_UNAUTHENTICATED"
	CodeForbidden       = "E_FORBIDDEN"
	CodeExpired         = "E_EXPIRED"
	CodeStaleEpoch      = "E_STALE_EPOCH"
	CodeBadSignature    = "E_BAD_SIGNATURE"
)

// Error is a typed envelope or artifact verification error carrying the shared
// error enum code (docs/spec/05-design.md section 5.1) and a specific rejection reason.
type Error struct {
	Code   string
	Reason string
	Msg    string
	Detail string
	Cause  error
}

func (e *Error) Error() string {
	msg := e.Msg
	if e.Detail != "" {
		msg = msg + ": " + e.Detail
	}
	if e.Cause != nil {
		return fmt.Sprintf("%s (%s): %v", msg, e.Code, e.Cause)
	}
	return fmt.Sprintf("%s (%s)", msg, e.Code)
}

func (e *Error) Unwrap() error {
	return e.Cause
}

// Is matches sentinel *Error values by Reason.
func (e *Error) Is(target error) bool {
	t, ok := target.(*Error)
	if !ok {
		return false
	}
	return e.Reason == t.Reason
}

func errWithDetail(base *Error, detail string) error {
	cp := *base
	cp.Detail = detail
	return &cp
}

func errWithCause(base *Error, cause error) error {
	cp := *base
	cp.Cause = cause
	return &cp
}

// Typed sentinel errors for Open and VerifyArtifact rejections.
var (
	ErrUnknownVersion       = &Error{Code: CodeBadRequest, Reason: "unknown_v_major", Msg: "envelope: unknown v major"}
	ErrWrongRealm           = &Error{Code: CodeStaleEpoch, Reason: "wrong_realm", Msg: "envelope: wrong realm"}
	ErrLowerEpoch           = &Error{Code: CodeStaleEpoch, Reason: "lower_epoch", Msg: "envelope: lower epoch"}
	ErrBadSignature         = &Error{Code: CodeBadSignature, Reason: "bad_signature", Msg: "envelope: bad signature"}
	ErrUnpinnedSender       = &Error{Code: CodeUnauthenticated, Reason: "unpinned_sender", Msg: "envelope: unpinned sender"}
	ErrExpiredTTL           = &Error{Code: CodeExpired, Reason: "expired_ttl_s", Msg: "envelope: expired ttl_s"}
	ErrUnknownKind          = &Error{Code: CodeBadRequest, Reason: "unknown_kind", Msg: "envelope: unknown kind"}
	ErrPrivilegedKind       = &Error{Code: CodeForbidden, Reason: "privileged_kind_aux", Msg: "envelope: privileged kind with origin aux"}
	ErrMalformedEnvelope    = &Error{Code: CodeBadRequest, Reason: "malformed_envelope", Msg: "envelope: malformed JSON"}
	ErrArtifactHashMismatch = &Error{Code: CodeBadSignature, Reason: "artifact_sha256_mismatch", Msg: "envelope: artifact sha256 mismatch"}
	ErrArtifactSizeMismatch = &Error{Code: CodeBadSignature, Reason: "artifact_size_mismatch", Msg: "envelope: artifact size mismatch"}
	ErrArtifactExpired      = &Error{Code: CodeExpired, Reason: "artifact_expired", Msg: "envelope: artifact signature expired"}
	ErrDisallowedSigner     = &Error{Code: CodeForbidden, Reason: "disallowed_signer", Msg: "envelope: signer key_id not allowed for artifact kind"}
)

// Canonical returns the RFC 8785 (JCS) canonical JSON form of v using github.com/gowebpki/jcs.
// If v is []byte or json.RawMessage, it is treated as raw JSON bytes and transformed directly.
func Canonical(v any) ([]byte, error) {
	var raw []byte
	switch x := v.(type) {
	case []byte:
		raw = x
	case json.RawMessage:
		raw = []byte(x)
	default:
		var err error
		raw, err = json.Marshal(v)
		if err != nil {
			return nil, err
		}
	}
	if err := validateJSONNoDuplicates(raw, false); err != nil {
		return nil, err
	}
	return jcs.Transform(raw)
}

// Crockford's Base32 alphabet for ULID.
const ulidAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

var ulidDecodeMap = func() [256]int8 {
	var m [256]int8
	for i := range m {
		m[i] = -1
	}
	for i := 0; i < len(ulidAlphabet); i++ {
		m[ulidAlphabet[i]] = int8(i)
	}
	return m
}()

// ULIDGen is a thread-safe monotonic ULID generator.
type ULIDGen struct {
	mu       sync.Mutex
	r        io.Reader
	lastMS   uint64
	lastRand [10]byte
	hasLast  bool
}

// NewULIDGen returns a new monotonic ULID generator reading entropy from r.
func NewULIDGen(r io.Reader) *ULIDGen {
	if r == nil {
		r = rand.Reader
	}
	return &ULIDGen{r: r}
}

// Next generates a monotonic 26-character ULID for timestamp now.
// Calls within the same millisecond (or if now regresses below the last seen millisecond)
// increment the 80-bit random component by 1.
func (g *ULIDGen) Next(now time.Time) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()

	ms := uint64(now.UTC().UnixMilli())
	if !g.hasLast || ms > g.lastMS {
		if _, err := io.ReadFull(g.r, g.lastRand[:]); err != nil {
			return "", fmt.Errorf("ulid entropy read: %w", err)
		}
		g.lastMS = ms
		g.hasLast = true
	} else {
		ms = g.lastMS
		if !increment80(&g.lastRand) {
			return "", errors.New("ulid: 80-bit random component overflow within millisecond")
		}
	}
	return encodeULID(ms, g.lastRand), nil
}

func increment80(b *[10]byte) bool {
	for i := 9; i >= 0; i-- {
		b[i]++
		if b[i] != 0 {
			return true
		}
	}
	return false
}

func encodeULID(ms uint64, r [10]byte) string {
	var dst [26]byte
	// 48-bit timestamp -> 10 chars
	dst[0] = ulidAlphabet[(ms>>45)&0x1F]
	dst[1] = ulidAlphabet[(ms>>40)&0x1F]
	dst[2] = ulidAlphabet[(ms>>35)&0x1F]
	dst[3] = ulidAlphabet[(ms>>30)&0x1F]
	dst[4] = ulidAlphabet[(ms>>25)&0x1F]
	dst[5] = ulidAlphabet[(ms>>20)&0x1F]
	dst[6] = ulidAlphabet[(ms>>15)&0x1F]
	dst[7] = ulidAlphabet[(ms>>10)&0x1F]
	dst[8] = ulidAlphabet[(ms>>5)&0x1F]
	dst[9] = ulidAlphabet[ms&0x1F]

	// First 40 bits of randomness -> 8 chars
	hi := uint64(r[0])<<32 | uint64(r[1])<<24 | uint64(r[2])<<16 | uint64(r[3])<<8 | uint64(r[4])
	dst[10] = ulidAlphabet[(hi>>35)&0x1F]
	dst[11] = ulidAlphabet[(hi>>30)&0x1F]
	dst[12] = ulidAlphabet[(hi>>25)&0x1F]
	dst[13] = ulidAlphabet[(hi>>20)&0x1F]
	dst[14] = ulidAlphabet[(hi>>15)&0x1F]
	dst[15] = ulidAlphabet[(hi>>10)&0x1F]
	dst[16] = ulidAlphabet[(hi>>5)&0x1F]
	dst[17] = ulidAlphabet[hi&0x1F]

	// Last 40 bits of randomness -> 8 chars
	lo := uint64(r[5])<<32 | uint64(r[6])<<24 | uint64(r[7])<<16 | uint64(r[8])<<8 | uint64(r[9])
	dst[18] = ulidAlphabet[(lo>>35)&0x1F]
	dst[19] = ulidAlphabet[(lo>>30)&0x1F]
	dst[20] = ulidAlphabet[(lo>>25)&0x1F]
	dst[21] = ulidAlphabet[(lo>>20)&0x1F]
	dst[22] = ulidAlphabet[(lo>>15)&0x1F]
	dst[23] = ulidAlphabet[(lo>>10)&0x1F]
	dst[24] = ulidAlphabet[(lo>>5)&0x1F]
	dst[25] = ulidAlphabet[lo&0x1F]

	return string(dst[:])
}

// IsValidULID reports whether s is a valid canonical 26-character ULID.
func IsValidULID(s string) bool {
	if len(s) != 26 {
		return false
	}
	if s[0] > '7' {
		return false
	}
	for i := 0; i < 26; i++ {
		if ulidDecodeMap[s[i]] < 0 {
			return false
		}
	}
	return true
}

var defaultULIDGen = NewULIDGen(rand.Reader)

// NewULID generates a new monotonic ULID at the current UTC time.
func NewULID() string {
	id, err := defaultULIDGen.Next(time.Now().UTC())
	if err != nil {
		panic(err)
	}
	return id
}

// NewULIDAt generates a new monotonic ULID at the given timestamp using the default generator.
func NewULIDAt(now time.Time) (string, error) {
	return defaultULIDGen.Next(now)
}

// PayloadRef points to an external object store payload (docs/spec/03-architecture.md section 8.3).
type PayloadRef struct {
	Obj    string `json:"obj"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// Envelope is the signed fleet message envelope (docs/spec/03-architecture.md section 8.3).
type Envelope struct {
	V          int             `json:"v"`
	Realm      string          `json:"realm"`
	Epoch      int64           `json:"epoch"`
	MsgID      string          `json:"msg_id"`
	Sender     string          `json:"sender"`
	Seq        int64           `json:"seq"`
	TS         string          `json:"ts"`
	Kind       string          `json:"kind"`
	Origin     string          `json:"origin"`
	CorrID     string          `json:"corr_id,omitempty"`
	TTLS       int64           `json:"ttl_s,omitempty"`
	Payload    json.RawMessage `json:"payload,omitempty"`
	PayloadRef *PayloadRef     `json:"payload_ref,omitempty"`
	Sig        string          `json:"sig,omitempty"`
}

// Pins configures accepted sender public keys, realm, minimum epoch, and message kinds for Open.
type Pins struct {
	Realm           string
	MinEpoch        int64
	Senders         map[string]ed25519.PublicKey
	SenderKeySets   map[string][]ed25519.PublicKey
	KnownKinds      map[string]bool
	PrivilegedKinds map[string]bool
}

func (p Pins) keysForSender(sender string) []ed25519.PublicKey {
	if sender == "" {
		return nil
	}
	var out []ed25519.PublicKey
	if k, ok := p.Senders[sender]; ok && len(k) == ed25519.PublicKeySize {
		out = append(out, k)
	}
	if ks, ok := p.SenderKeySets[sender]; ok {
		for _, k := range ks {
			if len(k) == ed25519.PublicKeySize {
				out = append(out, k)
			}
		}
	}
	return out
}

// DefaultPrivilegedKinds returns the core-only (Origin C) fleet message kinds from docs/spec/05-design.md section 4.
func DefaultPrivilegedKinds() map[string]bool {
	return map[string]bool{
		"hello":              true,
		"heartbeat":          true,
		"heartbeat.reply":    true,
		"ledger.batch":       true,
		"ledger.ack":         true,
		"ledger.fetch":       true, // bk1d: a restored minion takes its own events back
		"ledger.fetch.reply": true,
		"approval.request":   true,
		"approval.grant":     true,
		"approval.denied":    true,
		"policy.push":        true,
		"policy.ack":         true,
		"scope.set":          true,
		"cred.renew":         true,
		"sys.revoke":         true,
		"sys.estop":          true,
		"realm.announce":     true,
		"release.stage":      true,
		"release.activate":   true,
		"release.rollback":   true,
		"release.quarantine": true,
		"release.status":     true,
		"node.pause":         true,
		"node.resume":        true,
		"node.kill":          true,
		"node.restart":       true,
		"live.lease":         true,
		"live.input":         true,
		"policy.bundle":      true,
	}
}

// DefaultKnownKinds returns all v1 fleet message kinds from docs/spec/05-design.md section 4.
func DefaultKnownKinds() map[string]bool {
	kinds := DefaultPrivilegedKinds()
	for _, k := range []string{
		"task.assign",
		"terminal.run",
		"terminal.out",
		"update.offer",
		"task.cancel",
		"task.steer",
		"task.claim",
		"task.progress",
		"task.result",
		"task.blocked",
		"memory.propose",
		"memory.pull",
		"memory.items",
		"change.propose",
		"mission.mode",
		"t1.pull",
		"cli.exec",
		"cli.result",
		"telemetry.batch",
		"log.tail",
		"view.request",
		"live.frame",
		"live.overlay",
		"live.withheld",
		"live.watch",
	} {
		kinds[k] = true
	}
	return kinds
}

// Seal signs e with Ed25519 over the JCS canonical form of every field except sig,
// setting e.Sig to the standard base64-encoded signature.
func Seal(e Envelope, key ed25519.PrivateKey) (Envelope, error) {
	if len(key) != ed25519.PrivateKeySize {
		return Envelope{}, fmt.Errorf("envelope: invalid ed25519 private key length %d", len(key))
	}
	if len(e.Payload) > 0 {
		canonPayload, err := Canonical([]byte(e.Payload))
		if err != nil {
			return Envelope{}, fmt.Errorf("envelope: invalid payload JSON: %w", err)
		}
		e.Payload = json.RawMessage(canonPayload)
	}
	unsigned := e
	unsigned.Sig = ""
	canon, err := Canonical(unsigned)
	if err != nil {
		return Envelope{}, fmt.Errorf("envelope: canonicalize: %w", err)
	}
	sig := ed25519.Sign(key, canon)
	e.Sig = base64.StdEncoding.EncodeToString(sig)
	return e, nil
}

var allowedEnvelopeKeys = map[string]bool{
	"v":           true,
	"realm":       true,
	"epoch":       true,
	"msg_id":      true,
	"sender":      true,
	"seq":         true,
	"ts":          true,
	"kind":        true,
	"origin":      true,
	"corr_id":     true,
	"ttl_s":       true,
	"payload":     true,
	"payload_ref": true,
	"sig":         true,
}

var allowedPayloadRefKeys = map[string]bool{
	"obj":    true,
	"sha256": true,
	"size":   true,
}

// Open parses and verifies a raw JSON envelope against pins at time now.
func Open(raw []byte, pins Pins, now time.Time) (Envelope, error) {
	if err := validateJSONNoDuplicates(raw, true); err != nil {
		return Envelope{}, errWithCause(ErrMalformedEnvelope, err)
	}

	var rawMap map[string]json.RawMessage
	if err := json.Unmarshal(raw, &rawMap); err != nil {
		return Envelope{}, errWithCause(ErrMalformedEnvelope, err)
	}
	for k := range rawMap {
		if !allowedEnvelopeKeys[k] {
			return Envelope{}, errWithDetail(ErrMalformedEnvelope, fmt.Sprintf("unknown field %q", k))
		}
	}
	if refRaw, ok := rawMap["payload_ref"]; ok && string(refRaw) != "null" {
		var refMap map[string]json.RawMessage
		if err := json.Unmarshal(refRaw, &refMap); err != nil {
			return Envelope{}, errWithCause(ErrMalformedEnvelope, err)
		}
		for k := range refMap {
			if !allowedPayloadRefKeys[k] {
				return Envelope{}, errWithDetail(ErrMalformedEnvelope, fmt.Sprintf("unknown payload_ref field %q", k))
			}
		}
	}

	var env Envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return Envelope{}, errWithCause(ErrMalformedEnvelope, err)
	}

	// 1. Check major version.
	if env.V != CurrentVersion {
		return Envelope{}, errWithDetail(ErrUnknownVersion, fmt.Sprintf("got v=%d, want %d", env.V, CurrentVersion))
	}

	// 2. Check realm.
	if env.Realm == "" || env.Realm != pins.Realm {
		return Envelope{}, errWithDetail(ErrWrongRealm, fmt.Sprintf("got realm %q, want %q", env.Realm, pins.Realm))
	}

	// 3. Check epoch.
	if env.Epoch < pins.MinEpoch {
		return Envelope{}, errWithDetail(ErrLowerEpoch, fmt.Sprintf("got epoch %d, min %d", env.Epoch, pins.MinEpoch))
	}

	// 4. Check sender is pinned.
	pubKeys := pins.keysForSender(env.Sender)
	if len(pubKeys) == 0 {
		return Envelope{}, errWithDetail(ErrUnpinnedSender, fmt.Sprintf("sender %q not pinned", env.Sender))
	}

	// 5. Verify Ed25519 signature over JCS of every field except sig.
	sigBytes, err := decodeCanonicalBase64Sig(env.Sig)
	if err != nil {
		return Envelope{}, errWithCause(ErrBadSignature, err)
	}

	unsignedMap := make(map[string]json.RawMessage, len(rawMap))
	for k, v := range rawMap {
		if k != "sig" {
			unsignedMap[k] = v
		}
	}
	canonRaw, err := Canonical(unsignedMap)
	if err != nil {
		return Envelope{}, errWithCause(ErrBadSignature, err)
	}

	unsignedStruct := env
	unsignedStruct.Sig = ""
	canonStruct, err := Canonical(unsignedStruct)
	if err != nil || !bytes.Equal(canonRaw, canonStruct) {
		return Envelope{}, errWithDetail(ErrBadSignature, "canonical form mismatch")
	}

	sigValid := false
	for _, pub := range pubKeys {
		if ed25519.Verify(pub, canonRaw, sigBytes) {
			sigValid = true
			break
		}
	}
	if !sigValid {
		return Envelope{}, errWithDetail(ErrBadSignature, "ed25519 verification failed")
	}

	// 6. Check ttl_s expiry against ts and now.
	sentAt, err := time.Parse(time.RFC3339Nano, env.TS)
	if err != nil {
		return Envelope{}, errWithCause(ErrMalformedEnvelope, fmt.Errorf("invalid ts %q: %w", env.TS, err))
	}
	if _, hasTTL := rawMap["ttl_s"]; hasTTL || env.TTLS != 0 {
		if env.TTLS <= 0 {
			return Envelope{}, errWithDetail(ErrExpiredTTL, fmt.Sprintf("non-positive ttl_s %d", env.TTLS))
		}
		expiresAt := sentAt.Add(time.Duration(env.TTLS) * time.Second)
		if now.After(expiresAt) {
			return Envelope{}, errWithDetail(ErrExpiredTTL, fmt.Sprintf("expired at %s (now %s)", expiresAt.UTC().Format(time.RFC3339Nano), now.UTC().Format(time.RFC3339Nano)))
		}
	}

	// 7. Check known kind.
	if env.Kind == "" || (!pins.KnownKinds[env.Kind] && !pins.PrivilegedKinds[env.Kind]) {
		return Envelope{}, errWithDetail(ErrUnknownKind, fmt.Sprintf("kind %q", env.Kind))
	}

	// 8. Check privileged kind origin.
	if pins.PrivilegedKinds[env.Kind] && env.Origin != OriginCore {
		return Envelope{}, errWithDetail(ErrPrivilegedKind, fmt.Sprintf("kind %q with origin %q", env.Kind, env.Origin))
	}
	if env.Origin != OriginCore && env.Origin != OriginAux {
		return Envelope{}, errWithDetail(ErrMalformedEnvelope, fmt.Sprintf("invalid origin %q", env.Origin))
	}

	if len(env.Payload) > 0 {
		canonPayload, err := Canonical([]byte(env.Payload))
		if err != nil {
			return Envelope{}, errWithCause(ErrMalformedEnvelope, err)
		}
		env.Payload = json.RawMessage(canonPayload)
	}

	return env, nil
}

func decodeCanonicalBase64Sig(sigStr string) ([]byte, error) {
	if sigStr == "" {
		return nil, errors.New("empty signature")
	}
	sigBytes, err := base64.StdEncoding.Strict().DecodeString(sigStr)
	if err != nil {
		return nil, err
	}
	if len(sigBytes) != ed25519.SignatureSize {
		return nil, fmt.Errorf("signature length %d, want %d", len(sigBytes), ed25519.SignatureSize)
	}
	if base64.StdEncoding.EncodeToString(sigBytes) != sigStr {
		return nil, errors.New("non-canonical base64 signature")
	}
	return sigBytes, nil
}

// Signer is one entry in an ArtifactSig's signers array (docs/spec/05-design.md section 7.1).
type Signer struct {
	KeyID string `json:"key_id"`
	Sig   string `json:"sig"`
}

// ArtifactSig is the detached <artifact>.sig.json format from docs/spec/05-design.md section 7.1.
type ArtifactSig struct {
	V       int      `json:"v"`
	Kind    string   `json:"kind"`
	Name    string   `json:"name"`
	Version string   `json:"version"`
	SHA256  string   `json:"sha256"`
	Size    int64    `json:"size"`
	MinCore string   `json:"min_core,omitempty"`
	Expires string   `json:"expires"`
	Signers []Signer `json:"signers"`
}

type unsignedArtifactSig struct {
	V       int    `json:"v"`
	Kind    string `json:"kind"`
	Name    string `json:"name"`
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
	Size    int64  `json:"size"`
	MinCore string `json:"min_core,omitempty"`
	Expires string `json:"expires"`
}

func (a ArtifactSig) unsigned() unsignedArtifactSig {
	return unsignedArtifactSig{
		V:       a.V,
		Kind:    a.Kind,
		Name:    a.Name,
		Version: a.Version,
		SHA256:  a.SHA256,
		Size:    a.Size,
		MinCore: a.MinCore,
		Expires: a.Expires,
	}
}

// ArtifactTrust holds trusted public keys by key_id and the allowed key_ids per artifact kind.
type ArtifactTrust struct {
	Keys           map[string]ed25519.PublicKey
	AllowedSigners map[string][]string
}

func (t ArtifactTrust) isAllowedSigner(kind, keyID string) bool {
	for _, allowed := range t.AllowedSigners[kind] {
		if allowed == keyID {
			return true
		}
	}
	return false
}

// SignArtifact populates or verifies sha256 and size on meta from artifact bytes,
// signs the JCS canonical form of all fields except signers with key, and appends the Signer entry.
func SignArtifact(meta ArtifactSig, artifact []byte, keyID string, key ed25519.PrivateKey) (ArtifactSig, error) {
	if len(key) != ed25519.PrivateKeySize {
		return ArtifactSig{}, fmt.Errorf("envelope: invalid ed25519 private key length %d", len(key))
	}
	if keyID == "" {
		return ArtifactSig{}, errors.New("envelope: empty signer key_id")
	}
	if meta.V == 0 {
		meta.V = CurrentVersion
	}

	sum := sha256.Sum256(artifact)
	digest := "sha256:" + hex.EncodeToString(sum[:])
	size := int64(len(artifact))

	if meta.SHA256 == "" {
		meta.SHA256 = digest
	} else if meta.SHA256 != digest {
		return ArtifactSig{}, errWithDetail(ErrArtifactHashMismatch, fmt.Sprintf("meta %s != artifact %s", meta.SHA256, digest))
	}

	if meta.Size == 0 && len(artifact) > 0 {
		meta.Size = size
	} else if meta.Size != size {
		return ArtifactSig{}, errWithDetail(ErrArtifactSizeMismatch, fmt.Sprintf("meta %d != artifact %d", meta.Size, size))
	}

	canon, err := Canonical(meta.unsigned())
	if err != nil {
		return ArtifactSig{}, fmt.Errorf("envelope: canonicalize artifact metadata: %w", err)
	}
	sig := ed25519.Sign(key, canon)
	meta.Signers = append(append([]Signer(nil), meta.Signers...), Signer{
		KeyID: keyID,
		Sig:   base64.StdEncoding.EncodeToString(sig),
	})
	return meta, nil
}

var allowedArtifactSigKeys = map[string]bool{
	"v":        true,
	"kind":     true,
	"name":     true,
	"version":  true,
	"sha256":   true,
	"size":     true,
	"min_core": true,
	"expires":  true,
	"signers":  true,
}

// VerifyArtifact parses a detached <artifact>.sig.json payload and verifies its version,
// artifact size, sha256 digest, expiry time against now, allowed signer key_ids for the kind,
// and Ed25519 signatures over the JCS canonical metadata.
func VerifyArtifact(sigJSON []byte, artifact []byte, trust ArtifactTrust, now time.Time) (ArtifactSig, error) {
	if err := validateJSONNoDuplicates(sigJSON, true); err != nil {
		return ArtifactSig{}, errWithCause(ErrMalformedEnvelope, err)
	}

	var rawMap map[string]json.RawMessage
	if err := json.Unmarshal(sigJSON, &rawMap); err != nil {
		return ArtifactSig{}, errWithCause(ErrMalformedEnvelope, err)
	}
	for k := range rawMap {
		if !allowedArtifactSigKeys[k] {
			return ArtifactSig{}, errWithDetail(ErrMalformedEnvelope, fmt.Sprintf("unknown artifact sig field %q", k))
		}
	}

	var meta ArtifactSig
	if err := json.Unmarshal(sigJSON, &meta); err != nil {
		return ArtifactSig{}, errWithCause(ErrMalformedEnvelope, err)
	}

	if meta.V != CurrentVersion {
		return ArtifactSig{}, errWithDetail(ErrUnknownVersion, fmt.Sprintf("got v=%d, want %d", meta.V, CurrentVersion))
	}

	if meta.Kind == "" || len(trust.AllowedSigners[meta.Kind]) == 0 {
		return ArtifactSig{}, errWithDetail(ErrUnknownKind, fmt.Sprintf("artifact kind %q", meta.Kind))
	}

	// Size check.
	if meta.Size != int64(len(artifact)) {
		return ArtifactSig{}, errWithDetail(ErrArtifactSizeMismatch, fmt.Sprintf("got %d, want %d", int64(len(artifact)), meta.Size))
	}

	// SHA-256 check.
	sum := sha256.Sum256(artifact)
	wantHash := "sha256:" + hex.EncodeToString(sum[:])
	if meta.SHA256 != wantHash {
		return ArtifactSig{}, errWithDetail(ErrArtifactHashMismatch, fmt.Sprintf("got %s, want %s", wantHash, meta.SHA256))
	}

	// Expiry check.
	expiresAt, err := time.Parse(time.RFC3339Nano, meta.Expires)
	if err != nil {
		return ArtifactSig{}, errWithCause(ErrArtifactExpired, fmt.Errorf("invalid expires %q: %w", meta.Expires, err))
	}
	if now.After(expiresAt) {
		return ArtifactSig{}, errWithDetail(ErrArtifactExpired, fmt.Sprintf("expired at %s (now %s)", expiresAt.UTC().Format(time.RFC3339Nano), now.UTC().Format(time.RFC3339Nano)))
	}

	// Signer checks.
	if len(meta.Signers) == 0 {
		return ArtifactSig{}, errWithDetail(ErrBadSignature, "no signers present")
	}

	canon, err := Canonical(meta.unsigned())
	if err != nil {
		return ArtifactSig{}, errWithCause(ErrBadSignature, err)
	}

	for _, s := range meta.Signers {
		if !trust.isAllowedSigner(meta.Kind, s.KeyID) {
			return ArtifactSig{}, errWithDetail(ErrDisallowedSigner, fmt.Sprintf("key_id %q not allowed for kind %q", s.KeyID, meta.Kind))
		}
		pub, ok := trust.Keys[s.KeyID]
		if !ok || len(pub) != ed25519.PublicKeySize {
			return ArtifactSig{}, errWithDetail(ErrDisallowedSigner, fmt.Sprintf("key_id %q not in trust store", s.KeyID))
		}
		sigBytes, err := decodeCanonicalBase64Sig(s.Sig)
		if err != nil {
			return ArtifactSig{}, errWithCause(ErrBadSignature, err)
		}
		if !ed25519.Verify(pub, canon, sigBytes) {
			return ArtifactSig{}, errWithDetail(ErrBadSignature, fmt.Sprintf("ed25519 verification failed for key_id %q", s.KeyID))
		}
	}

	return meta, nil
}

// validateJSONNoDuplicates parses raw as a single JSON value, rejecting duplicate object keys
// at any nesting depth and trailing tokens. If requireObject is true, the root value must be a JSON object.
func validateJSONNoDuplicates(raw []byte, requireObject bool) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()

	first, err := dec.Token()
	if err != nil {
		return err
	}
	if requireObject {
		if d, ok := first.(json.Delim); !ok || d != '{' {
			return errors.New("root JSON value must be an object")
		}
	}

	if d, ok := first.(json.Delim); ok {
		if err := walkJSONContainer(dec, d); err != nil {
			return err
		}
	}

	if _, err := dec.Token(); err != io.EOF {
		if err == nil {
			return errors.New("trailing data after root JSON value")
		}
		return err
	}
	return nil
}

func walkJSONContainer(dec *json.Decoder, open json.Delim) error {
	if open == '{' {
		seen := make(map[string]bool)
		for dec.More() {
			kt, err := dec.Token()
			if err != nil {
				return err
			}
			key, ok := kt.(string)
			if !ok {
				return fmt.Errorf("expected object key string, got %T", kt)
			}
			if seen[key] {
				return fmt.Errorf("duplicate JSON object key %q", key)
			}
			seen[key] = true

			vt, err := dec.Token()
			if err != nil {
				return err
			}
			if d, ok := vt.(json.Delim); ok {
				if err := walkJSONContainer(dec, d); err != nil {
					return err
				}
			}
		}
		end, err := dec.Token()
		if err != nil {
			return err
		}
		if d, ok := end.(json.Delim); !ok || d != '}' {
			return errors.New("expected closing '}'")
		}
		return nil
	}

	if open == '[' {
		for dec.More() {
			vt, err := dec.Token()
			if err != nil {
				return err
			}
			if d, ok := vt.(json.Delim); ok {
				if err := walkJSONContainer(dec, d); err != nil {
					return err
				}
			}
		}
		end, err := dec.Token()
		if err != nil {
			return err
		}
		if d, ok := end.(json.Delim); !ok || d != ']' {
			return errors.New("expected closing ']'")
		}
		return nil
	}

	return fmt.Errorf("unexpected delimiter %v", open)
}

// ParseOwnerKeys parses owner-keys.json, shared by trellis-boot (core swap) and trellisd
// (release activation): {"keys": {"<id>": "<base64 ed25519>"}} or the bare id->key map.
func ParseOwnerKeys(b []byte) (map[string]ed25519.PublicKey, error) {
	var doc struct{ Keys map[string]ed25519.PublicKey }
	var keys map[string]ed25519.PublicKey
	if json.Unmarshal(b, &doc) == nil && doc.Keys != nil {
		keys = doc.Keys
	} else if err := json.Unmarshal(b, &keys); err != nil {
		return nil, fmt.Errorf("parse owner keys JSON: %w", err)
	}
	for id, pub := range keys {
		if strings.TrimSpace(id) == "" || len(pub) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("owner keys: invalid ed25519 public key for %q", id)
		}
	}
	if len(keys) == 0 {
		return nil, fmt.Errorf("owner keys: no keys provided")
	}
	return keys, nil
}
