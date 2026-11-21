package broker

// Node approval key, ApprovalGrant signing and verification, durable used-grants table
// (docs/spec/05-design.md section 7.3; plan decisions 1 and 2).

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/vault"
)

// ApprovalKeyFile is the node approval key file (Ed25519 seed, hex) in the core state (vault) directory.
const ApprovalKeyFile = "approval.key"

// GrantType is the ApprovalGrant type tag.
const GrantType = "ApprovalGrant"

// Grant is a signed, time-boxed approval for exactly one action digest (design 7.3).
type Grant struct {
	V            int    `json:"v"`
	Type         string `json:"type"`
	GrantID      string `json:"grant_id"`
	RequestID    string `json:"request_id"`
	ActionDigest string `json:"action_digest"`
	NodeID       string `json:"node_id"`
	Expires      string `json:"expires"`
	SingleUse    bool   `json:"single_use"`
	Approver     string `json:"approver"`
	KeyID        string `json:"key_id"`
	Sig          string `json:"sig,omitempty"`
}

func (g Grant) signingBytes() ([]byte, error) {
	g.Sig = ""
	return envelope.Canonical(g)
}

// KeyID names a public key: "node:" plus the first 16 hex digits of SHA-256(pub).
func KeyID(prefix string, pub ed25519.PublicKey) string {
	s := sha256.Sum256(pub)
	return prefix + ":" + hex.EncodeToString(s[:8])
}

// Signer holds the node approval key. The private half never leaves the core.
type Signer struct {
	KeyID string
	key   ed25519.PrivateKey
}

// Public returns the signer's public key.
func (s *Signer) Public() ed25519.PublicKey { return s.key.Public().(ed25519.PublicKey) }

// LoadOrCreateNodeKey opens the node approval key in stateDir, creating it on first use. The directory is
// prepared by vault.Open (owner-only permissions on Unix, protected SYSTEM/Administrators/owner DACL that
// new files inherit on Windows); the key file itself is written 0600.
func LoadOrCreateNodeKey(stateDir string) (*Signer, error) {
	if _, err := vault.Open(stateDir); err != nil {
		return nil, err
	}
	path := filepath.Join(stateDir, ApprovalKeyFile)
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		seed := make([]byte, ed25519.SeedSize)
		if _, err := rand.Read(seed); err != nil {
			return nil, errs.New(errs.EInternal, "broker: generate approval key")
		}
		if err := createExclusive(path, []byte(hex.EncodeToString(seed))); err != nil {
			if !errors.Is(err, os.ErrExist) {
				return nil, errs.New(errs.EInternal, fmt.Sprintf("broker: write approval key: %v", err))
			}
		}
		raw, err = os.ReadFile(path)
	}
	if err != nil {
		return nil, errs.New(errs.EInternal, fmt.Sprintf("broker: read approval key: %v", err))
	}
	seed, err := hex.DecodeString(string(trimSpace(raw)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, errs.New(errs.EInternal, "broker: approval key file is corrupt")
	}
	k := ed25519.NewKeyFromSeed(seed)
	clear(seed)
	return &Signer{KeyID: KeyID("node", k.Public().(ed25519.PublicKey)), key: k}, nil
}

func trimSpace(b []byte) []byte {
	for len(b) > 0 && (b[len(b)-1] == '\n' || b[len(b)-1] == '\r' || b[len(b)-1] == ' ') {
		b = b[:len(b)-1]
	}
	return b
}

func createExclusive(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	return f.Close()
}

// Sign fills KeyID, V, Type and Sig on g.
func (s *Signer) Sign(g Grant) (Grant, error) {
	g.V, g.Type, g.KeyID = 1, GrantType, s.KeyID
	msg, err := g.signingBytes()
	if err != nil {
		return Grant{}, errs.New(errs.EInternal, "broker: canonicalize grant")
	}
	g.Sig = base64.StdEncoding.EncodeToString(ed25519.Sign(s.key, msg))
	return g, nil
}

// TrustStore holds the approver keys a grant may be signed with (M1: the node key; M2 adds the overlord).
type TrustStore struct {
	mu   sync.RWMutex
	keys map[string]ed25519.PublicKey
}

// NewTrustStore returns a trust store holding the given signers' public keys.
func NewTrustStore(signers ...*Signer) *TrustStore {
	t := &TrustStore{keys: map[string]ed25519.PublicKey{}}
	for _, s := range signers {
		t.Add(s.KeyID, s.Public())
	}
	return t
}

// Add trusts pub under keyID.
func (t *TrustStore) Add(keyID string, pub ed25519.PublicKey) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.keys[keyID] = append(ed25519.PublicKey(nil), pub...)
}

