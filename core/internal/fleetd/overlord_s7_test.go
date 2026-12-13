package fleetd

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"trellis.dev/core/internal/audit"
	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/errs"
	"trellis.dev/core/internal/events"
	"trellis.dev/core/internal/fleet"
	"trellis.dev/core/internal/join"
	"trellis.dev/core/internal/natsx"
	"trellis.dev/core/internal/policy"
	"trellis.dev/core/internal/realm"
	"trellis.dev/core/internal/registry"
	"trellis.dev/core/internal/tailnet"
)

// Overlord join-and-trust tests: FakeNet, the in-process natsx server, real keys and SQLite.

// s7Overlord starts an overlord with the repo's Cedar bundle and an audit recorder on its ledger.
func s7Overlord(t *testing.T, fn *tailnet.FakeNet, more func(*Config)) *side {
	t.Helper()
	b, err := policy.LoadBundleFromDir(filepath.Join("..", "..", "..", "policy"))
	if err != nil {
		t.Fatal(err)
	}
	eng, err := policy.NewEngine(b)
	if err != nil {
		t.Fatal(err)
	}
	ov := newSide(t, fn, "trellis-overlord-o", tailnet.TagOverlord)
	rec, err := audit.NewRecorder(ov.led)
	if err != nil {
		t.Fatal(err)
	}
	if err := ov.start(t, realm.RoleOverlord, func(c *Config) {
		c.Policy, c.Recorder = eng, rec
		if more != nil {
			more(c)
		}
	}); err != nil {
		t.Fatal(err)
	}
	return ov
}

// s7Minion pins, registers (`node add`) and starts a minion on host and waits for its link.
func s7Minion(t *testing.T, fn *tailnet.FakeNet, ov *side, host string) *side {
	t.Helper()
	mn := newSide(t, fn, "trellis-m-"+host, tailnet.TagMinion)
	pin := filepath.Join(t.TempDir(), "pin.json")
	self := ov.node.Self()
	addr, _ := self.Addr()
	if err := realm.Export(pin, ov.rt.ident, self.NodeKey, addr.String(), self.Host); err != nil {
		t.Fatal(err)
	}
	if _, err := realm.Install(mn.dir, pin, false); err != nil {
		t.Fatal(err)
	}
	pub, err := NodePub(mn.dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ov.rt.reg.Add(context.Background(), mn.node.Self().NodeKey, pub, host, "linux"); err != nil {
		t.Fatal(err)
	}
	if err := mn.start(t, realm.RoleMinion, nil); err != nil {
		t.Fatal(err)
	}
	waitUp(t, mn)
	return mn
}

// front sends one HTTP request to the overlord's :4443 from tailnet node from (redirects not followed).
func front(t *testing.T, from *tailnet.FakeNode, ov *side, method, path string, body []byte, hdr http.Header) (int, []byte, http.Header) {
	t.Helper()
	addr, _ := ov.node.Self().Addr()
	hp := net.JoinHostPort(addr.String(), PortFrontDoor)
	cl := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return from.Dial(ctx, "tcp", hp)
		}}}
	req, err := http.NewRequest(method, "http://"+hp+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range hdr {
		req.Header[k] = v
	}
	resp, err := cl.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b, resp.Header
}

// doJoin POSTs a join.Request signed by key (join.Sign) with a display hostname and invite.
func doJoin(t *testing.T, from *tailnet.FakeNode, ov *side, key ed25519.PrivateKey, hostname, invite string) (int, join.Response) {
	t.Helper()
	nonce := make([]byte, 16)
	_, _ = rand.Read(nonce)
	req := join.Request{V: 1, NodePub: hex.EncodeToString(key.Public().(ed25519.PublicKey)), Hostname: hostname, OS: "linux",
		Arch: "amd64", Versions: join.Versions{Core: "dev"}, Nonce: hex.EncodeToString(nonce),
		TS: time.Now().UTC().Format(time.RFC3339Nano), Invite: invite}
	sig, err := join.Sign(req, key)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(req)
	code, b, _ := front(t, from, ov, http.MethodPost, "/v1/join", body, http.Header{join.SignatureHeader: {sig}})
	var resp join.Response
	if err := json.Unmarshal(b, &resp); err != nil {
		t.Fatalf("join response %d %q: %v", code, b, err)
	}
	return code, resp
}

