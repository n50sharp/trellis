package realm

// Minion pin store, highest epoch seen and the realm/epoch fence (spec 006 scenarios 3 and 5, design
// decision 2, story E11-S02). The overlord exports a pin file (trellisd realm export-pin); the admin installs
// it on the minion (trellisd realm pin <file>).

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/ledger"
)

// File names inside <state>/realm on a minion.
const (
	PinFile     = "pin.json"
	HighestFile = "highest_epoch"
)

// Pin is what a minion trusts about its overlord. RealmPub is the hex realm public key; Epoch is the epoch
// at export time. OverlordNodeKey, OverlordAddr and OverlordHost are also the cached overlord used when the
// tailnet peer list is unavailable (scenario 3).
type Pin struct {
	RealmID         string `json:"realm_id"`
	RealmPub        string `json:"realm_pub"`
	Epoch           int64  `json:"epoch"`
	OverlordNodeKey string `json:"overlord_node_key"`
	OverlordAddr    string `json:"overlord_addr,omitempty"`
	OverlordHost    string `json:"overlord_host,omitempty"`
}

// PublicKey decodes RealmPub.
func (p Pin) PublicKey() (ed25519.PublicKey, error) {
	b, err := hex.DecodeString(p.RealmPub)
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil, errs.New(errs.EBadRequest, "realm: pin realm_pub is not a hex Ed25519 public key")
	}
	return ed25519.PublicKey(b), nil
}

func (p Pin) validate() error {
	if !validRealmID(p.RealmID) {
		return errs.New(errs.EBadRequest, "realm: pin realm_id missing or not r_...")
	}
	if _, err := p.PublicKey(); err != nil {
		return err
	}
	if p.Epoch < 1 {
		return errs.New(errs.EBadRequest, "realm: pin epoch must be >= 1")
	}
	if strings.TrimSpace(p.OverlordNodeKey) == "" {
		return errs.New(errs.EBadRequest, "realm: pin overlord_node_key missing")
	}
	return nil
}

// ExportPin returns the pin for this identity with the given overlord tailnet node key, address and host.
func (i *Identity) ExportPin(nodeKey, addr, host string) Pin {
	return Pin{
		RealmID: i.realmID, RealmPub: hex.EncodeToString(i.PublicKey()), Epoch: i.Epoch(),
		OverlordNodeKey: nodeKey, OverlordAddr: addr, OverlordHost: host,
	}
}

// Export writes the pin JSON of id to file (replacing it atomically). The pin holds only public values.
func Export(file string, id *Identity, nodeKey, addr, host string) error {
	p := id.ExportPin(nodeKey, addr, host)
	if err := p.validate(); err != nil {
		return err
	}
	b, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("realm: encode pin: %v", err))
	}
	if err := writeAtomic(file, append(b, '\n')); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("realm: write pin: %v", err))
	}
	return nil
}

// ParsePin decodes and validates a pin (unknown fields refused).
func ParsePin(b []byte) (Pin, error) {
	var p Pin
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return Pin{}, errs.New(errs.EBadRequest, fmt.Sprintf("realm: pin is not valid JSON: %v", err))
	}
	if err := p.validate(); err != nil {
		return Pin{}, err
	}
	return p, nil
}

// PinStore is the minion's stored pin and highest epoch seen. Methods are safe for concurrent use.
type PinStore struct {
	dir string

	mu      sync.Mutex
	pin     Pin
	pub     ed25519.PublicKey
	highest int64
}

// Install reads a pin file and stores it in stateDir. Re-installing a pin of the same realm updates the
// overlord fields and keeps the highest epoch seen (never lowered). A pin of another realm is refused with
// E_CONFLICT unless force is true, which resets the highest epoch to the new pin's epoch.
func Install(stateDir, file string, force bool) (*PinStore, error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, errs.New(errs.EBadRequest, fmt.Sprintf("realm: read pin file: %v", err))
	}
	p, err := ParsePin(b)
	if err != nil {
		return nil, err
	}
	dir, err := prepareDir(stateDir)
	if err != nil {
		return nil, err
	}
	highest := p.Epoch
	old, err := OpenPinStore(stateDir)
	switch {
	case err == nil:
		if old.pin.RealmID != p.RealmID || old.pin.RealmPub != p.RealmPub {
			if !force {
				return nil, errs.New(errs.EConflict, fmt.Sprintf("realm: already pinned to realm %s; installing realm %s needs force", old.pin.RealmID, p.RealmID))
			}
		} else if old.highest > highest {
			highest = old.highest
		}
	case errCodeOf(err) == errs.ENotFound:
	default:
		return nil, err
	}
	s := &PinStore{dir: dir}
	// Highest first: a crash between the two writes leaves a higher, never a lower, fence.
	if err := s.writeHighest(highest); err != nil {
		return nil, err
	}
	if err := s.writePin(p); err != nil {
		return nil, err
	}
	return OpenPinStore(stateDir)
}

// OpenPinStore loads the stored pin; E_NOT_FOUND when no pin is installed.
func OpenPinStore(stateDir string) (*PinStore, error) {
	dir, err := realmDir(stateDir)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(filepath.Join(dir, PinFile))
	if isNotExist(err) {
		return nil, errs.New(errs.ENotFound, "realm: no pin installed (run trellisd realm pin <file>)")
	}
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: read pin: %v", err))
	}
	p, err := ParsePin(b)
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: stored pin is corrupt: %v", err))
	}
	pub, _ := p.PublicKey()
	s := &PinStore{dir: dir, pin: p, pub: pub, highest: p.Epoch}
	switch v, err := readTrim(filepath.Join(dir, HighestFile)); {
	case err == nil:
		n, perr := strconv.ParseInt(v, 10, 64)
		if perr != nil || n < 1 {
			return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: highest epoch file holds %q", v))
		}
		if n > s.highest {
			s.highest = n
		}
	case !isNotExist(err):
		return nil, errs.New(errs.EInternal, fmt.Sprintf("realm: read highest epoch: %v", err))
	}
	return s, nil
}

