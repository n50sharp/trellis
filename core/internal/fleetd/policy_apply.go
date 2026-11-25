// Spec 013 T179 (docs/spec/03-architecture.md 6.8, E10-S03/S04): the minion side of policy.bundle. It fetches the
// bundle object, verifies the realm signature and that the version is newer, compiles, swaps, stores and acks
// with policy_applied (applied, or refused with the error).
package fleetd

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
)

// policyBundleMsg is the policy.bundle payload.
type policyBundleMsg struct {
	Version string          `json:"version"`
	Hash    string          `json:"hash"`
	Parent  string          `json:"parent"`
	By      string          `json:"by"`
	ObjRef  string          `json:"obj_ref"`
	Sig     json.RawMessage `json:"sig"`
	At      string          `json:"at"`
}

// policyDoc is the JCS bundle document the object carries.
type policyDoc struct {
	Schema   string              `json:"schema"`
	Policies string              `json:"policies"`
	Golden   []policy.GoldenCase `json:"golden"`
}

// policyMinion registers the policy.bundle handler.
func (r *Runtime) policyMinion() {
	r.OnKind("policy.bundle", func(env envelope.Envelope, _ fleet.Msg) error {
		var m policyBundleMsg
		if json.Unmarshal(env.Payload, &m) != nil {
			return nil
		}
		return r.applyBundle(context.Background(), m)
	})
}

// recordPolicy appends policy_applied for m with the given outcome.
func (r *Runtime) recordPolicy(ctx context.Context, m policyBundleMsg, parent string, perr error) {
	pv := audit.PolicyVersion{Version: m.Version, Hash: m.Hash, By: m.By, Parent: parent, Result: "applied"}
	if perr != nil {
		pv.Result, pv.Error = "refused", perr.Error()
	}
	if r.cfg.Recorder == nil {
		return
	}
	if _, err := r.cfg.Recorder.PolicyApplied(ctx, audit.Meta{Actor: Principal}, pv); err != nil {
		r.cfg.Logf("fleetd: policy_applied: %v", err)
	}
}

// applyBundle returns an error only when the object is not here yet (the message is redelivered).
func (r *Runtime) applyBundle(ctx context.Context, m policyBundleMsg) error {
	if r.cfg.Blobs == nil {
		r.recordPolicy(ctx, m, "", errors.New("no blob store"))
		return nil
	}
	rc, err := r.cfg.Blobs.Get(blob.Hash(m.ObjRef))
	if err != nil {
		return err
	}
	raw, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil {
		return err
	}
	store := policy.OpenStore(r.cfg.StateDir)
	parent := store.Current().Version
	err = r.installBundle(store, m, raw)
	r.recordPolicy(ctx, m, parent, err)
	return nil
}

func (r *Runtime) installBundle(store *policy.Store, m policyBundleMsg, raw []byte) error {
	ps := r.pins.Load()
	if ps == nil {
		return errors.New("no realm pin")
	}
	pub, err := ps.Pin().PublicKey()
	if err != nil {
		return err
	}
	id := realm.KeyFingerprint(pub)
	trust := envelope.ArtifactTrust{Keys: map[string]ed25519.PublicKey{id: pub}, AllowedSigners: map[string][]string{"policy": {id}}}
	if _, err = envelope.VerifyArtifact(m.Sig, raw, trust, time.Now()); err != nil {
		return fmt.Errorf("bad signature: %w", err)
	}
	have, _ := strconv.Atoi(store.Current().Version)
	if n, _ := strconv.Atoi(m.Version); n <= have {
		return fmt.Errorf("version %s is not newer than %d", m.Version, have)
	}
	var doc policyDoc
	if err = json.Unmarshal(raw, &doc); err != nil {
		return err
	}
	b := policy.Bundle{Version: m.Version, Schema: []byte(doc.Schema), Policies: []byte(doc.Policies)}
	if r.cfg.Policy != nil {
		err = r.cfg.Policy.Swap(b)
	} else {
		_, err = policy.NewEngine(b)
	}
	if err != nil {
		return err
	}
	if _, err = store.SaveAs(m.Version, policy.SaveInput{Schema: b.Schema, Policies: b.Policies, Golden: doc.Golden,
		By: m.By, Sig: m.Sig}); err != nil {
		return err
	}
	return store.SetCurrent(m.Version)
}
