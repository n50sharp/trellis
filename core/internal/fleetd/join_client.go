package fleetd

// Minion join client (card T082): specs/007-m2-join-and-trust/spec.md design decisions 2, 5 and 9,
// scenarios 1, 3 and 7. POST /v1/join signed by the node key (join.Sign); approve stores the node id,
// scopes and credential; quarantine waits on GET /v1/node with no NATS; deny and sys.revoke stop the
// session loop until restart (revoke: until the state is wiped).

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/tailnet"
)

// minionExt is the sprint-7 minion state.
type minionExt struct {
	st      atomic.Pointer[[2]string] // {StateQuarantined|StateDenied|StateRevoked or "", reason}
	key     atomic.Pointer[ed25519.PrivateKey]
	cred    atomic.Pointer[cred.Credential]
	scopes  atomic.Pointer[[]string]
	revoked chan struct{} // closed by a sys.revoke naming this node
	once    sync.Once
	rotMu   sync.Mutex
}

const (
	inviteFile  = "invite"
	revokedFile = "revoked"
	scopesFile  = "scopes.json"
)

var (
	errStopped     = errors.New("fleetd: join denied or node revoked; no retry until restart")
	errQuarantined = errors.New("fleetd: join quarantined")
)

func (r *Runtime) fpath(name string) string { return filepath.Join(r.cfg.StateDir, "fleetd", name) }

func (r *Runtime) selfIDStr() string { id, _ := r.selfID.Load().(string); return id }

func (r *Runtime) nodeKey() ed25519.PrivateKey {
	if k := r.mnx.key.Load(); k != nil {
		return *k
	}
	return r.key
}

func (r *Runtime) setMState(state, reason string) {
	r.mnx.st.Store(&[2]string{state, reason})
	if state != "" {
		r.cfg.Logf("fleetd: minion %s: %s", state, reason)
	}
}

// removeAuthKey deletes the tailnet auth key file once tsnet is up (Start logged it in and persisted its state).
func (r *Runtime) removeAuthKey() {
	if p := strings.TrimSpace(r.cfg.Tailnet.AuthKey); p != "" {
		if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			r.cfg.Logf("fleetd: remove tailnet auth key file: %v", err)
		}
	}
}

func nonce() string { b := make([]byte, 16); _, _ = rand.Read(b); return hex.EncodeToString(b) }

// joinIfNeeded returns this node's id from GET /v1/node, or joins when the node is unknown or a needed
// credential is missing or expired (an active node re-joins idempotently for a fresh one).
func (r *Runtime) joinIfNeeded(ctx context.Context, peer tailnet.Peer) (string, error) {
	var who struct {
		NodeID string `json:"node_id"`
	}
	c := r.mnx.cred.Load()
	if r.getJSON(ctx, peer, "/v1/node", &who) == nil && natsx.ValidNodeID(who.NodeID) &&
		(!r.cfg.RequireCred || c != nil && time.Now().Before(c.Expires)) {
		return who.NodeID, nil
	}
	inv, _ := os.ReadFile(r.fpath(inviteFile))
	req := join.Request{V: 1, NodePub: r.NodePubHex(), Hostname: r.cfg.Tailnet.Hostname, OS: r.cfg.OS, Arch: runtime.GOARCH,
		Versions: join.Versions{Core: r.cfg.CoreVersion}, Nonce: nonce(), TS: time.Now().UTC().Format(time.RFC3339Nano),
		Invite: strings.TrimSpace(string(inv))}
	sig, err := join.Sign(req, r.nodeKey())
	if err != nil {
		return "", err
	}
	var resp struct {
		Outcome, Reason string
		NodeID          string `json:"node_id"`
		Scopes          []string
		Credential      *cred.Credential
	}
	if err := r.postJSON(ctx, peer, "/v1/join", req, sig, &resp); err != nil {
		return "", err
	}
	switch resp.Outcome {
	case join.Approve:
		if !natsx.ValidNodeID(resp.NodeID) {
			return "", errs.New(errs.EBadRequest, "fleetd: join approve without a node id")
		}
		_ = os.Remove(r.fpath(inviteFile))
		_ = cred.CommitKey(r.cfg.StateDir)
		if resp.Scopes != nil {
			r.saveScopes(resp.Scopes)
		}
		if resp.Credential != nil {
			r.storeCred(*resp.Credential)
		}
		r.setMState("", "")
		return resp.NodeID, nil
	case join.Quarantine:
		r.setMState(StateQuarantined, resp.Reason)
		return "", errQuarantined
	}
	if resp.Reason == join.ReasonTailnetKeyBound {
		if _, err := os.Stat(r.fpath(cred.KeyFile + ".old")); err == nil && cred.RollbackKey(r.cfg.StateDir) == nil {
			if k, err := loadNodeKey(r.cfg.StateDir); err == nil {
				r.key = k
				r.mnx.key.Store(&r.key)
				return r.joinIfNeeded(ctx, peer)
			}
		}
	}
	_ = os.Remove(r.fpath(inviteFile))
	r.setMState(StateDenied, resp.Reason)
	return "", errStopped
}

// awaitActive asks GET /v1/node every ProbeEvery (default 30 s) until the quarantined node is active.
func (r *Runtime) awaitActive(ctx context.Context, peer tailnet.Peer) error {
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(r.cfg.ProbeEvery):
		}
		var who struct {
			NodeID string `json:"node_id"`
		}
		if r.getJSON(ctx, peer, "/v1/node", &who) == nil && natsx.ValidNodeID(who.NodeID) {
			_ = os.Remove(r.fpath(inviteFile))
			r.setMState("", "")
			return nil
		}
	}
}

// postJSON posts body with the signature header; 200, 202 and 403 carry a join.response.
func (r *Runtime) postJSON(ctx context.Context, p tailnet.Peer, path string, body any, sig string, out any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	host := net.JoinHostPort(addrOf(p), PortFrontDoor)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cl := &http.Client{Transport: &http.Transport{DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return r.node.Dial(ctx, "tcp", host) }}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+host+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(join.SignatureHeader, sig)
	resp, err := cl.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusAccepted && resp.StatusCode != http.StatusForbidden {
		return errs.New(errs.EUnavailable, "fleetd: POST "+path+": "+resp.Status)
	}
	return json.NewDecoder(http.MaxBytesReader(nil, resp.Body, 64<<10)).Decode(out)
}
