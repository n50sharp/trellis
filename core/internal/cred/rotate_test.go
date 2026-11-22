package cred

import (
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func TestRotationProof(t *testing.T) {
	oldK, newK := key(t), key(t)
	req, err := NewRotation("m_1", oldK.Public().(ed25519.PublicKey), newK, t0)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyRotation(req, t0.Add(time.Minute)); err != nil {
		t.Fatalf("good proof: %v", err)
	}
	// The payload matches schema/v1/fleet/payloads/key.rotate.json (node_id rides in the envelope).
	b, _ := json.Marshal(req)
	if s := string(b); strings.Contains(s, "node_id") || !strings.Contains(s, `"proof":`) || !strings.Contains(s, `"old_pub":`) {
		t.Fatalf("payload %s", s)
	}
	if err := VerifyRotation(req, t0.Add(61*time.Second)); codeOf(err) != errs.E_EXPIRED {
		t.Fatalf("stale: %v", err)
	}
	if err := VerifyRotation(req, t0.Add(-61*time.Second)); codeOf(err) != errs.E_EXPIRED {
		t.Fatalf("future: %v", err)
	}
	other := hex.EncodeToString(key(t).Public().(ed25519.PublicKey))
	for name, edit := range map[string]func(r *RotationRequest){
		"node_id": func(r *RotationRequest) { r.NodeID = "m_2" },
		"old_pub": func(r *RotationRequest) { r.OldPub = other },
		"new_pub": func(r *RotationRequest) { r.NewPub = other },
		"ts":      func(r *RotationRequest) { r.TS = "2026-11-22T10:00:01Z" },
		"sig":     func(r *RotationRequest) { r.NewSig = append([]byte{r.NewSig[0] ^ 1}, r.NewSig[1:]...) },
	} {
		r := req
		edit(&r)
		if err := VerifyRotation(r, t0); codeOf(err) != errs.E_BAD_SIGNATURE {
			t.Fatalf("%s: want E_BAD_SIGNATURE, got %v", name, err)
		}
	}
	for name, edit := range map[string]func(r *RotationRequest){
		"same key": func(r *RotationRequest) { r.OldPub = r.NewPub },
		"bad hex":  func(r *RotationRequest) { r.NewPub = "zz" },
		"bad ts":   func(r *RotationRequest) { r.TS = "yesterday" },
		"no node":  func(r *RotationRequest) { r.NodeID = "" },
	} {
		r := req
		edit(&r)
		if err := VerifyRotation(r, t0); codeOf(err) != errs.E_BAD_REQUEST {
			t.Fatalf("%s: want E_BAD_REQUEST, got %v", name, err)
		}
	}
	// Signed by the old key instead of the new one: refused.
	forged, _ := NewRotation("m_1", oldK.Public().(ed25519.PublicKey), oldK, t0)
	forged.NewPub = req.NewPub
	if err := VerifyRotation(forged, t0); codeOf(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("old-key proof: %v", err)
	}
	if _, err := NewRotation("m_1", oldK.Public().(ed25519.PublicKey), nil, t0); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("nil newKey: %v", err)
	}
}

func TestDue(t *testing.T) {
	if Due(t0, 90, t0.Add(89*24*time.Hour)) || !Due(t0, 90, t0.Add(90*24*time.Hour)) {
		t.Fatal("90 days")
	}
	if !Due(t0, 0, t0.Add(90*24*time.Hour)) || Due(t0, 0, t0.Add(80*24*time.Hour)) {
		t.Fatal("default is 90 days")
	}
	if !Due(t0, 1, t0.Add(25*time.Hour)) {
		t.Fatal("1 day")
	}
}

func TestKeyCreated(t *testing.T) {
	state := t.TempDir()
	if _, err := KeyCreated(state); codeOf(err) != errs.E_NOT_FOUND {
		t.Fatalf("no key: %v", err)
	}
	k := key(t)
	if err := os.MkdirAll(filepath.Join(state, Dir), 0o700); err != nil {
		t.Fatal(err)
	}
	kp := filepath.Join(state, Dir, KeyFile)
	if err := os.WriteFile(kp, []byte(hex.EncodeToString(k.Seed())), 0o600); err != nil {
		t.Fatal(err)
	}
	mt := t0.Add(-100 * 24 * time.Hour)
	if err := os.Chtimes(kp, mt, mt); err != nil {
		t.Fatal(err)
	}
	got, err := KeyCreated(state)
	if err != nil || !got.Equal(mt) {
		t.Fatalf("from mtime: %v %v", got, err)
	}
	// key.json is written on first use; it wins over a later mtime change.
	now := time.Now()
	if err := os.Chtimes(kp, now, now); err != nil {
		t.Fatal(err)
	}
	if got, err := KeyCreated(state); err != nil || !got.Equal(mt) {
		t.Fatalf("from key.json: %v %v", got, err)
	}
	if !Due(got, 90, t0) {
		t.Fatal("100-day-old key is due")
	}
}