func toCred(t *testing.T, jc *join.Credential) cred.Credential {
	t.Helper()
	if jc == nil {
		t.Fatal("no credential")
	}
	var c cred.Credential
	b, _ := json.Marshal(jc)
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	return c
}

func newKey(t *testing.T) ed25519.PrivateKey {
	_, k, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func pendingNode(fn *tailnet.FakeNet, host string) *tailnet.FakeNode {
	return fn.AddNode(tailnet.Peer{Host: host, Tags: []string{join.TagPending}, Online: true})
}

type nodeDialer struct{ n *tailnet.FakeNode }

func (d nodeDialer) Dial(network, address string) (net.Conn, error) {
	return d.n.Dial(context.Background(), network, address)
}

// natsConnect connects to the overlord's NATS from tailnet node from as node id with token tok.
func natsConnect(t *testing.T, from *tailnet.FakeNode, ov *side, id, tok string) (*nats.Conn, error) {
	t.Helper()
	addr, _ := ov.node.Self().Addr()
	opts := []nats.Option{nats.SetCustomDialer(nodeDialer{from}), nats.NoReconnect(), nats.Timeout(3 * time.Second),
		nats.CustomInboxPrefix(natsx.InboxPrefix(id))}
	if tok != "" {
		opts = append(opts, nats.Token(tok))
	}
	nc, err := nats.Connect("nats://"+net.JoinHostPort(addr.String(), PortNATS), opts...)
	if err == nil {
		t.Cleanup(nc.Close)
	}
	return nc, err
}

func nodeClients(ov *side, id string) int {
	n := 0
	ov.rt.ovd.srv.Disconnect(func(c natsx.Client) bool {
		if c.NodeID == id {
			n++
		}
		return false
	})
	return n
}

func codeOf(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func fastSweep(t *testing.T) {
	old := sweepEvery
	sweepEvery = 200 * time.Millisecond
	t.Cleanup(func() { sweepEvery = old })
}

// Scenario 3: approve, idempotent re-join, quarantine, deny; identity from WhoIs; console approve.
func TestS7JoinOutcomesIdentityFromWhoIs(t *testing.T) {
	ctx := context.Background()
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	inv, err := ov.rt.reg.MintInvite(ctx, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	m1, k1 := pendingNode(fn, "trellis-m-one"), newKey(t)
	code, r1 := doJoin(t, m1, ov, k1, "forged-host", inv)
	if code != http.StatusOK || r1.Outcome != join.Approve || !slices.Equal(r1.Scopes, registry.DefaultScopes) {
		t.Fatalf("approve: %d %+v", code, r1)
	}
	c := toCred(t, r1.Credential)
	if err := cred.VerifyCred(c, ov.rt.ident.PublicKey(), time.Now()); err != nil || c.NodeID != r1.NodeID || c.TailnetKey != m1.Self().NodeKey {
		t.Fatalf("credential %+v: %v", c, err)
	}
	if d := c.Expires.Sub(c.IssuedAt); d != time.Hour {
		t.Fatalf("credential ttl %v, want the 3600 s default", d)
	}
	row, err := ov.rt.reg.GetByID(ctx, r1.NodeID)
	if err != nil || row.Host != "trellis-m-one" || row.State != registry.StateActive {
		t.Fatalf("row %+v: %v (the host must come from WhoIs, not the body)", row, err)
	}
	ov.rt.ovd.mu.Lock()
	streams := ov.rt.ovd.streams[r1.NodeID]
	ov.rt.ovd.mu.Unlock()
	if !streams {
		t.Fatal("approve did not ensure the node's streams")
	}
	// Idempotent re-join: same row, a fresh credential, no new event.
	if code, r := doJoin(t, m1, ov, k1, "other", ""); code != http.StatusOK || r.NodeID != r1.NodeID || r.Credential == nil {
		t.Fatalf("re-join: %d %+v", code, r)
	}
	if n := ov.count(t, events.KindJoin); n != 1 {
		t.Fatalf("join events after re-join: %d", n)
	}
	// No invite: quarantined, no credential; GET /v1/node tells the state and reason.
	m2 := pendingNode(fn, "trellis-m-two")
	code, r2 := doJoin(t, m2, ov, newKey(t), "", "")
	if code != http.StatusAccepted || r2.Outcome != join.Quarantine || r2.Credential != nil || r2.Reason == "" {
		t.Fatalf("quarantine: %d %+v", code, r2)
	}
	if code, b, _ := front(t, m2, ov, http.MethodGet, "/v1/node", nil, nil); code != http.StatusForbidden || !strings.Contains(string(b), registry.StateQuarantined) {
		t.Fatalf("GET /v1/node quarantined: %d %s", code, b)
	}
	// A used invite is denied with a reason.
	code, r3 := doJoin(t, pendingNode(fn, "trellis-m-three"), ov, newKey(t), "", inv)
	if code != http.StatusForbidden || r3.Outcome != join.Deny || r3.Reason == "" || r3.Credential != nil {
		t.Fatalf("deny: %d %+v", code, r3)
	}
	// A bad signature is denied before Cedar.
	k4 := newKey(t)
	req := join.Request{V: 1, NodePub: hex.EncodeToString(k4.Public().(ed25519.PublicKey)), OS: "linux", Nonce: "nn", TS: time.Now().UTC().Format(time.RFC3339)}
	sig, _ := join.Sign(req, newKey(t))
	body, _ := json.Marshal(req)
	if code, b, _ := front(t, pendingNode(fn, "trellis-m-four"), ov, http.MethodPost, "/v1/join", body, http.Header{join.SignatureHeader: {sig}}); code != http.StatusForbidden || !strings.Contains(string(b), join.ReasonBadSignature) {
		t.Fatalf("bad signature: %d %s", code, b)
	}
	if n := ov.count(t, events.KindJoin); n != 4 {
		t.Fatalf("join events: %d, want 4", n)
	}
	// Console approve of the quarantined node.
	if err := ov.rt.Approve(ctx, r2.NodeID, "human:test"); err != nil {
		t.Fatal(err)
	}
	if code, b, _ := front(t, m2, ov, http.MethodGet, "/v1/node", nil, nil); code != http.StatusOK || !strings.Contains(string(b), r2.NodeID) {
		t.Fatalf("GET /v1/node after approve: %d %s", code, b)
	}
	if err := ov.rt.Approve(ctx, r2.NodeID, "human:test"); codeOf(err) != errs.E_CONFLICT {
		t.Fatalf("approve of an active node: %v", err)
	}
}

// Scenario 5: with RequireCred the NATS connect token must be this node's unexpired credential.
func TestS7CredentialRequiredAtNATS(t *testing.T) {
	fastSweep(t)
	ctx := context.Background()
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, func(c *Config) { c.RequireCred = true })
	inv, _ := ov.rt.reg.MintInvite(ctx, time.Hour)
	m1 := pendingNode(fn, "trellis-m-one")
	_, r1 := doJoin(t, m1, ov, newKey(t), "", inv)
	id, tok := r1.NodeID, cred.Token(toCred(t, r1.Credential))
	if _, err := natsConnect(t, m1, ov, id, tok); err != nil {
		t.Fatalf("valid credential refused: %v", err)
	}
	if _, err := natsConnect(t, m1, ov, id, ""); err == nil {
		t.Fatal("connect without a credential admitted")
	}
	_, old, err := cred.Issue(ov.rt.ovx.key, cred.Credential{NodeID: id, TailnetKey: m1.Self().NodeKey,
		IssuedAt: time.Now().Add(-2 * time.Hour)}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := natsConnect(t, m1, ov, id, old); err == nil {
		t.Fatal("expired credential admitted")
	}
	// A credential copied to another (active) tailnet node is refused: the WhoIs key does not match.
	m2 := pendingNode(fn, "trellis-m-two")
	_, r2 := doJoin(t, m2, ov, newKey(t), "", "")
	if err := ov.rt.Approve(ctx, r2.NodeID, "human:test"); err != nil {
		t.Fatal(err)
	}
	if _, err := natsConnect(t, m2, ov, r2.NodeID, tok); err == nil {
		t.Fatal("copied credential admitted")
	}
	// A credential that expires on a live connection is closed by the sweep.
	_, short, _ := cred.Issue(ov.rt.ovx.key, cred.Credential{NodeID: id, TailnetKey: m1.Self().NodeKey}, 2*time.Second)
	nc, err := natsConnect(t, m1, ov, id, short)
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "sweep closes the expired credential", nc.IsClosed)
}

// Scenario 5: cred.renew refreshes the live RequireCred expiry so the 15 s sweep keeps the link open.
func TestS7RenewExtendsLiveNATSExpiry(t *testing.T) {
	fastSweep(t)
	ctx := context.Background()
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, func(c *Config) { c.RequireCred = true; c.CredTTLS = 3; c.ProbeEvery = time.Minute })
	inv, err := ov.rt.reg.MintInvite(ctx, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	m1, k1 := pendingNode(fn, "trellis-m-one"), newKey(t)
	code, r1 := doJoin(t, m1, ov, k1, "", inv)
	if code != http.StatusOK {
		t.Fatalf("join: %d %+v", code, r1)
	}
	c1, id := toCred(t, r1.Credential), r1.NodeID
	nc, err := natsConnect(t, m1, ov, id, cred.Token(c1))
	if err != nil {
		t.Fatal(err)
	}
	if d := time.Until(c1.IssuedAt.Add(1500 * time.Millisecond)); d > 0 {
		time.Sleep(d)
	}
	env, err := envelope.Seal(envelope.Envelope{
		V: envelope.CurrentVersion, MsgID: envelope.NewULID(), Realm: ov.rt.ident.RealmID(),
		Epoch: ov.rt.ident.Epoch(), Sender: id, TS: time.Now().UTC().Format(time.RFC3339Nano),
		Kind: "cred.renew", Origin: envelope.OriginCore,
		Payload: json.RawMessage(`{"nonce":"` + envelope.NewULID() + `","ts":"` + time.Now().UTC().Format(time.RFC3339) + `"}`),
	}, k1)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(env)
	rep, err := nc.Request("trellis.v1.m."+id+".req.cred.renew", raw, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	pins := defaultPins(envelope.Pins{Realm: ov.rt.ident.RealmID(), Senders: map[string]ed25519.PublicKey{ov.rt.ident.SenderID(): ov.rt.ident.PublicKey()}})
	renv, err := envelope.Open(rep.Data, pins, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var p struct {
		OK         bool            `json:"ok"`
		Credential cred.Credential `json:"credential"`
	}
	if err := json.Unmarshal(renv.Payload, &p); err != nil || !p.OK || !p.Credential.Expires.After(c1.Expires) {
		t.Fatalf("cred.renew reply %s: %v (c1.Expires=%v)", renv.Payload, err, c1.Expires)
	}
	for time.Now().Before(c1.Expires.Add(500 * time.Millisecond)) {
		time.Sleep(100 * time.Millisecond)
	}
	if nc.IsClosed() || nc.Flush() != nil {
		t.Fatal("sweep closed live client after cred.renew extended its expiry")
	}
	waitFor(t, "sweep closes renewed client after new expiry", nc.IsClosed)
}

// Scenario 5 and 6: cred.renew over the channel; key.rotate with a 10-minute grace for the old key.
func TestS7RenewAndRotateWithGrace(t *testing.T) {
	ctx := context.Background()
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, func(c *Config) { c.ProbeEvery = time.Minute })
	mn := s7Minion(t, fn, ov, "a")
	id := selfID(mn)
	now := func() string { return time.Now().UTC().Format(time.RFC3339) }
	renew := func() (ok bool, reason string, c cred.Credential) {
		rep, err := mn.rt.Link().Request("cred.renew", id, map[string]any{"nonce": envelope.NewULID(), "ts": now()}, 5*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		var p struct {
			OK         bool            `json:"ok"`
			Reason     string          `json:"reason"`
			Credential cred.Credential `json:"credential"`
		}
		if err := json.Unmarshal(rep.Payload, &p); err != nil {
			t.Fatal(err)
		}
		return p.OK, p.Reason, p.Credential
	}
	if ok, _, c := renew(); !ok || c.NodeID != id || cred.VerifyCred(c, ov.rt.ident.PublicKey(), time.Now()) != nil {
		t.Fatalf("renew: %v %+v", ok, c)
	}
	if err := ov.rt.reg.SetState(ctx, id, registry.StateQuarantined, "test"); err != nil {
		t.Fatal(err)
	}
	if ok, reason, _ := renew(); ok || reason != errs.E_FORBIDDEN {
		t.Fatalf("renew of an inactive node: %v %q", ok, reason)
	}
	if err := ov.rt.reg.SetState(ctx, id, registry.StateActive, ""); err != nil {
		t.Fatal(err)
	}
	ov.rt.syncNodes(ctx)
	oldKey, nk := mn.rt.key, newKey(t)
	rq, err := cred.NewRotation(id, oldKey.Public().(ed25519.PublicKey), nk, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	rep, err := mn.rt.Link().Request("key.rotate", id, rq, 5*time.Second) // sealed by the old key
	if err != nil {
		t.Fatal(err)
	}
	var rr struct {
		OK         bool   `json:"ok"`
		Reason     string `json:"reason"`
		GraceUntil string `json:"grace_until"`
	}
	if err := json.Unmarshal(rep.Payload, &rr); err != nil || !rr.OK || rr.GraceUntil == "" {
		t.Fatalf("key.rotate reply %s: %v", rep.Payload, err)
	}
	if row, _ := ov.rt.reg.GetByID(ctx, id); row.NodePub != rq.NewPub {
		t.Fatalf("registry key %s, want %s", row.NodePub, rq.NewPub)
	}
	if n := ov.count(t, events.KindKeyRotated); n != 1 {
		t.Fatalf("key_rotated events: %d", n)
	}
	seal := func(k ed25519.PrivateKey) []byte {
		env, err := envelope.Seal(envelope.Envelope{V: envelope.CurrentVersion, MsgID: envelope.NewULID(), Realm: ov.rt.ident.RealmID(),
			Epoch: ov.rt.ident.Epoch(), Sender: id, TS: time.Now().UTC().Format(time.RFC3339Nano), Kind: "node.ping",
			Origin: envelope.OriginCore, Payload: json.RawMessage(`{"nonce":"x"}`)}, k)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(env)
		return b
	}
	open := func(k ed25519.PrivateKey) error {
		_, err := envelope.Open(seal(k), ov.rt.overlordPins(), time.Now())
		return err
	}
	if open(oldKey) != nil || open(nk) != nil {
		t.Fatalf("during grace: old %v, new %v", open(oldKey), open(nk))
	}
	ov.rt.reg.Now = func() time.Time { return time.Now().Add(11 * time.Minute) }
	ov.rt.syncNodes(ctx)
	if open(oldKey) == nil || open(nk) != nil {
		t.Fatalf("after grace: old %v, new %v", open(oldKey), open(nk))
	}
}

// Scenario 7: revoke closes the client, publishes a realm-signed sys.revoke; the sweep closes others.
func TestS7RevokeKickAndSweep(t *testing.T) {
	fastSweep(t)
	ctx := context.Background()
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	mn := s7Minion(t, fn, ov, "a")
	id := selfID(mn)
	nc, err := ov.rt.ovd.srv.Connect()
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	msgs := make(chan *nats.Msg, 4)
	if _, err := nc.ChanSubscribe("trellis.v1.all.sys.revoke", msgs); err != nil {
		t.Fatal(err)
	}
	if err := nc.Flush(); err != nil {
		t.Fatal(err)
	}
	if nodeClients(ov, id) == 0 {
		t.Fatal("minion has no NATS client before revoke")
	}
	if err := ov.rt.Revoke(ctx, id, "lost laptop", "human:test"); err != nil {
		t.Fatal(err)
	}
	select {
	case m := <-msgs:
		pins := defaultPins(envelope.Pins{Realm: ov.rt.ident.RealmID(), Senders: map[string]ed25519.PublicKey{ov.rt.ident.SenderID(): ov.rt.ident.PublicKey()}})
		env, err := envelope.Open(m.Data, pins, time.Now())
		var p struct {
			NodeID string `json:"node_id"`
			Reason string `json:"reason"`
		}
		if err != nil || json.Unmarshal(env.Payload, &p) != nil || p.NodeID != id || p.Reason != "lost laptop" {
			t.Fatalf("sys.revoke %s: %v", m.Data, err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no sys.revoke")
	}
	if row, _ := ov.rt.reg.GetByID(ctx, id); row.State != registry.StateRevoked {
		t.Fatalf("row state %s", row.State)
	}
	if n := ov.count(t, events.KindRevoke); n != 1 {
		t.Fatalf("revoke events: %d", n)
	}
	waitFor(t, "revoked client closed", func() bool { return nodeClients(ov, id) == 0 })
	// The sweep closes a node made inactive by any other path within one period.
	mb := s7Minion(t, fn, ov, "b")
	idb := selfID(mb)
	if err := ov.rt.reg.SetState(ctx, idb, registry.StateQuarantined, "test"); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	waitFor(t, "sweep closes an inactive node", func() bool { return nodeClients(ov, idb) == 0 })
	if d := time.Since(start); d > 5*time.Second {
		t.Fatalf("sweep took %v", d)
	}
}

// Scenario 4: a kind outside the node's scopes is refused, the admin console included; scope.set widens.
func TestS7ScopesRefuseAndWiden(t *testing.T) {
	ctx := context.Background()
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, nil)
	mn := s7Minion(t, fn, ov, "a")
	id := selfID(mn)
	done := json.RawMessage(`{"ref":"sha256:` + strings.Repeat("0", 64) + `","size":1,"chunks":1,"chunk_size":131072}`)
	// obj.chunk / obj.done are deliveries TO the node: they need no work scope (spec 007 decision 6, corrected
	// 2026-11-22), so a view-only node still receives them.
	if _, err := ov.rt.Send(ctx, "admin", SendParams{Kind: "obj.done", To: id, Payload: done}); err != nil {
		t.Fatalf("obj.done delivery to a view-only node: %v", err)
	}
	chunk := json.RawMessage(`{"ref":"sha256:` + strings.Repeat("0", 64) + `","index":0,"data":""}`)
	if _, err := ov.rt.Send(ctx, "admin", SendParams{Kind: "obj.chunk", To: id, Payload: chunk}); err != nil {
		t.Fatalf("obj.chunk delivery to a view-only node: %v", err)
	}
	if _, err := ov.rt.Send(ctx, "admin", SendParams{Kind: "node.ping", To: id, Payload: json.RawMessage(`{"nonce":"x"}`)}); err != nil {
		t.Fatalf("view kind refused: %v", err)
	}
	sub, cancel := ov.rt.Subscribe([]string{"obj.up.done"})
	defer cancel()
	gotUp := make(chan envelope.Envelope, 2)
	ov.rt.OnKind("obj.up.done", func(env envelope.Envelope, _ fleet.Msg) error { gotUp <- env; return nil })
	if err := mn.rt.Link().Send("obj.up.done", done); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "inbound obj.up.done rejected without work scope", func() bool { return ov.count(t, events.KindPeerRejected) == 1 })
	select {
	case env := <-gotUp:
		t.Fatalf("inbound obj.up.done delivered without work scope: %+v", env)
	case d := <-sub:
		t.Fatalf("inbound obj.up.done subscribed without work scope: %+v", d)
	default:
	}
	got := make(chan envelope.Envelope, 2)
	mn.rt.OnKind("scope.set", func(env envelope.Envelope, _ fleet.Msg) error { got <- env; return nil })
	if err := ov.rt.SetScopes(ctx, id, []string{"view", "pause_kill", "work"}, "human:test"); err != nil {
		t.Fatal(err)
	}
	select {
	case env := <-got:
		if !strings.Contains(string(env.Payload), "work") {
			t.Fatalf("scope.set %s", env.Payload)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no scope.set")
	}
	if n := ov.count(t, events.KindScopeChange); n != 1 {
		t.Fatalf("scope_change events: %d", n)
	}
	if _, err := ov.rt.Send(ctx, "admin", SendParams{Kind: "obj.done", To: id, Payload: done}); codeOf(err) == errs.E_FORBIDDEN {
		t.Fatalf("obj.done after work granted: %v", err)
	}
	if err := mn.rt.Link().Send("obj.up.done", done); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gotUp:
	case <-time.After(5 * time.Second):
		t.Fatal("inbound obj.up.done not delivered after work granted")
	}
	select {
	case <-sub:
	case <-time.After(5 * time.Second):
		t.Fatal("inbound obj.up.done not delivered to subscribe after work granted")
	}
}

// Design decision 4: /get/ serves GetDir files on :4443 with a SHA-256 ETag; no listing, no traversal.
func TestS7GetServesFilesOnly(t *testing.T) {
	dir := t.TempDir()
	body := []byte("#!/bin/sh\necho install\n")
	if err := os.WriteFile(filepath.Join(dir, "install.sh"), body, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	fn := tailnet.NewFakeNet()
	ov := s7Overlord(t, fn, func(c *Config) { c.GetDir = dir })
	m := pendingNode(fn, "trellis-m-x")
	code, b, h := front(t, m, ov, http.MethodGet, "/get/install.sh", nil, nil)
	sum := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(sum[:]) + `"`
	if code != http.StatusOK || !bytes.Equal(b, body) || h.Get("ETag") != etag {
		t.Fatalf("GET install.sh: %d %q etag %s", code, b, h.Get("ETag"))
	}
	if code, _, _ := front(t, m, ov, http.MethodGet, "/get/install.sh", nil, http.Header{"If-None-Match": {etag}}); code != http.StatusNotModified {
		t.Fatalf("If-None-Match: %d", code)
	}
	if err := os.WriteFile(filepath.Join(dir, "sub", "bin.exe"), []byte("exe"), 0o644); err != nil {
		t.Fatal(err)
	}
	if code, b, _ := front(t, m, ov, http.MethodGet, "/get/sub/bin.exe", nil, nil); code != http.StatusOK || string(b) != "exe" {
		t.Fatalf("GET sub/bin.exe (installer fetches windows-amd64/trellisd.exe): %d %q", code, b)
	}
	if err := os.Symlink(filepath.Join(dir, "install.sh"), filepath.Join(dir, "sub", "link")); err == nil {
		if code, _, _ := front(t, m, ov, http.MethodGet, "/get/sub/link", nil, nil); code == http.StatusOK {
			t.Fatal("GET through a symlink was served")
		}
	}
	for _, p := range []string{"/get/", "/get/sub", "/get/sub/", "/get/missing", "/get/sub//bin.exe", "/get/./install.sh", "/get/..%2Fregistry.db", "/get/%2e%2e", "/get/sub%2F..%2Finstall.sh",
		"/get/a%5Cb", "/get/../registry.db"} {
		if code, b, _ := front(t, m, ov, http.MethodGet, p, nil, nil); code == http.StatusOK {
			t.Fatalf("GET %s served %q", p, b)
		}
	}
	fn2 := tailnet.NewFakeNet()
	ov2 := s7Overlord(t, fn2, nil)
	if code, _, _ := front(t, pendingNode(fn2, "trellis-m-y"), ov2, http.MethodGet, "/get/install.sh", nil, nil); code != http.StatusNotFound {
		t.Fatalf("GET with no get_dir: %d", code)
	}
}
