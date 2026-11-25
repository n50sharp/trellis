// Spec 013 T179 (docs/spec/03-architecture.md 6.8, principle 10; E10-S03): the overlord's policy publish front door
// POST /canvas/policy/publish. The owner publishes; the core checks, signs with the realm key, versions, swaps its
// own engine and pushes the bundle object and policy.bundle to every active minion.
package fleetd

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/blob"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
)

// policySendObject sends the bundle blob to one node (a seam so tests can skip the NATS stream setup).
var policySendObject = func(r *Runtime, ctx context.Context, to string, ref blob.Hash) error {
	_, err := r.SendObject(ctx, to, ref)
	return err
}

// policyRoutes registers POST /canvas/policy/publish.
func (r *Runtime) policyRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /canvas/policy/publish", func(w http.ResponseWriter, q *http.Request) {
		login, ok := r.missionOwner(w, q)
		if !ok {
			return
		}
		var in struct {
			Policies   string              `json:"policies"`
			Schema     string              `json:"schema"`
			Golden     []policy.GoldenCase `json:"golden"`
			Note       string              `json:"note"`
			RollbackOf string              `json:"rollback_of"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, q.Body, 4<<20)).Decode(&in); err != nil {
			canvasErr(w, errs.New(errs.EBadRequest, "policy: bad JSON body"))
			return
		}
		code, out := r.publishPolicy(q.Context(), "human:"+login, in.Schema, in.Policies, in.Golden, in.Note, in.RollbackOf)
		writeJSON(w, code, out)
	})
}

func (r *Runtime) publishPolicy(ctx context.Context, by, schema, pol string, golden []policy.GoldenCase, note, rollbackOf string) (int, map[string]any) {
	fail := func(code int, e string, msg string) (int, map[string]any) {
		return code, map[string]any{"ok": false, "error": e, "message": msg}
	}
	store := policy.OpenStore(r.cfg.StateDir)
	if rollbackOf != "" {
		_, files, err := store.Get(rollbackOf)
		if err != nil {
			return fail(http.StatusNotFound, errs.ENotFound, err.Error())
		}
		schema, pol = files["schema"], files["policies"]
		golden = nil
		_ = json.Unmarshal([]byte(files["golden"]), &golden)
	}
	if schema == "" {
		if _, files, err := store.Get(store.Current().Version); err == nil {
			schema = files["schema"]
		}
	}
	res, err := policy.CheckIn(policy.CheckRequest{Schema: schema, Policies: pol, Golden: golden}, policy.PackagedDir)
	if err != nil {
		return fail(http.StatusInternalServerError, errs.EUnavailable, err.Error())
	}
	if len(res.Errors) > 0 {
		return http.StatusBadRequest, map[string]any{"ok": false, "error": errs.EBadRequest, "errors": res.Errors}
	}
	if !res.OK {
		return http.StatusConflict, map[string]any{"ok": false, "error": errs.EConflict, "golden": res.Golden}
	}
	list, err := store.List()
	if err != nil {
		return fail(http.StatusInternalServerError, errs.EUnavailable, err.Error())
	}
	last, _ := strconv.Atoi(list[len(list)-1].Version)
	version := strconv.Itoa(last + 1)
	raw, _ := envelope.Canonical(policyDoc{Schema: schema, Policies: pol, Golden: golden})
	sig, err := r.signPolicy(version, raw)
	if err != nil {
		return fail(http.StatusInternalServerError, errs.EUnavailable, err.Error())
	}
	parent := store.Current().Version
	vi, err := store.Save(policy.SaveInput{Schema: []byte(schema), Policies: []byte(pol), Golden: golden, By: by, Note: note,
		RollbackOf: rollbackOf, Sig: sig})
	if err == nil && r.cfg.Policy != nil {
		err = r.cfg.Policy.Swap(policy.Bundle{Version: vi.Version, Schema: []byte(schema), Policies: []byte(pol)})
	}
	if err == nil {
		err = store.SetCurrent(vi.Version)
	}
	if err != nil {
		return fail(http.StatusInternalServerError, errs.EUnavailable, err.Error())
	}
	g := map[string]any{"passed": res.Golden.Passed, "total": res.Golden.Total}
	sha := func(s string) string { h := sha256.Sum256([]byte(s)); return hex.EncodeToString(h[:]) }
	files := []map[string]any{{"name": "schema.cedarschema", "sha256": sha(schema)}, {"name": "policies.cedar", "sha256": sha(pol)}}
	pv := audit.PolicyVersion{Version: vi.Version, Hash: vi.Hash, By: by, Parent: parent, Note: note, RollbackOf: rollbackOf,
		Golden: g, Files: files, Result: "applied"}
	if r.cfg.Recorder != nil {
		if _, err := r.cfg.Recorder.PolicyPublished(ctx, audit.Meta{Actor: by}, pv); err != nil {
			r.cfg.Logf("fleetd: policy_published: %v", err)
		}
		if _, err := r.cfg.Recorder.PolicyApplied(ctx, audit.Meta{Actor: Principal}, pv); err != nil {
			r.cfg.Logf("fleetd: policy_applied: %v", err)
		}
	}
	sent := r.pushPolicy(ctx, policyBundleMsg{Version: vi.Version, Hash: vi.Hash, Parent: parent, By: by,
		Sig: sig, At: time.Now().UTC().Format(time.RFC3339)}, raw)
	return http.StatusOK, map[string]any{"ok": true, "version": vi.Version, "hash": vi.Hash, "golden": g, "sent_to": sent}
}

// pushPolicy sends the bundle object, then policy.bundle, to every active minion; it returns the node ids reached.
func (r *Runtime) pushPolicy(ctx context.Context, m policyBundleMsg, raw []byte) []string {
	sent := []string{}
	if r.cfg.Blobs == nil {
		return sent
	}
	ref, err := r.cfg.Blobs.Put(strings.NewReader(string(raw)))
	if err != nil {
		r.cfg.Logf("fleetd: policy blob: %v", err)
		return sent
	}
	m.ObjRef = string(ref)
	for _, id := range r.activeNodeIDs(ctx) {
		if err := policySendObject(r, ctx, id, ref); err != nil {
			r.cfg.Logf("fleetd: policy object to %s: %v", id, err)
			continue
		}
		if err := r.Link().SendTo("policy.bundle", id, m); err != nil {
			r.cfg.Logf("fleetd: policy.bundle to %s: %v", id, err)
			continue
		}
		sent = append(sent, id)
	}
	return sent
}

// signPolicy signs the bundle document with the realm key as an artifact of kind policy.
func (r *Runtime) signPolicy(version string, raw []byte) (json.RawMessage, error) {
	seed, err := os.ReadFile(filepath.Join(r.cfg.StateDir, realm.Dir, realm.RealmKeyFile))
	if err != nil {
		return nil, err
	}
	b, err := hex.DecodeString(strings.TrimSpace(string(seed)))
	if err != nil || len(b) != ed25519.SeedSize {
		return nil, errs.New(errs.EUnavailable, "policy: realm key unreadable")
	}
	key := ed25519.NewKeyFromSeed(b)
	meta, err := envelope.SignArtifact(envelope.ArtifactSig{V: 1, Kind: "policy", Name: "policy", Version: version,
		Expires: time.Now().UTC().AddDate(10, 0, 0).Format(time.RFC3339)}, raw, realm.KeyFingerprint(key.Public().(ed25519.PublicKey)), key)
	if err != nil {
		return nil, err
	}
	return json.Marshal(meta)
}