func (t *TrustStore) key(id string) (ed25519.PublicKey, bool) {
	t.mu.RLock()
	defer t.mu.RUnlock()
	k, ok := t.keys[id]
	return k, ok
}

// Verify checks g's signature against the trust store, then its type, node id, expiry and action digest.
// Errors: E_BAD_SIGNATURE (unknown key, bad or altered signature), E_EXPIRED, E_FORBIDDEN (other node, other
// action digest, not single use).
func (t *TrustStore) Verify(g Grant, nodeID, digest string, now time.Time) error {
	pub, ok := t.key(g.KeyID)
	if !ok {
		return errs.New(errs.EBadSignature, "broker: grant signed by an untrusted key "+g.KeyID)
	}
	sig, err := base64.StdEncoding.DecodeString(g.Sig)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return errs.New(errs.EBadSignature, "broker: grant signature is malformed")
	}
	msg, err := g.signingBytes()
	if err != nil || !ed25519.Verify(pub, msg, sig) {
		return errs.New(errs.EBadSignature, "broker: grant signature does not verify")
	}
	if g.V != 1 || g.Type != GrantType || g.GrantID == "" || g.RequestID == "" {
		return errs.New(errs.EBadRequest, "broker: not a v1 ApprovalGrant")
	}
	if !g.SingleUse {
		return errs.New(errs.EForbidden, "broker: grant is not single use")
	}
	if g.NodeID != nodeID {
		return errs.New(errs.EForbidden, fmt.Sprintf("broker: grant is for node %q, not %q", g.NodeID, nodeID))
	}
	exp, err := time.Parse(time.RFC3339Nano, g.Expires)
	if err != nil {
		return errs.New(errs.EBadRequest, "broker: grant expires is not RFC 3339")
	}
	if !now.Before(exp) {
		return errs.New(errs.EExpired, "broker: grant expired at "+g.Expires)
	}
	if g.ActionDigest != digest {
		return errs.New(errs.EForbidden, "broker: grant action digest does not match the action")
	}
	return nil
}

// UsedGrants is the durable single-use table: grant ids already consumed, with their expiry so entries can
// be pruned once the grant could no longer verify anyway.
type UsedGrants struct {
	mu   sync.Mutex
	path string
	used map[string]string // grant id -> expires (RFC 3339)
}

// OpenUsedGrants loads (or creates) the table at path.
func OpenUsedGrants(path string) (*UsedGrants, error) {
	u := &UsedGrants{path: path, used: map[string]string{}}
	if err := readJSON(path, &u.used); err != nil {
		return nil, err
	}
	return u, nil
}

// Consume marks g used. A grant already used returns E_CONFLICT. The table is synced to disk before
// Consume returns, so a replay after a restart is refused too.
func (u *UsedGrants) Consume(g Grant, now time.Time) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if _, dup := u.used[g.GrantID]; dup {
		return errs.New(errs.EConflict, "broker: grant "+g.GrantID+" was already used")
	}
	next := make(map[string]string, len(u.used)+1)
	for id, exp := range u.used {
		if t, err := time.Parse(time.RFC3339Nano, exp); err == nil && now.After(t.Add(time.Hour)) {
			continue // expired an hour ago: Verify refuses it before Consume is reached
		}
		next[id] = exp
	}
	next[g.GrantID] = g.Expires
	if err := writeJSON(u.path, next); err != nil {
		return err
	}
	u.used = next
	return nil
}

// Used reports whether grantID was consumed.
func (u *UsedGrants) Used(grantID string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	_, ok := u.used[grantID]
	return ok
}

func readJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("broker: read %s: %v", filepath.Base(path), err))
	}
	if err := json.Unmarshal(b, v); err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("broker: %s is corrupt: %v", filepath.Base(path), err))
	}
	return nil
}

// writeJSON replaces path atomically: temp file in the same directory, fsync, rename.
func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return errs.New(errs.EInternal, "broker: encode "+filepath.Base(path))
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return errs.New(errs.EInternal, fmt.Sprintf("broker: write %s: %v", filepath.Base(path), err))
	}
	name := tmp.Name()
	_, werr := tmp.Write(b)
	if werr == nil {
		werr = tmp.Sync()
	}
	if cerr := tmp.Close(); werr == nil {
		werr = cerr
	}
	if werr == nil {
		werr = os.Rename(name, path)
	}
	if werr != nil {
		os.Remove(name)
		return errs.New(errs.EInternal, fmt.Sprintf("broker: write %s: %v", filepath.Base(path), werr))
	}
	return nil
}
