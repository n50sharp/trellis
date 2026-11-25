// Spec 013 design decision 5 (E23-S01): the realm key is sealed to an owner X25519 key; stdlib only.
package backup

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
)

const sealInfo = "trellis-backup-realm-key-v1"

// GenerateOwnerKey returns a new owner key as (private PEM, public PEM).
func GenerateOwnerKey() (privPEM, pubPEM []byte, err error) {
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	pr, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		return nil, nil, err
	}
	pu, err := x509.MarshalPKIXPublicKey(k.PublicKey())
	if err != nil {
		return nil, nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pr}),
		pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pu}), nil
}

// ParsePublic and ParsePrivate read the PEM files GenerateOwnerKey writes.
func ParsePublic(p []byte) (*ecdh.PublicKey, error) {
	b, _ := pem.Decode(p)
	if b == nil {
		return nil, errors.New("owner key: not PEM")
	}
	k, err := x509.ParsePKIXPublicKey(b.Bytes)
	if err != nil {
		return nil, err
	}
	pub, ok := k.(*ecdh.PublicKey)
	if !ok {
		return nil, errors.New("owner key: not X25519")
	}
	return pub, nil
}

func ParsePrivate(p []byte) (*ecdh.PrivateKey, error) {
	b, _ := pem.Decode(p)
	if b == nil {
		return nil, errors.New("owner key: not PEM")
	}
	k, err := x509.ParsePKCS8PrivateKey(b.Bytes)
	if err != nil {
		return nil, err
	}
	priv, ok := k.(*ecdh.PrivateKey)
	if !ok {
		return nil, errors.New("owner key: not X25519")
	}
	return priv, nil
}

// Fingerprint is the first 16 hex chars of sha256 over the raw public key.
func Fingerprint(pub *ecdh.PublicKey) string {
	s := sha256.Sum256(pub.Bytes())
	return hex.EncodeToString(s[:8])
}

func aead(priv *ecdh.PrivateKey, pub *ecdh.PublicKey) (cipher.AEAD, error) {
	shared, err := priv.ECDH(pub)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, shared, nil, sealInfo, 32)
	if err != nil {
		return nil, err
	}
	blk, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(blk)
}

// Seal encrypts plaintext to pub: ephemeral pub (32) || nonce (12) || AES-256-GCM ciphertext.
func Seal(pub *ecdh.PublicKey, plaintext []byte) ([]byte, error) {
	eph, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	g, err := aead(eph, pub)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	out := append(eph.PublicKey().Bytes(), nonce...)
	return g.Seal(out, nonce, plaintext, nil), nil
}

// Open reverses Seal with the owner private key.
func Open(priv *ecdh.PrivateKey, sealed []byte) ([]byte, error) {
	if len(sealed) < 32+12+16 {
		return nil, errors.New("sealed data too short")
	}
	eph, err := ecdh.X25519().NewPublicKey(sealed[:32])
	if err != nil {
		return nil, err
	}
	g, err := aead(priv, eph)
	if err != nil {
		return nil, err
	}
	return g.Open(nil, sealed[32:44], sealed[44:], nil)
}
