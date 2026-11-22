package fleetd

// Overlord join service on tsnet :4443 (T081): specs/007-m2-join-and-trust design decisions 2 to 4
// and 7, scenarios 1 and 3; docs/spec/03-architecture.md K13. POST /v1/join decides with
// join.Evaluate (identity from WhoIs, never the body) and issues the channel credential on approve;
// GET /get/<file> serves the install files of Config.GetDir.

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

type overlordExt struct {
	key ed25519.PrivateKey // realm key: signs channel credentials
}

// loadRealmKey reads the realm key the identity was loaded from (cred.Issue needs a signer).
func (r *Runtime) loadRealmKey() error {
	b, err := os.ReadFile(filepath.Join(r.cfg.StateDir, realm.Dir, realm.RealmKeyFile))
	seed, herr := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || herr != nil || len(seed) != ed25519.SeedSize {
		return errs.New(errs.EInternal, "fleetd: realm key unreadable")
	}
	r.ovx.key = ed25519.NewKeyFromSeed(seed)
	if !r.ovx.key.Public().(ed25519.PublicKey).Equal(r.ident.PublicKey()) {
		return errs.New(errs.EInternal, "fleetd: realm key does not match the realm identity")
	}
	return nil
}

// issueCred signs a channel credential for node n, valid CredTTLS seconds.
func (r *Runtime) issueCred(n registry.Node) (cred.Credential, error) {
	c, _, err := cred.Issue(r.ovx.key, cred.Credential{NodeID: n.NodeID, TailnetKey: n.TailnetNodeKey, NodePub: n.NodePub,
		Scopes: n.Scopes, Realm: r.ident.RealmID(), Epoch: r.ident.Epoch()}, time.Duration(r.cfg.CredTTLS)*time.Second)
	return c, err
}

// record appends a join, revoke or scope_change event through Config.Recorder.
func (r *Runtime) record(ctx context.Context, kind string, m audit.Membership) {
	rec, meta := r.cfg.Recorder, audit.Meta{Actor: Principal}
	if rec == nil {
		r.cfg.Logf("fleetd: no recorder for %s %+v", kind, m)
		return
	}
	if strings.Contains(m.By, ":") {
		meta.Actor = m.By
	}
	var err error
	switch kind {
	case events.KindJoin:
		_, err = rec.Join(ctx, meta, m)
	case events.KindRevoke:
		_, err = rec.Revoke(ctx, meta, m)
	default:
		_, err = rec.ScopeChange(ctx, meta, m)
	}
	if err != nil {
		r.cfg.Logf("fleetd: record %s: %v", kind, err)
	}
}

// handleJoin is POST /v1/join: 200 approve with a credential, 202 quarantine, 403 deny.
func (r *Runtime) handleJoin(w http.ResponseWriter, q *http.Request) {
	ctx := q.Context()
	p, err := r.node.WhoIs(ctx, q.RemoteAddr)
	if err != nil {
		writeJSON(w, http.StatusForbidden, join.Response{Outcome: join.Deny, Reason: join.ReasonBadRequest})
		return
	}
	if !r.ovd.ready.Load() || r.cfg.Policy == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": errs.EUnavailable})
		return
	}
	var req join.Request
	dec := json.NewDecoder(http.MaxBytesReader(w, q.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, join.Response{Outcome: join.Deny, Reason: join.ReasonBadRequest})
		return
	}
	resp, m := join.Evaluate(ctx, join.Deps{Registry: r.reg, Policy: r.cfg.Policy}, p, q.Header.Get(join.SignatureHeader), req)
	if m.Outcome != "" {
		r.record(ctx, events.KindJoin, m)
	}
	switch resp.Outcome {
	case join.Approve:
		n, err := r.reg.GetByID(ctx, resp.NodeID)
		var c cred.Credential
		if err == nil {
			r.syncNodes(ctx) // ensures the node's streams and adds its sender key now
			c, err = r.issueCred(n)
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, join.Response{Outcome: join.Deny, Reason: join.ReasonInternal})
			return
		}
		b, _ := json.Marshal(c) // same JSON shape as join.Credential
		resp.Credential = &join.Credential{}
		_ = json.Unmarshal(b, resp.Credential)
		writeJSON(w, http.StatusOK, resp)
	case join.Quarantine:
		writeJSON(w, http.StatusAccepted, resp)
	default:
		writeJSON(w, http.StatusForbidden, resp)
	}
}

// handleGet is GET /get/<file>: one plain file of GetDir, ETag its SHA-256; no listing, no paths.
func (r *Runtime) handleGet(w http.ResponseWriter, q *http.Request) {
	name := q.PathValue("file")
	if r.cfg.GetDir == "" || strings.ContainsAny(name, `/\:`) || strings.Contains(name, "..") || !filepath.IsLocal(name) {
		http.NotFound(w, q)
		return
	}
	f, err := os.Open(filepath.Join(r.cfg.GetDir, name))
	if err != nil {
		http.NotFound(w, q)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	h := sha256.New()
	if err != nil || !st.Mode().IsRegular() {
		http.NotFound(w, q)
		return
	}
	if _, err := io.Copy(h, f); err != nil {
		http.Error(w, errs.EInternal, http.StatusInternalServerError)
		return
	}
	w.Header().Set("ETag", `"`+hex.EncodeToString(h.Sum(nil))+`"`)
	http.ServeContent(w, q, name, st.ModTime(), f) // seeks back to the start; answers If-None-Match
}
