package cred

import (
	"crypto/ed25519"
	"encoding/hex"
	"time"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
)

// RotationRequest is the key.rotate payload (schema/v1/fleet/payloads/key.rotate.json). NodeID is the
// envelope sender's node id and is not in the payload. NewSig ("proof") is the new key's signature over the
// JCS form of {node_id, old_pub, new_pub, ts}; the envelope carrying it is sealed by the old key.
type RotationRequest struct {
	NodeID string `json:"-"`
	OldPub string `json:"old_pub"`
	NewPub string `json:"new_pub"`
	TS     string `json:"ts"`
	NewSig []byte `json:"proof"`
}

func proofBytes(r RotationRequest) ([]byte, error) {
	return envelope.Canonical(map[string]string{
		"node_id": r.NodeID, "old_pub": r.OldPub, "new_pub": r.NewPub, "ts": r.TS,
	})
}

// NewRotation builds the request for nodeID moving from oldPub to newKey at now.
func NewRotation(nodeID string, oldPub ed25519.PublicKey, newKey ed25519.PrivateKey, now time.Time) (RotationRequest, error) {
	if len(newKey) != ed25519.PrivateKeySize {
		return RotationRequest{}, bad(errs.E_BAD_REQUEST, "invalid new key")
	}
	if now.IsZero() {
		now = time.Now()
	}
	r := RotationRequest{NodeID: nodeID, OldPub: hex.EncodeToString(oldPub),
		NewPub: hex.EncodeToString(newKey.Public().(ed25519.PublicKey)), TS: now.UTC().Format(time.RFC3339)}
	b, err := proofBytes(r)
	if err != nil {
		return RotationRequest{}, bad(errs.E_INTERNAL, err.Error())
	}
	r.NewSig = ed25519.Sign(newKey, b)
	return r, nil
}

// VerifyRotation checks the new key's proof and that ts is within 60 s of now. The caller checks that the
// envelope was sealed by OldPub and that OldPub is the node's registered key.
func VerifyRotation(r RotationRequest, now time.Time) error {
	oldPub, err1 := hex.DecodeString(r.OldPub)
	newPub, err2 := hex.DecodeString(r.NewPub)
	ts, err3 := time.Parse(time.RFC3339, r.TS)
	if err1 != nil || err2 != nil || err3 != nil || len(oldPub) != ed25519.PublicKeySize ||
		len(newPub) != ed25519.PublicKeySize || r.OldPub == r.NewPub || r.NodeID == "" {
		return bad(errs.E_BAD_REQUEST, "invalid rotation request")
	}
	b, err := proofBytes(r)
	if err != nil || !ed25519.Verify(newPub, b, r.NewSig) {
		return bad(errs.E_BAD_SIGNATURE, "rotation proof does not verify")
	}
	if d := now.Sub(ts); d > time.Minute || d < -time.Minute {
		return bad(errs.E_EXPIRED, "rotation request is stale")
	}
	return nil
}

// Due reports whether a node key created at created is due for rotation at now (rotateDays <= 0 means 90).
func Due(created time.Time, rotateDays int, now time.Time) bool {
	if rotateDays <= 0 {
		rotateDays = 90
	}
	return !now.Before(created.Add(time.Duration(rotateDays) * 24 * time.Hour))
}
