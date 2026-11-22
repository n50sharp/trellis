// Package cred implements the realm-signed channel credential, the node key rotation proof and the
// root-only fleetd key and credential files: spec 007 design decisions 7 and 8, story E12-S03,
// docs/spec/03-architecture.md key table ("Node key (Ed25519)"), schema/v1/fleet/payloads/cred.renew.reply.json.
package cred

import (
	"bytes"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
)

// Skew is the clock skew Verify allows on issued_at and expires.
const Skew = 30 * time.Second

// Credential is the channel credential, presented as the NATS connect token. Sig is the realm key's Ed25519
// signature over the JCS form of every other field.
type Credential struct {
	V          int       `json:"v"`
	NodeID     string    `json:"node_id"`
	TailnetKey string    `json:"tailnet_key"`
	NodePub    string    `json:"node_pub"`
	Scopes     []string  `json:"scopes"`
	Realm      string    `json:"realm"`
	Epoch      int64     `json:"epoch"`
	IssuedAt   time.Time `json:"issued_at"`
	Expires    time.Time `json:"expires"`
	Sig        []byte    `json:"sig,omitempty"`
}

func bad(code, msg string) error { return errs.New(code, "cred: "+msg) }

// signed returns the JCS bytes the signature covers (all fields but sig).
func signed(c Credential) ([]byte, error) {
	c.Sig = nil
	b, err := envelope.Canonical(c)
	if err != nil {
		return nil, bad(errs.E_BAD_REQUEST, err.Error())
	}
	return b, nil
}

// Issue signs f with the realm key (for example realm key material behind a crypto.Signer) for ttl. It sets
// v 1, issued_at (now when zero, whole seconds UTC) and expires, and returns the credential and its token
// "tc1.<b64url JCS json>.<b64url sig>".
func Issue(signer crypto.Signer, f Credential, ttl time.Duration) (Credential, string, error) {
	if signer == nil {
		return Credential{}, "", bad(errs.E_BAD_REQUEST, "signer required")
	}
	if ttl <= 0 {
		return Credential{}, "", bad(errs.E_BAD_REQUEST, "ttl must be positive")
	}
	if f.Scopes == nil {
		f.Scopes = []string{}
	}
	if f.IssuedAt.IsZero() {
		f.IssuedAt = time.Now()
	}
	f.V, f.IssuedAt = 1, f.IssuedAt.UTC().Truncate(time.Second)
	f.Expires = f.IssuedAt.Add(ttl)
	raw, err := signed(f)
	if err != nil {
		return Credential{}, "", err
	}
	if f.Sig, err = signer.Sign(rand.Reader, raw, crypto.Hash(0)); err != nil {
		return Credential{}, "", bad(errs.E_INTERNAL, "sign: "+err.Error())
	}
	return f, Token(f), nil
}

// Token returns the connect token form of a signed credential.
func Token(c Credential) string {
	raw, _ := signed(c)
	enc := base64.RawURLEncoding.EncodeToString
	return "tc1." + enc(raw) + "." + enc(c.Sig)
}

// Verify parses a token and checks it against the realm public key at now: E_BAD_REQUEST for a malformed
// token, E_BAD_SIGNATURE for a wrong signature or key, E_EXPIRED past expires plus Skew. The caller still
// checks realm, epoch, the WhoIs node key and the registry row.
func Verify(token string, realmPub ed25519.PublicKey, now time.Time) (Credential, error) {
	p := strings.Split(token, ".")
	if len(p) != 3 || p[0] != "tc1" {
		return Credential{}, bad(errs.E_BAD_REQUEST, "malformed token")
	}
	raw, err1 := base64.RawURLEncoding.DecodeString(p[1])
	sig, err2 := base64.RawURLEncoding.DecodeString(p[2])
	canon, err3 := envelope.Canonical(raw)
	if err1 != nil || err2 != nil || err3 != nil || !bytes.Equal(raw, canon) {
		return Credential{}, bad(errs.E_BAD_REQUEST, "malformed token")
	}
	var c Credential
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil || c.Sig != nil {
		return Credential{}, bad(errs.E_BAD_REQUEST, "malformed token")
	}
	c.Sig = sig
	return c, check(c, raw, realmPub, now)
}

// VerifyCred checks a credential in object form (cred.renew.reply, cred.json) like Verify.
func VerifyCred(c Credential, realmPub ed25519.PublicKey, now time.Time) error {
	raw, err := signed(c)
	if err != nil {
		return err
	}
	return check(c, raw, realmPub, now)
}

func check(c Credential, raw []byte, realmPub ed25519.PublicKey, now time.Time) error {
	if len(realmPub) != ed25519.PublicKeySize || !ed25519.Verify(realmPub, raw, c.Sig) {
		return bad(errs.E_BAD_SIGNATURE, "credential signature does not verify")
	}
	switch {
	case c.V != 1 || c.NodeID == "" || !c.IssuedAt.Before(c.Expires):
		return bad(errs.E_BAD_REQUEST, "invalid credential")
	case now.After(c.Expires.Add(Skew)):
		return bad(errs.E_EXPIRED, "credential expired")
	case now.Add(Skew).Before(c.IssuedAt):
		return bad(errs.E_BAD_REQUEST, "credential issued in the future")
	}
	return nil
}

// RenewAt is when the holder renews: issued_at plus half the life.
func RenewAt(c Credential) time.Time { return c.IssuedAt.Add(c.Expires.Sub(c.IssuedAt) / 2) }
