package fleetd

// Overlord join service on tsnet :4443: specs/007-m2-join-and-trust design decisions 2 to 4 and 7,
// scenarios 1 and 3; docs/spec/03-architecture.md K13. Identity comes from WhoIs, never from the body.

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/ledger"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
)

type overlordExt struct {
	key    ed25519.PrivateKey // realm key: signs channel credentials
	joinMu sync.Mutex         // local group: one join at a time, so two keys cannot both find one invite valid
}

// reasonInviteRequired refuses a join in a local group, where anybody on the network can ask.
const reasonInviteRequired = "invite_required"

// loadRealmKey reads the realm key the identity was loaded from (cred.Issue needs a signer).
func (r *Runtime) loadRealmKey() error {
	b, err := os.ReadFile(filepath.Join(r.cfg.StateDir, realm.Dir, realm.RealmKeyFile))
	seed, herr := hex.DecodeString(strings.TrimSpace(string(b)))
	if err != nil || herr != nil || len(seed) != ed25519.SeedSize {
		return errs.New(errs.E_INTERNAL, "fleetd: realm key unreadable")
	}
	r.ovx.key = ed25519.NewKeyFromSeed(seed)
	if !r.ovx.key.Public().(ed25519.PublicKey).Equal(r.ident.PublicKey()) {
		return errs.New(errs.E_INTERNAL, "fleetd: realm key does not match the realm identity")
	}
	return nil
}

// issueCred signs a channel credential for node n, valid CredTTLS seconds.
func (r *Runtime) issueCred(n registry.Node) (cred.Credential, error) {
	c, _, err := cred.Issue(r.ovx.key, cred.Credential{NodeID: n.NodeID, TailnetKey: n.TailnetNodeKey, NodePub: n.NodePub,
		Scopes: n.Scopes, Realm: r.ident.RealmID(), Epoch: r.ident.Epoch()}, time.Duration(r.cfg.CredTTLS)*time.Second)
	return c, err
}

type recordFunc func(*audit.Recorder, context.Context, audit.Meta, audit.Membership) (ledger.Receipt, error)

// record appends a join, revoke or scope_change event (f is (*audit.Recorder).Join and so on).
func (r *Runtime) record(ctx context.Context, f recordFunc, m audit.Membership) {
	meta := audit.Meta{Actor: Principal}
	if strings.Contains(m.By, ":") {
		meta.Actor = m.By
	}
	if r.cfg.Recorder == nil {
		r.cfg.Logf("fleetd: no recorder for %+v", m)
	} else if _, err := f(r.cfg.Recorder, ctx, meta, m); err != nil {
		r.cfg.Logf("fleetd: record %+v: %v", m, err)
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
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": errs.E_UNAVAILABLE})
		return
	}
	var req join.Request
	dec := json.NewDecoder(http.MaxBytesReader(w, q.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, join.Response{Outcome: join.Deny, Reason: join.ReasonBadRequest})
		return
	}
	if r.cfg.Local {
		r.ovx.joinMu.Lock()
		defer r.ovx.joinMu.Unlock()
		if code, reason := r.needsInvite(ctx, p.NodeKey, req.Invite); reason != "" {
			writeJSON(w, code, join.Response{Outcome: join.Deny, Reason: reason})
			return
		}
	}
	resp, m := join.Evaluate(ctx, join.Deps{Registry: r.reg, Policy: r.cfg.Policy}, p, q.Header.Get(join.SignatureHeader), req)
	if m.Outcome != "" {
		r.record(ctx, (*audit.Recorder).Join, m)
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

// needsInvite refuses a key with no registry row and no valid invite, before anything is written.
func (r *Runtime) needsInvite(ctx context.Context, key, invite string) (int, string) {
	_, err := r.reg.Get(ctx, key)
	if err == nil {
		return 0, ""
	}
	st, serr := r.reg.InviteState(ctx, invite)
	if e := (*errs.Error)(nil); serr != nil || !errors.As(err, &e) || e.Code != errs.E_NOT_FOUND {
		return http.StatusInternalServerError, join.ReasonInternal
	}
	if st != registry.InviteValid {
		return http.StatusForbidden, reasonInviteRequired
	}
	return 0, ""
}

// handleGet is GET /get/<path>: one plain file of GetDir, ETag its SHA-256; no listing. The path may name a file
// in a subdirectory (install.ps1 fetches windows-amd64/trellisd.exe and policy/*), but every segment must be a
// plain local name: no "..", no ".", no backslash or colon, no empty segment, and no symlink at the leaf.
func (r *Runtime) handleGet(w http.ResponseWriter, q *http.Request) {
	name, h := q.PathValue("file"), sha256.New()
	var f *os.File
	var st os.FileInfo
	var err error = errs.New(errs.E_NOT_FOUND, name)
	if r.cfg.GetDir != "" && getPathOK(name) {
		full := filepath.Join(r.cfg.GetDir, filepath.FromSlash(name))
		if li, lerr := os.Lstat(full); lerr != nil || !li.Mode().IsRegular() {
			http.NotFound(w, q)
			return
		}
		if f, err = os.Open(full); err == nil {
			defer f.Close()
			if st, err = f.Stat(); err == nil && st.Mode().IsRegular() {
				_, err = io.Copy(h, f)
			} else if err == nil {
				err = errs.New(errs.E_NOT_FOUND, name)
			}
		}
	}
	if err != nil {
		http.NotFound(w, q)
		return
	}
	w.Header().Set("ETag", `"`+hex.EncodeToString(h.Sum(nil))+`"`)
	http.ServeContent(w, q, name, st.ModTime(), f) // seeks back to the start; answers If-None-Match
}

// getPathOK accepts a slash-separated relative path whose every segment is a plain name.
func getPathOK(name string) bool {
	if name == "" || strings.ContainsAny(name, `\:`) || !filepath.IsLocal(filepath.FromSlash(name)) {
		return false
	}
	for _, seg := range strings.Split(name, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}