func (s *PinStore) writePin(p Pin) error {
	b, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("realm: encode pin: %v", err))
	}
	if err := writeAtomic(filepath.Join(s.dir, PinFile), append(b, '\n')); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("realm: write pin: %v", err))
	}
	return nil
}

func (s *PinStore) writeHighest(n int64) error {
	if err := writeAtomic(filepath.Join(s.dir, HighestFile), []byte(strconv.FormatInt(n, 10)+"\n")); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("realm: write highest epoch: %v", err))
	}
	return nil
}

// Pin returns the stored pin.
func (s *PinStore) Pin() Pin {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pin
}

// Highest returns the highest realm epoch seen.
func (s *PinStore) Highest() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.highest
}

// Observe records an epoch seen on a verified overlord message: it raises and persists the highest epoch and
// never lowers it. It returns the highest epoch after the call.
func (s *PinStore) Observe(epoch int64) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if epoch <= s.highest {
		return s.highest, nil
	}
	if err := s.writeHighest(epoch); err != nil {
		return s.highest, err
	}
	s.highest = epoch
	return s.highest, nil
}

// UpdateOverlord refreshes the cached overlord node key, address and host (empty values keep the old one).
func (s *PinStore) UpdateOverlord(nodeKey, addr, host string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.pin
	if nodeKey != "" {
		p.OverlordNodeKey = nodeKey
	}
	if addr != "" {
		p.OverlordAddr = addr
	}
	if host != "" {
		p.OverlordHost = host
	}
	if p == s.pin {
		return nil
	}
	if err := s.writePin(p); err != nil {
		return err
	}
	s.pin = p
	return nil
}

// SenderID returns the envelope sender id of realm-signed messages for this pin.
func (s *PinStore) SenderID() string { return KeyFingerprint(s.pub) }

// Pins returns envelope.Pins for envelope.Open: the pinned realm, MinEpoch = highest epoch seen, the realm
// key as the only sender, and the default v1 known and privileged kinds (callers may replace the kind maps).
func (s *PinStore) Pins() envelope.Pins {
	s.mu.Lock()
	defer s.mu.Unlock()
	return envelope.Pins{
		Realm:           s.pin.RealmID,
		MinEpoch:        s.highest,
		Senders:         map[string]ed25519.PublicKey{KeyFingerprint(s.pub): s.pub},
		KnownKinds:      envelope.DefaultKnownKinds(),
		PrivilegedKinds: envelope.DefaultPrivilegedKinds(),
	}
}

// Reason is a peer_rejected reason (schema/v1/events.json peer_rejected.reason).
type Reason string

const (
	ReasonForeignRealm   Reason = "foreign_realm"
	ReasonStaleEpoch     Reason = "stale_epoch"
	ReasonBadSignature   Reason = "bad_signature"
	ReasonUnsigned       Reason = "unsigned"
	ReasonUnknownKind    Reason = "unknown_kind"
	ReasonOriginMismatch Reason = "origin_mismatch"
	ReasonBadSchema      Reason = "bad_schema"
	ReasonImpostor       Reason = "impostor"
	ReasonDuplicate      Reason = "duplicate"
)

// Fence checks realm and epoch of an envelope against the pin: "" when accepted, foreign_realm or
// stale_epoch when refused. It does not verify the signature (envelope.Open with Pins() does both). The
// caller appends peer_rejected for a refused message (PeerRejectedEvent).
func (s *PinStore) Fence(env envelope.Envelope) Reason {
	s.mu.Lock()
	defer s.mu.Unlock()
	if env.Realm != s.pin.RealmID {
		return ReasonForeignRealm
	}
	if env.Epoch < s.highest {
		return ReasonStaleEpoch
	}
	return ""
}

// ReasonFromOpenErr maps an envelope.Open error to a peer_rejected reason ("" for nil).
func ReasonFromOpenErr(err error) Reason {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, envelope.ErrWrongRealm):
		return ReasonForeignRealm
	case errors.Is(err, envelope.ErrLowerEpoch):
		return ReasonStaleEpoch
	case errors.Is(err, envelope.ErrUnknownKind):
		return ReasonUnknownKind
	case errors.Is(err, envelope.ErrPrivilegedKind):
		return ReasonOriginMismatch
	case errors.Is(err, envelope.ErrUnpinnedSender):
		return ReasonImpostor
	case errors.Is(err, envelope.ErrMalformedEnvelope), errors.Is(err, envelope.ErrUnknownVersion):
		return ReasonBadSchema
	default:
		return ReasonBadSignature
	}
}

// PeerRejectedEvent builds the peer_rejected ledger event for a refused envelope.
func PeerRejectedEvent(reason Reason, env envelope.Envelope, peerAddr, detail string) (ledger.Event, error) {
	return newEvent(events.KindPeerRejected, Principal, map[string]any{
		"reason": string(reason), "sender": env.Sender, "kind": env.Kind, "msg_id": env.MsgID,
		"realm_id": env.Realm, "epoch": env.Epoch, "peer_addr": peerAddr, "detail": detail,
	})
}
